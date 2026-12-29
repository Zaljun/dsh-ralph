/**
 * dsh-ralph: a foreground fresh-agent Ralph loop for DeepSeek Harness 0.4.0-rc.1.
 *
 * The plugin owns the orchestration. Each round starts one fresh child agent
 * (`startActivation` with `delivery: 'caller'` and a reserved childId), which
 * reports back through a plugin-owned `ralph_report` tool attached to its own
 * agent scope. Reports are validated at call time, committed only on the
 * authoritative `tools/result`, and carry over to the next round.
 */

import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { normalizeConfig, resolveMaxRounds } from './config.js'
import { validateReport } from './report.js'
import * as render from './render.js'
import { createRalphGuard } from './guard.js'
import { attachReportRuntime } from './report-runtime.js'
import { runRalphLoop } from './loop.js'

/**
 * Locate the running DSH installation and ESM-import the host packages from it.
 * A static import of the harness packages would only resolve when the plugin is
 * linked into the profile's node_modules; importing by resolved file URL works
 * for a linked bundle and for a `--patch` overlay loaded by absolute path alike,
 * and shares the host's module instances through Node's ESM cache.
 */
async function loadHost() {
  const candidates = []
  if (typeof process.env.DSH_INSTALL_DIR === 'string' && process.env.DSH_INSTALL_DIR.length > 0) {
    candidates.push(process.env.DSH_INSTALL_DIR)
  }
  const exeDir = path.dirname(process.execPath)
  candidates.push(path.join(exeDir, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
  candidates.push(path.join(exeDir, '..', 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
  if (typeof process.resourcesPath === 'string') {
    candidates.push(path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh'))
  }
  let lastError
  for (const dir of candidates) {
    try {
      const req = createRequire(path.join(dir, 'package.json'))
      const load = async (pkg) => {
        const resolved = req.resolve(pkg)
        const mod = await import(pathToFileURL(resolved).href)
        return mod.default !== undefined && Object.keys(mod).length <= 2 ? mod.default : mod
      }
      // Sequential awaits: concurrent dynamic imports of host modules race with the loader.
      const tools = await load('@deepseek-ai/dsh-tools')
      const errors = await load('@deepseek-ai/dsh-error')
      const subagent = await load('@deepseek-ai/dsh-subagent')
      const zmod = await load('@deepseek-ai/schemastery')
      const z = typeof zmod === 'object' && zmod !== null && typeof zmod.object === 'function'
        ? zmod
        : (zmod.default ?? zmod)
      if (typeof tools.defineTool !== 'function' || typeof errors.HarnessError !== 'function') throw new Error('unexpected host package shape')
      return { tools, errors, subagent, z }
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`dsh-ralph: cannot load the DSH host packages (set DSH_INSTALL_DIR): ${lastError instanceof Error ? lastError.message : String(lastError)}`)
}

const host = await loadHost()
const { defineTool, ToolArgsError, ToolContextUnavailableError } = host.tools
const { HarnessError } = host.errors
const { delegationDepthOf } = host.subagent
const z = host.z

/** Machine-routable Ralph loop failures. */
export class RalphError extends HarnessError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'RalphError'
    this.code = code
  }
}

export const name = 'dsh-ralph'
export const inject = ['tools', 'subagents', 'agents', 'systemPrompt']

/** Schemastery configuration schema (the Loader validates and fills defaults). */
export const Config = z.object({
  toolName: z.string().min(1).default('ralph'),
  reportToolName: z.string().min(1).default('ralph_report'),
  provider: z.string().min(1).default('spawn'),
  defaultRounds: z.number().step(1).min(1).default(16),
  maxRounds: z.number().step(1).min(1).default(64),
  maxObjectiveChars: z.number().step(1).min(1).default(8192),
  maxHandoffChars: z.number().step(1).min(1).default(16384),
  maxResultChars: z.number().step(1).min(1).default(16384),
  agentPreset: z.string().min(1),
  // `.default(undefined)`: schemastery auto-fills `{}`/`[]` for object/array schemas,
  // which would erase the difference between "omitted" and an explicit empty value.
  agentOptions: z.object({
    provider: z.string(),
    model: z.string(),
    reasoningEffort: z.string(),
    maxTokens: z.number().step(1).min(1),
  }).default(undefined),
  allowFullAccess: z.boolean().default(false),
  allowAuto: z.boolean().default(false),
  promptSection: z.boolean().default(true),
  roundTimeoutMs: z.number().step(1).min(0).default(0),
  maxConcurrentRuns: z.number().step(1).min(1).default(2),
  maxRunsPerDirectory: z.number().step(1).min(1).default(1),
  callTimeoutMs: z.number().step(1).min(1),
  workerDeny: z.array(z.string().min(1)).default(undefined),
})

/** Report a recoverable anomaly; never let logging break the loop. */
function safeWarn(ctx, ...args) {
  try {
    if (ctx.logger && typeof ctx.logger.warn === 'function') ctx.logger.warn(...args)
  } catch { /* ignore */ }
}

/** Install one Ralph loop composition. */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  /** @type {Map<string, { round: number, attachment?: { captured(): object | undefined } }>} */
  const rounds = new Map()
  const disposers = new Map()
  const activeDisposes = new Set()
  const activeRunsByDir = new Map()
  let activeRuns = 0

  // Unload waits for in-flight worker teardowns (bounded), then releases every
  // per-agent registration this plugin installed (worker restrictions and the
  // report runtime), which otherwise live on the workers' own agent scopes.
  ctx.effect(() => async () => {
    if (activeDisposes.size > 0) {
      const settled = Promise.allSettled([...activeDisposes])
      await Promise.race([
        settled,
        new Promise((resolve) => { const t = setTimeout(resolve, 10_000); if (typeof t.unref === 'function') t.unref() }),
      ])
      if (activeDisposes.size > 0) safeWarn(ctx, `ralph: ${activeDisposes.size} worker teardown(s) still pending at unload`)
    }
    for (const dispose of [...disposers.values()]) {
      try { if (typeof dispose === 'function') dispose() } catch { /* the agent ctx may already be disposing */ }
    }
    disposers.clear()
  }, 'dsh-ralph: worker teardown')

  /**
   * Short-lived worker disposal; tracked so unload can wait for it (bounded).
   * Deliberately NOT registered with `ctx.fiber.task()`: Cordis's unload waits
   * for fiber tasks WITHOUT a timeout before running effect disposers, which
   * would bypass the 10 s bound below when a worker is stuck in a tool call.
   * The async wrapper turns a synchronous throw from dispose() into a rejection.
   */
  function disposeWorker(activation) {
    const run = async () => {
      try {
        await activation.dispose()
      } catch (err) {
        if (!ctx.fiber.signal.aborted) safeWarn(ctx, 'ralph: dispose failed', err)
      }
    }
    const task = run()
    activeDisposes.add(task)
    return task.finally(() => activeDisposes.delete(task))
  }

  const workerLabelPattern = /^Ralph r[0-9a-z]{6} round \d+$/

  /**
   * A Ralph worker from an earlier (or the current) run, identified by its own
   * durable descriptor label. Only the first descriptor is authoritative (like
   * the host's foldSubagentDescriptor), and a descriptor inherited from a fork
   * prefix (isOwnSeq false) does not make the fork a worker.
   */
  function isRalphWorker(agent) {
    try {
      const session = agent.session
      // snapshotEvents() is deprecated in rc.1 but still available; keep the
      // listener synchronous so registration precedes the worker's first request.
      for (const ev of session.snapshotEvents()) {
        if (ev.type !== 'subagent/descriptor') continue
        if (typeof session.isOwnSeq === 'function' && !session.isOwnSeq(ev.seq)) return false
        const label = ev.data?.label
        return typeof label === 'string' && workerLabelPattern.test(label)
      }
    } catch { /* treat as unknown */ }
    return false
  }

  // 1. Global monotonic guard: only a top-level session (delegation depth 0) may call ralph.
  ctx.effect(() => ctx.tools.guard(createRalphGuard({ toolName: config.toolName, delegationDepthOf })), 'dsh-ralph: root-only guard')

  // 2. Per-agent setup: the round's worker gets the report runtime and the deny list;
  //    an earlier worker that was resumed gets the deny list only.
  ctx.on('agent/created', ({ agent }) => {
    try {
      const round = rounds.get(agent.id)
      if (round !== undefined) {
        const dispose = agent.ctx.effect(() => {
          const attachment = attachReportRuntime({
            workerCtx: agent.ctx,
            round,
            reportToolName: config.reportToolName,
            maxHandoffChars: config.maxHandoffChars,
            defineTool,
            ToolArgsError,
            RalphError,
            canComplete: () => agent.inbox.nextStep.length === 0 && agent.inbox.nextTurn.length === 0,
            validateReport,
          })
          round.attachment = attachment
          const releaseRestriction = agent.ctx.tools.restrict({ deny: config.workerDeny })
          return () => {
            try { attachment.dispose() } catch { /* agent ctx is disposing */ }
            try { if (typeof releaseRestriction === 'function') releaseRestriction() } catch { /* agent ctx is disposing */ }
            // Keep round.attachment readable until the loop removes the round entry;
            // captured() stays valid after teardown.
          }
        })
        disposers.set(agent.id, dispose)
      } else if (isRalphWorker(agent)) {
        const dispose = agent.ctx.effect(() => agent.ctx.tools.restrict({ deny: config.workerDeny }))
        disposers.set(agent.id, dispose)
      }
    } catch (error) {
      // A failure for the current round's worker fails agent creation on purpose
      // (the round fails fast instead of spending a model call without a report tool).
      if (rounds.has(agent.id)) throw error
      safeWarn(ctx, 'ralph: worker setup failed', error)
    }
    // Must return undefined: a truthy return would bail the serial dispatch and
    // silently skip every later agent/created listener.
    return undefined
  }, { global: true })

  ctx.on('agent/disposed', ({ agent }) => { disposers.delete(agent.id) }, { global: true })

  // 3. Optional usage-policy system prompt section (the old tool:ralph guidance).
  if (config.promptSection) {
    ctx.systemPrompt.section({
      name: 'tool:ralph',
      order: ctx.systemPrompt.getSectionOrder('TOOL_SUBAGENT'),
      text: `Use the \`${config.toolName}\` tool only when the human user directly asks for a Ralph loop or fresh-agent iteration; ordinary long-running work belongs in this session. Completion and blockers are worker reports, not independent evaluation.`,
      retirement: `The ${config.toolName} tool is no longer available. Its guidance no longer applies.`,
    })
  }

  // 4. The model-facing ralph tool.
  const usagePolicy = `Use it only when the human user directly asks for a Ralph loop or fresh-agent iteration; ordinary long-running work belongs in this session.`
  const description = 'Run a foreground Ralph loop toward one immutable objective. Only a top-level session (delegation depth 0) can start a loop. Each round starts a fresh agent that sees neither this conversation nor earlier rounds: it works in the shared workspace, which is the loop\'s long-term memory, and only a bounded structured report carries over to the next round. The call returns when a worker reports completion or a concrete blocker, or at the round limit; these are worker reports, not independent verification. Each worker acts within the permission scope fixed at the start and cannot ask for approval.'
    + (config.promptSection ? '' : ` ${usagePolicy}`)

  const ralphTool = defineTool({
    name: config.toolName,
    host: 'independent',
    description,
    parameters: {
      objective: { type: 'string', required: true, description: 'The immutable completion objective for every round. Workers see only this and the previous round\'s report, so state the goal, constraints, and what counts as done.' },
      maxRounds: { type: 'integer', description: `Optional round cap. Defaults to ${config.defaultRounds} and cannot exceed ${config.maxRounds}.` },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', enum: ['complete', 'blocked', 'budget-limited'], required: true },
          roundsStarted: { type: 'integer', required: true },
          report: { type: 'json', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: render.renderTerminal(value, config.maxResultChars) }],
      presentationMeta: (_args, value) => ({ status: value.status, roundsStarted: value.roundsStarted }),
    },
    ...(config.callTimeoutMs !== undefined ? { timeoutMs: config.callTimeoutMs } : {}),
    presentCall: (args) => ({ card: 'generic', title: 'Ralph', rawInput: args.objective }),
    async execute(args, exec) {
      const parent = exec.agent
      if (parent === undefined || parent === null) {
        throw new ToolContextUnavailableError('ralph tool requires a calling agent (exec.agent was undefined)')
      }
      const objective = typeof args.objective === 'string' ? args.objective.trim() : ''
      if (objective.length === 0) throw new ToolArgsError(['Ralph objective must be a non-empty string'])
      if (objective.length > config.maxObjectiveChars) throw new ToolArgsError([`Ralph objective is too long (${objective.length} > ${config.maxObjectiveChars} characters)`])
      let maxRounds
      try { maxRounds = resolveMaxRounds(args.maxRounds, config) } catch (error) { throw new ToolArgsError([error.message]) }
      exec.signal.throwIfAborted()

      function requireServices() {
        const permissionPresets = ctx.get('permissionPresets')
        const planMode = ctx.get('planMode')
        const sandboxPolicy = ctx.get('sandboxPolicy')
        if (!permissionPresets || !planMode || !sandboxPolicy) {
          throw new ToolContextUnavailableError('ralph requires the permissionPresets, planMode, and sandboxPolicy services')
        }
        return { permissionPresets, planMode, sandboxPolicy }
      }

      function requireProvider() {
        const provider = ctx.subagents.getProvider(config.provider)
        if (provider === undefined) {
          throw new RalphError(`Ralph subagent provider "${config.provider}" is not registered`, 'RALPH_PROVIDER_UNAVAILABLE')
        }
        if (provider.continuable !== true || provider.inheritsParentContext !== false) {
          throw new RalphError(`Ralph provider "${config.provider}" must be a local fresh-context backend (continuable, inheritsParentContext: false)`, 'RALPH_PROVIDER_UNSUPPORTED')
        }
        const caps = provider.capabilities ?? {}
        if (!caps.depthLimit) throw new RalphError(`Ralph provider "${config.provider}" cannot enforce maxDepth`, 'RALPH_PROVIDER_UNSUPPORTED')
        if (config.agentPreset !== undefined && !caps.agentPreset) throw new RalphError(`Ralph provider "${config.provider}" cannot select an agent preset`, 'RALPH_PROVIDER_UNSUPPORTED')
        if (config.agentOptions !== undefined && !caps.agentOptions) throw new RalphError(`Ralph provider "${config.provider}" cannot apply agentOptions`, 'RALPH_PROVIDER_UNSUPPORTED')
        return provider
      }

      function requireDepth() {
        const depth = ctx.subagents.resolveMaxDepth()
        if (!Number.isSafeInteger(depth) || depth < 1) {
          throw new RalphError('The host delegation depth setting does not allow Ralph workers (maxDepth must be at least 1).', 'RALPH_DEPTH_EXCEEDED')
        }
        return depth
      }

      // --- one-time preflight ---
      requireServices()
      requireProvider()
      if (config.agentPreset !== undefined) {
        const presets = ctx.get('agentPresets')
        if (presets === undefined) throw new RalphError('Ralph agentPreset requires the agent-presets service', 'RALPH_PRESET_UNAVAILABLE')
        let preset
        try { preset = await presets.resolve(config.agentPreset) } catch (error) {
          throw new RalphError(`Ralph agent preset "${config.agentPreset}" is unavailable: ${error instanceof Error ? error.message : String(error)}`, 'RALPH_PRESET_UNAVAILABLE', { cause: error })
        }
        if (preset !== undefined && preset !== null && preset.broken !== undefined) {
          throw new RalphError(`Ralph agent preset "${config.agentPreset}" is broken: ${String(preset.broken)}`, 'RALPH_PRESET_UNAVAILABLE')
        }
      }
      let roundMaxDepth = requireDepth()

      let directoryKey = ''
      try {
        const workingDirectory = ctx.get('workingDirectory')
        const dir = workingDirectory?.get(parent.session)
        // Fold case only on the case-insensitive filesystems (Windows, default macOS).
        if (typeof dir === 'string') directoryKey = (process.platform === 'win32' || process.platform === 'darwin') ? dir.toLowerCase() : dir
      } catch { /* fall back to a shared key */ }
      if (activeRuns >= config.maxConcurrentRuns) {
        throw new RalphError(`Ralph is busy: ${activeRuns} run(s) are active (maxConcurrentRuns: ${config.maxConcurrentRuns}).`, 'RALPH_BUSY')
      }
      if ((activeRunsByDir.get(directoryKey) ?? 0) >= config.maxRunsPerDirectory) {
        throw new RalphError(`Ralph is busy in this working directory (maxRunsPerDirectory: ${config.maxRunsPerDirectory}).`, 'RALPH_BUSY')
      }

      /** Every-round recheck: changes during a long foreground loop must not widen the worker's scope. */
      function recheck() {
        const { permissionPresets, planMode, sandboxPolicy } = requireServices()
        requireProvider()
        roundMaxDepth = requireDepth()
        let capacity
        try { capacity = ctx.subagents.capacityOf(parent) } catch (error) {
          throw new RalphError(`Ralph could not observe subagent capacity: ${error instanceof Error ? error.message : String(error)}`, 'RALPH_ACTIVATION_FAILED', { cause: error })
        }
        if (capacity.running >= capacity.limit) {
          throw new RalphError(`Ralph needs a free subagent slot but all ${capacity.limit} are in use.`, 'RALPH_CAPACITY')
        }
        let plan, mode, identity
        try {
          plan = planMode.get(parent)
          mode = sandboxPolicy.overrideOf(parent.session) ?? sandboxPolicy.defaultMode
          identity = permissionPresets.current(parent.session)
        } catch (error) {
          throw new RalphError(`Ralph could not read the parent session's permission state: ${error instanceof Error ? error.message : String(error)}`, 'RALPH_ACTIVATION_FAILED', { cause: error })
        }
        if (plan !== undefined && plan !== null && (plan.active === true || plan.pending === true)) {
          throw new RalphError('Ralph cannot run while the session is in plan mode (including a pending switch).', 'RALPH_PLAN_MODE')
        }
        const full = mode === 'danger-full-access' || identity === 'danger-full-access'
        const auto = identity === 'auto'
        if ((full && !config.allowFullAccess) || (auto && !config.allowAuto)) {
          throw new RalphError(`Ralph workers would inherit full-access permissions (sandbox mode: ${mode}, preset: ${identity}); set allowFullAccess / allowAuto to allow this.`, 'RALPH_FULL_ACCESS_BLOCKED')
        }
      }

      const runTag = randomUUID().replace(/-/g, '').slice(0, 6)
      activeRuns += 1
      activeRunsByDir.set(directoryKey, (activeRunsByDir.get(directoryKey) ?? 0) + 1)
      try {
        return await runRalphLoop({
          rounds,
          objective,
          maxRounds,
          maxDepth: roundMaxDepth,
          reportToolName: config.reportToolName,
          maxResultChars: config.maxResultChars,
          RalphError,
          recheck,
          signalForRound: (round) => {
            const timer = config.roundTimeoutMs > 0 ? AbortSignal.timeout(config.roundTimeoutMs) : undefined
            const signal = AbortSignal.any([exec.signal, ctx.fiber.signal, ...(timer !== undefined ? [timer] : [])])
            const abortReason = () => {
              if (ctx.fiber.signal.aborted) return new RalphError('Ralph unloaded', 'RALPH_UNLOADED')
              if (exec.signal.aborted) return new DOMException('Ralph loop aborted', 'AbortError')
              return new RalphError(`Ralph round ${round} exceeded the round timeout.`, 'RALPH_ROUND_TIMEOUT')
            }
            return { signal, abortReason }
          },
          seam: {
            startWorker: async ({ round, childId, prompt, signal }) => {
              const activation = await ctx.subagents.startActivation({
                provider: config.provider,
                label: `Ralph r${runTag} round ${round}`,
                childId,
                prompt: [{ type: 'text', text: prompt }],
                parent,
                signal,
                delivery: 'caller',
                maxDepth: roundMaxDepth,
                ...(config.agentPreset !== undefined ? { agentPreset: config.agentPreset } : {}),
                ...(config.agentOptions !== undefined ? { agentOptions: config.agentOptions } : {}),
              })
              return { result: activation.result, dispose: () => disposeWorker(activation) }
            },
          },
        })
      } finally {
        activeRuns -= 1
        const left = (activeRunsByDir.get(directoryKey) ?? 1) - 1
        if (left <= 0) activeRunsByDir.delete(directoryKey)
        else activeRunsByDir.set(directoryKey, left)
      }
    },
  })

  ctx.effect(() => ctx.tools.register(ralphTool), 'dsh-ralph: ralph tool')
}

export { normalizeConfig } from './config.js'
export { validateReport } from './report.js'
export { runRalphLoop } from './loop.js'
