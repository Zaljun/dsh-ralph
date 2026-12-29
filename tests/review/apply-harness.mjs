/**
 * Independent apply()/glue harness for dsh-ralph. Runs under the DSH Node
 * runtime (so lib/index.js can load host packages from app.asar); it does NOT
 * boot DSH, touch ~/.dsh, or install anything.
 *
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & $env:DSH_NODE_EXECUTABLE tests/review/apply-harness.mjs
 *
 * It uses a fake Cordis-like ctx and a fake ctx.subagents seam, exercising the
 * real apply(), preflight/recheck, ralph tool, ralph_report registration,
 * confine list and report commit flow.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(import.meta.dirname, '..', '..')
const plugin = await import(pathToFileURL(path.join(root, 'lib', 'index.js')).href)
const { apply } = plugin
const { validateReport } = await import(pathToFileURL(path.join(root, 'lib', 'report.js')).href)
const { defaultWorkerDeny } = await import(pathToFileURL(path.join(root, 'lib', 'config.js')).href)

const COMPLETE = { status: 'complete', summary: 'done', evidence: ['ok'], nextSteps: [], blocker: '' }
const CONTINUE = { status: 'continue', summary: 'progress', evidence: ['e'], nextSteps: ['next'], blocker: '' }
const BLOCKED = { status: 'blocked', summary: 'stuck', evidence: [], nextSteps: [], blocker: 'needs human' }

const results = []
async function test(name, fn) {
  try { await fn(); results.push({ name, status: 'PASS' }) }
  catch (error) { results.push({ name, status: 'FAIL', error }) }
}
function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); promise.catch(() => {}); return { promise, resolve, reject } }
const tick = () => new Promise(r => setTimeout(r, 0))
const delay = (ms) => new Promise(r => setTimeout(r, ms))

function defaultProvider() {
  return { name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentPreset: true, agentOptions: true, depthLimit: true } }
}
function makeParent(id, dir) {
  return { id, options: {}, session: { header: { delegationDepth: 0 }, ...(dir === undefined ? {} : { dir }), snapshotEvents: () => [] } }
}

function createPluginCtx(servicesRef) {
  const controller = new AbortController()
  const state = {
    toolDefs: [], guards: [], sections: [], sectionOrders: [], listeners: new Map(), effects: [],
    logs: [], controller, removedTools: 0, removedGuards: 0, removedSections: 0, removedListeners: 0,
    fiberTaskCalls: 0,
    // Cordis ties ctx.on()/service registrations to the calling context automatically;
    // these stand in for that plugin-fiber cleanup (the plugin never stores them itself).
    autoDisposers: [],
  }
  const ctx = {
    effect(fn, label) {
      const result = fn()
      let disposed = false
      const dispose = () => { if (disposed) return; disposed = true; if (typeof result === 'function') return result() }
      state.effects.push({ label, dispose, result })
      return dispose
    },
    on(event, fn, options) {
      const arr = state.listeners.get(event) ?? []
      arr.push({ fn, options })
      state.listeners.set(event, arr)
      const dispose = () => {
        state.removedListeners += 1
        const current = state.listeners.get(event) ?? []
        state.listeners.set(event, current.filter(item => item.fn !== fn))
      }
      state.autoDisposers.push(dispose)
      return dispose
    },
    tools: {
      register(def) {
        state.toolDefs.push(def)
        return () => { state.removedTools += 1; state.toolDefs = state.toolDefs.filter(d => d !== def) }
      },
      guard(fn) {
        state.guards.push(fn)
        return () => { state.removedGuards += 1; state.guards = state.guards.filter(g => g !== fn) }
      },
    },
    systemPrompt: {
      section(def) {
        state.sections.push(def)
        const dispose = () => { state.removedSections += 1; state.sections = state.sections.filter(s => s !== def) }
        state.autoDisposers.push(dispose)
        return dispose
      },
      getSectionOrder(name) { state.sectionOrders.push(name); return 2800 },
    },
    logger: {
      warn(...args) { state.logs.push(args) },
      debug() {}, info() {}, error(...args) { state.logs.push(args) },
    },
    get(name) { return servicesRef[name] },
    fiber: { signal: controller.signal, task(fn) { state.fiberTaskCalls += 1; return Promise.resolve().then(fn) } },
    subagents: undefined,
  }
  return { ctx, state }
}

async function unloadPlugin(state) {
  for (const effect of [...state.effects]) await effect.dispose()
  for (const dispose of [...state.autoDisposers]) dispose()
}

function createWorkerAgent(spec, trackerHolder, reportToolName) {
  const tracker = {
    registered: [], guards: [], listeners: [], restrictions: [], restrictionsLifted: 0,
    cleanupFns: [], effectDisposers: [], effectDisposed: [], disposerCalls: 0, registerCalls: 0, restrictCalls: 0,
    failRegister: false, failRestrict: false,
  }
  trackerHolder.tracker = tracker
  const agentCtx = {
    effect(fn) {
      const cleanup = fn()
      tracker.cleanupFns.push(cleanup)
      let disposed = false
      const dispose = () => {
        if (disposed) return
        disposed = true
        tracker.effectDisposed.push(cleanup)
        if (typeof cleanup === 'function') return cleanup()
      }
      tracker.effectDisposers.push(dispose)
      return dispose
    },
    tools: {
      register(def) {
        tracker.registerCalls += 1
        if (tracker.failRegister) throw new Error(`register failed for ${def.name}`)
        tracker.registered.push(def)
        return () => { tracker.disposerCalls += 1; tracker.registered = tracker.registered.filter(d => d !== def) }
      },
      guard(fn) {
        tracker.guards.push(fn)
        return () => { tracker.disposerCalls += 1; tracker.guards = tracker.guards.filter(g => g !== fn) }
      },
      restrict(filter) {
        tracker.restrictCalls += 1
        if (tracker.failRestrict) throw new Error('restrict failed')
        if (Array.isArray(filter.deny) && filter.deny.includes('run_code')) throw new Error('run_code cannot be restricted')
        tracker.restrictions.push(filter)
        let active = true
        return () => {
          if (!active) return
          active = false
          tracker.restrictionsLifted += 1
          tracker.restrictions = tracker.restrictions.filter(entry => entry !== filter)
        }
      },
    },
    on(event, fn) {
      tracker.listeners.push({ event, fn })
      return () => { tracker.disposerCalls += 1; tracker.listeners = tracker.listeners.filter(l => l.fn !== fn) }
    },
  }
  const label = spec?.label
  const agent = {
    id: spec?.childId ?? 'worker-x',
    ctx: agentCtx,
    tracker,
    inbox: { nextStep: [], nextTurn: [] },
    options: { subagentDepth: 1 },
    session: {
      header: { delegationDepth: 1 },
      // Mirror rc.1: events carry seq and isOwnSeq() distinguishes own events from a
      // fork-inherited prefix. A freshly spawned/resumed worker owns its descriptor.
      snapshotEvents: () => (label === undefined ? [] : [{ type: 'subagent/descriptor', seq: 0, data: { label } }]),
      isOwnSeq: () => true,
    },
  }
  return agent
}

function makeAgentForCreated(agentId, label) {
  const holder = {}
  const agent = createWorkerAgent({ childId: agentId, label }, holder)
  return agent
}

function scenario(options = {}) {
  const servicesRef = {}
  const { ctx, state } = createPluginCtx(servicesRef)
  const ctrl = {
    plan: { active: false }, identity: 'custom', sandboxOverride: undefined, defaultMode: 'workspace-write',
    capacity: { running: 0, limit: 8 }, maxDepth: 1, preset: { id: 'preset' }, dir: 'C:\\work',
    ...options.ctrl,
  }
  const provider = Object.prototype.hasOwnProperty.call(options, 'provider') ? options.provider : defaultProvider()
  const config = options.config ?? {}
  const reportToolName = config.reportToolName ?? 'ralph_report'
  const toolName = config.toolName ?? 'ralph'
  const specs = []
  const disposeCalls = []
  const createdResults = []
  const behaviors = options.behaviors ?? []
  let createdCount = 0

  function emitCreated(agent) {
    const list = [...(state.listeners.get('agent/created') ?? [])]
    const out = []
    for (const { fn } of list) {
      const ret = fn({ agent })
      out.push(ret)
      if (ret !== undefined) break // host serial: truthy bails later listeners
    }
    return out
  }
  function emitDisposed(agent) {
    for (const { fn } of [...(state.listeners.get('agent/disposed') ?? [])]) fn({ agent })
  }

  const services = {
    permissionPresets: { current: () => { if (ctrl.identityThrows) throw new Error('identity read failed'); return ctrl.identity } },
    planMode: { get: () => { if (ctrl.planThrows) throw new Error('plan read failed'); return ctrl.plan } },
    sandboxPolicy: {
      overrideOf: () => { if (ctrl.overrideThrows) throw new Error('sandbox override read failed'); return ctrl.sandboxOverride },
      get defaultMode() { return ctrl.defaultMode },
    },
    workingDirectory: { get: (session) => (options.dirOf ? options.dirOf(session) : (session?.dir ?? ctrl.dir)) },
    agentPresets: {
      resolve: async (id) => (ctrl.presetResolve ? ctrl.presetResolve(id) : ctrl.preset),
    },
    subagents: {
      getProvider: (name) => (provider && provider.name === name ? provider : undefined),
      resolveMaxDepth: () => ctrl.maxDepth,
      capacityOf: (parent) => (ctrl.capacityOf ? ctrl.capacityOf(parent) : ctrl.capacity),
      startActivation: async (spec) => {
        specs.push(spec)
        createdCount += 1
        const holder = {}
        const agent = createWorkerAgent(spec, holder, reportToolName)
        if (options.failFirstWorkerSetup === true && createdCount === 1) agent.tracker.failRegister = true
        // agent/created is serial and awaited before creation returns in the host
        createdResults.push(emitCreated(agent))
        const d = deferred()
        const activation = {
          childId: spec.childId, messageId: 'msg-1', name: 'agent-1',
          result: d.promise,
          dispose: async () => {
            if (disposeCalls.includes(spec.childId)) return
            disposeCalls.push(spec.childId)
            if (options.disposeDelayMs) await new Promise((resolve) => setTimeout(resolve, options.disposeDelayMs))
            // Disposing the agent's ctx runs the effect disposers the plugin stored.
            for (const dispose of agent.tracker.effectDisposers) {
              try { if (typeof dispose === 'function') dispose() } catch { /* ctx disposing */ }
            }
            emitDisposed(agent)
          },
        }
        // The real activation spec has no round field; derive it from the label.
        const roundMatch = / round (\d+)$/.exec(spec.label ?? '')
        const roundNumber = roundMatch ? Number(roundMatch[1]) : specs.length
        const behavior = behaviors[roundNumber - 1] ?? (behaviors.length ? behaviors[behaviors.length - 1] : undefined)
        if (behavior) {
          Promise.resolve()
            .then(() => behavior({ spec, agent, tracker: agent.tracker, result: d, reportToolName, toolName, ctrl, state, services, parent: spec.parent }))
            .catch((error) => d.reject(error))
        } else {
          d.resolve({ stopReason: 'completed', output: [] })
        }
        return activation
      },
    },
  }
  Object.assign(servicesRef, services)
  for (const name of options.missingServices ?? []) delete servicesRef[name]
  ctx.subagents = servicesRef.subagents
  apply(ctx, config)
  const toolDef = state.toolDefs.find(d => d.name === toolName)
  const parent = makeParent('parent-agent')
  async function callRalph(args, { agent = parent, signal } = {}) {
    const exec = { agent, signal: signal ?? new AbortController().signal, callId: 'call-1' }
    return toolDef.execute(args, exec)
  }
  return { ctx, state, ctrl, services, servicesRef, config, toolDef, parent, specs, disposeCalls, createdResults, emitCreated, emitDisposed, callRalph, reportToolName, toolName, makeParent }
}

async function submitReport(agent, toolName, args, { parentToken } = {}) {
  const def = agent.tracker.registered.find(d => d.name === toolName)
  if (def === undefined) throw new Error(`report tool ${toolName} not registered on worker`)
  const exec = {
    name: toolName, token: Symbol('report'), callId: 'report-call',
    parent: parentToken === undefined ? undefined : { token: parentToken, host: undefined },
    concludeTurn() { this.concluded = true },
  }
  let value, error
  try { value = await def.execute(args, exec) } catch (e) { error = e }
  return { def, exec, value, error }
}
function emitResult(agent, exec, isError = false) {
  for (const l of [...agent.tracker.listeners]) if (l.event === 'tools/result') l.fn(exec, { isError, content: [] })
}
function reportAndComplete(report, { onSubmitted } = {}) {
  return async ({ agent, result, reportToolName }) => {
    const s = await submitReport(agent, reportToolName, report)
    if (s.error) throw s.error
    if (onSubmitted) onSubmitted({ agent, ...s })
    emitResult(agent, s.exec, false)
    result.resolve({ stopReason: 'completed', output: [] })
  }
}
function noReportComplete() {
  return async ({ result }) => { result.resolve({ stopReason: 'completed', output: [] }) }
}
function codeOf(error) { return error?.code ?? error?.name }
async function expectError(fn, code, labelText = '') {
  let error
  try { await fn() } catch (e) { error = e }
  assert.ok(error, `${labelText}: expected an error`)
  assert.equal(codeOf(error), code, `${labelText}: expected code ${code}, got ${codeOf(error)} (${error.message})`)
  return error
}

// ---------------------------------------------------------------------------
// 1. Plugin surface
// ---------------------------------------------------------------------------

await test('apply registers exactly one ralph tool, guard, prompt section and listeners', async () => {
  const s = scenario()
  assert.equal(s.state.toolDefs.length, 1)
  assert.equal(s.toolDef.name, 'ralph')
  assert.equal(s.toolDef.host, 'independent')
  assert.equal(s.toolDef.isConcurrencySafe, undefined)
  assert.equal(s.toolDef.guidance, undefined)
  assert.equal(s.toolDef.timeoutMs, undefined)
  assert.equal(s.toolDef.parameters.type, 'object')
  assert.equal(s.toolDef.parameters.properties.objective.type, 'string')
  assert.deepEqual(s.toolDef.parameters.required, ['objective'])
  assert.equal(s.toolDef.parameters.properties.maxRounds.type, 'integer')
  assert.match(s.toolDef.parameters.properties.maxRounds.description, /Defaults to 16 and cannot exceed 64/)
  assert.equal(s.toolDef.description,
    'Run a foreground Ralph loop toward one immutable objective. Only a top-level session (delegation depth 0) can start a loop. Each round starts a fresh agent that sees neither this conversation nor earlier rounds: it works in the shared workspace, which is the loop\'s long-term memory, and only a bounded structured report carries over to the next round. The call returns when a worker reports completion or a concrete blocker, or at the round limit; these are worker reports, not independent verification. Each worker acts within the permission scope fixed at the start and cannot ask for approval.')
  assert.deepEqual(s.toolDef.output.schema, {
    type: 'object', additionalProperties: false,
    properties: {
      status: { type: 'string', enum: ['complete', 'blocked', 'budget-limited'] },
      roundsStarted: { type: 'integer' },
      report: {},
    },
    required: ['status', 'roundsStarted', 'report'],
  })
  assert.deepEqual(s.toolDef.presentCall({ objective: 'do x' }), { card: 'generic', title: 'Ralph', rawInput: 'do x' })
  const value = { status: 'complete', roundsStarted: 2, report: COMPLETE }
  const rendered = s.toolDef.output.render(undefined, value)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /^Ralph worker reported completion after 2 rounds\.\nFinal report:\n/)
  assert.deepEqual(s.toolDef.output.presentationMeta(undefined, value), { status: 'complete', roundsStarted: 2 })
  assert.equal(s.state.guards.length, 1)
  assert.equal(s.state.sections.length, 1)
  assert.deepEqual(s.state.sectionOrders, ['TOOL_SUBAGENT'])
  const section = s.state.sections[0]
  assert.equal(section.name, 'tool:ralph')
  assert.equal(section.order, 2800)
  assert.equal(section.retirement, 'The ralph tool is no longer available. Its guidance no longer applies.')
  assert.equal(section.text, 'Use the `ralph` tool only when the human user directly asks for a Ralph loop or fresh-agent iteration; ordinary long-running work belongs in this session. Completion and blockers are worker reports, not independent evaluation.')
  const created = [...(s.state.listeners.get('agent/created') ?? [])]
  const disposed = [...(s.state.listeners.get('agent/disposed') ?? [])]
  assert.equal(created.length, 1)
  assert.deepEqual(created[0].options, { global: true })
  assert.equal(disposed.length, 1)
  assert.deepEqual(disposed[0].options, { global: true })
  assert.equal(s.state.effects.filter(e => String(e.label).includes('dsh-ralph')).length, 3)
})

await test('retirement follows the configured toolName while the section name stays tool:ralph', async () => {
  const s = scenario({ config: { toolName: 'loop_it' } })
  assert.equal(s.state.sections.length, 1)
  const section = s.state.sections[0]
  assert.equal(section.name, 'tool:ralph')
  assert.equal(section.retirement, 'The loop_it tool is no longer available. Its guidance no longer applies.')
  assert.ok(section.text.startsWith('Use the `loop_it` tool only when the human user directly asks'))
  assert.ok(!section.retirement.includes('The ralph tool'))
})

await test('the global guard allows depth 0 and denies depth>=1/unknown for the configured name only', async () => {
  const s = scenario()
  const guard = s.state.guards[0]
  const depth0 = { options: {}, session: { header: { delegationDepth: 0 } } }
  const depth1 = { options: { subagentDepth: 1 }, session: { header: { delegationDepth: 1 } } }
  const depthFromHeader = { options: {}, session: { header: { delegationDepth: 2 } } }
  assert.equal(guard({ name: 'ralph', agent: depth0 }), undefined)
  assert.equal(guard({ name: 'ralph', agent: depth1 }).info.code, 'RALPH_ROOT_ONLY')
  assert.equal(guard({ name: 'ralph', agent: depthFromHeader }).info.code, 'RALPH_ROOT_ONLY')
  assert.equal(guard({ name: 'ralph', agent: undefined }).info.code, 'RALPH_ROOT_ONLY')
  assert.equal(guard({ name: 'ralph', agent: {} }).info.code, 'RALPH_ROOT_ONLY') // delegationDepthOf throws → deny
  assert.equal(guard({ name: 'ralph_report', agent: depth1 }), undefined)
  assert.equal(guard({ name: 'bash', agent: depth1 }), undefined)
  const custom = scenario({ config: { toolName: 'loop_it' } })
  const g2 = custom.state.guards[0]
  assert.equal(g2({ name: 'loop_it', agent: depth1 }).info.code, 'RALPH_ROOT_ONLY')
  assert.equal(g2({ name: 'ralph', agent: depth1 }), undefined)
  assert.equal(g2({ name: 'loop_it', agent: depth0 }), undefined)
})

await test('custom names, promptSection:false and callTimeoutMs alter the surface consistently', async () => {
  const s = scenario({ config: { toolName: 'loop_it', reportToolName: 'it_report', promptSection: false, callTimeoutMs: 1234, workerDeny: ['x'] } })
  assert.equal(s.state.sections.length, 0)
  assert.equal(s.toolDef.name, 'loop_it')
  assert.equal(s.toolDef.timeoutMs, 1234)
  assert.ok(s.toolDef.description.endsWith(' Use it only when the human user directly asks for a Ralph loop or fresh-agent iteration; ordinary long-running work belongs in this session.'))
  let seenPrompt
  const h = scenario({
    config: { toolName: 'loop_it', reportToolName: 'it_report', promptSection: false, callTimeoutMs: 1234, workerDeny: ['x'] },
    behaviors: [async (b) => {
      seenPrompt = b.spec.prompt[0].text
      assert.ok(seenPrompt.includes('`it_report`'))
      assert.ok(!seenPrompt.includes('`ralph_report`'))
      const r = await submitReport(b.agent, 'it_report', COMPLETE)
      assert.equal(r.error, undefined)
      emitResult(b.agent, r.exec, false)
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const res = await h.callRalph({ objective: 'goal' })
  assert.equal(res.status, 'complete')
  assert.equal(res.report.status, 'complete')
  assert.equal(h.specs.length, 1)
  assert.equal(h.specs[0].label.includes('round 1'), true)
  assert.deepEqual(h.createdResults[0], [undefined])
  assert.ok(seenPrompt.includes('Ralph round: 1 of 16.'))
})

// Capture worker trackers for the custom-name scenario above (behaviors receive agent).
// (A dedicated scenario follows so the assertion is explicit.)
await test('worker setup applies the configured workerDeny verbatim and registers the report tool', async () => {
  let tracker
  const h = scenario({
    config: { toolName: 'loop_it', reportToolName: 'it_report', promptSection: false, workerDeny: ['x'] },
    behaviors: [async (b) => {
      tracker = b.agent.tracker
      assert.deepEqual(b.agent.tracker.restrictions, [{ deny: ['x'] }])
      assert.equal(b.agent.tracker.registered.length, 1)
      assert.equal(b.agent.tracker.registered[0].name, 'it_report')
      const s = await submitReport(b.agent, 'it_report', COMPLETE)
      assert.equal(s.error, undefined)
      emitResult(b.agent, s.exec, false)
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const res = await h.callRalph({ objective: 'goal' })
  assert.equal(res.status, 'complete')
  assert.ok(tracker)
  assert.equal(h.state.sections.length, 0)
})

// ---------------------------------------------------------------------------
// 2. Full worker flow through the fake seam
// ---------------------------------------------------------------------------

await test('one-round completion: spec fields, report tool registration, result and teardown', async () => {
  let observed
  const h = scenario({
    behaviors: [async (b) => {
      observed = { agent: b.agent, spec: b.spec }
      assert.equal(b.agent.tracker.registered.length, 1)
      const def = b.agent.tracker.registered[0]
      assert.equal(def.name, 'ralph_report')
      assert.equal(def.host, 'independent')
      assert.equal(def.isConcurrencySafe, undefined)
      assert.deepEqual(b.agent.tracker.restrictions, [{ deny: defaultWorkerDeny('ralph') }])
      const s = await submitReport(b.agent, 'ralph_report', COMPLETE)
      assert.equal(s.error, undefined)
      assert.deepEqual(s.value, { accepted: true, round: 1, status: 'complete' })
      assert.equal(s.exec.concluded, true)
      emitResult(b.agent, s.exec, false)
      assert.equal(b.agent.tracker.guards[0]({ name: 'bash' }).info.code, 'RALPH_ROUND_CLOSED')
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const res = await h.callRalph({ objective: '  Reach the goal  ' })
  assert.deepEqual(res, { status: 'complete', roundsStarted: 1, report: COMPLETE })
  assert.equal(h.specs.length, 1)
  const spec = h.specs[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.delivery, 'caller')
  assert.equal(spec.maxDepth, 1)
  assert.equal(spec.parent, h.parent)
  assert.equal(spec.name, undefined)
  assert.match(spec.label, /^Ralph r[0-9a-z]{6} round 1$/)
  assert.match(spec.childId, /^[0-9a-f-]{36}$/)
  assert.equal(spec.agentPreset, undefined)
  assert.equal(spec.agentOptions, undefined)
  assert.ok(Array.isArray(spec.prompt))
  assert.equal(spec.prompt.length, 1)
  assert.equal(spec.prompt[0].type, 'text')
  assert.ok(spec.prompt[0].text.includes('Immutable objective (verbatim, JSON-encoded):\n"Reach the goal"'))
  assert.equal(spec.prompt[0].text.split('\n').filter(l => l.startsWith('Ralph round:')).length, 1)
  assert.ok(spec.signal instanceof AbortSignal)
  assert.deepEqual(h.createdResults[0], [undefined], 'agent/created listener returns undefined')
  assert.ok(observed.agent.tracker.cleanupFns.length === 1)
  await tick()
  assert.deepEqual(h.disposeCalls, [spec.childId])
  // teardown ran the attachment cleanup: report tool unregistered, restriction lifted
  assert.equal(observed.agent.tracker.registered.length, 0)
  assert.equal(observed.agent.tracker.restrictionsLifted, 1)
  assert.equal(h.state.logs.length, 0)
  // H2: disposal is tracked in activeDisposes, never registered as a fiber task
  // (Cordis would wait for fiber tasks without a timeout, bypassing the 10s bound).
  assert.equal(h.state.fiberTaskCalls, 0)
})

await test('two-round continue -> complete hands off the committed report only', async () => {
  const h = scenario({
    behaviors: [
      reportAndComplete(CONTINUE),
      reportAndComplete(COMPLETE),
    ],
  })
  const res = await h.callRalph({ objective: 'goal', maxRounds: 3 })
  assert.deepEqual(res, { status: 'complete', roundsStarted: 2, report: COMPLETE })
  assert.equal(h.specs.length, 2)
  assert.notEqual(h.specs[0].childId, h.specs[1].childId)
  assert.match(h.specs[0].label, /^Ralph r[0-9a-z]{6} round 1$/)
  assert.match(h.specs[1].label, /^Ralph r[0-9a-z]{6} round 2$/)
  assert.equal(h.specs[0].label.split(' ')[1], h.specs[1].label.split(' ')[1], 'same run tag')
  assert.ok(h.specs[1].prompt[0].text.includes(JSON.stringify(CONTINUE)))
  assert.ok(!h.specs[1].prompt[0].text.includes('First fresh worker') && h.specs[1].prompt[0].text.includes('Ralph round: 2 of 3.'))
  assert.deepEqual(h.disposeCalls, [h.specs[0].childId, h.specs[1].childId])
})

await test('blocked and budget-limited through the real tool', async () => {
  const blocked = scenario({ behaviors: [reportAndComplete(BLOCKED), reportAndComplete(COMPLETE)] })
  const r1 = await blocked.callRalph({ objective: 'goal' })
  assert.deepEqual(r1, { status: 'blocked', roundsStarted: 1, report: BLOCKED })
  assert.equal(blocked.specs.length, 1)
  const budget = scenario({ behaviors: [reportAndComplete(CONTINUE), reportAndComplete(CONTINUE)] })
  const r2 = await budget.callRalph({ objective: 'goal', maxRounds: 2 })
  assert.deepEqual(r2, { status: 'budget-limited', roundsStarted: 2, report: CONTINUE })
  assert.equal(budget.toolDef.output.render(undefined, r2)[0].text, 'Ralph reached its 2 rounds limit; the worker reported work remaining.\nFinal report:\n' + JSON.stringify(CONTINUE, null, 2))
})

await test('a completed worker with no report yields RALPH_REPORT_MISSING', async () => {
  const h = scenario({ behaviors: [noReportComplete()] })
  const error = await expectError(() => h.callRalph({ objective: 'goal' }), 'RALPH_REPORT_MISSING', 'missing report')
  assert.match(error.message, /^Ralph round 1 finished without a report\.\nNo previous handoff was available\.$/)
  assert.equal(h.disposeCalls.length, 1)
})

await test('report validation rejects and the worker retries in the same round', async () => {
  let firstError
  const h = scenario({
    behaviors: [async (b) => {
      const bad = await submitReport(b.agent, 'ralph_report', { ...COMPLETE, summary: ' padded ' })
      firstError = bad.error
      assert.equal(bad.error?.name, 'ToolArgsError')
      assert.equal(bad.error?.code, 'INVALID_ARGS')
      assert.ok(Array.isArray(bad.error?.violations) && bad.error.violations.some(v => /summary/.test(v)))
      assert.equal(bad.exec.concluded, undefined)
      const s = await submitReport(b.agent, 'ralph_report', COMPLETE)
      assert.equal(s.error, undefined)
      emitResult(b.agent, s.exec, false)
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const res = await h.callRalph({ objective: 'goal' })
  assert.equal(res.status, 'complete')
  assert.equal(firstError?.name, 'ToolArgsError')
})

await test('pending worker input refuses the report until processed', async () => {
  let pendingError
  const h = scenario({
    behaviors: [async (b) => {
      b.agent.inbox.nextStep = [{ type: 'text', text: 'stat' }]
      const blocked = await submitReport(b.agent, 'ralph_report', COMPLETE)
      pendingError = blocked.error
      assert.equal(blocked.error?.code, 'RALPH_REPORT_PENDING_INPUT')
      assert.equal(blocked.exec.concluded, undefined)
      b.agent.inbox.nextStep = []
      b.agent.inbox.nextTurn = [{ type: 'text', text: 'stat' }]
      assert.equal((await submitReport(b.agent, 'ralph_report', COMPLETE)).error?.code, 'RALPH_REPORT_PENDING_INPUT')
      b.agent.inbox.nextTurn = []
      const s = await submitReport(b.agent, 'ralph_report', BLOCKED)
      assert.equal(s.error, undefined)
      emitResult(b.agent, s.exec, false)
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const res = await h.callRalph({ objective: 'goal' })
  assert.equal(res.status, 'blocked')
  assert.equal(pendingError?.code, 'RALPH_REPORT_PENDING_INPUT')
})

await test('a post-execute error result discards the report and leaves the round open', async () => {
  const observations = {}
  const h = scenario({
    behaviors: [async (b) => {
      const s = await submitReport(b.agent, 'ralph_report', COMPLETE)
      assert.equal(s.error, undefined)
      emitResult(b.agent, s.exec, true)
      observations.guardAfterError = b.agent.tracker.guards[0]({ name: 'bash' })
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const error = await expectError(() => h.callRalph({ objective: 'goal' }), 'RALPH_REPORT_MISSING', 'report turned into error')
  assert.equal(observations.guardAfterError, undefined)
  assert.match(error.message, /finished without a report/)
})

await test('PTC: nested report commits only after the enclosing execution succeeds', async () => {
  // missing outer result → missing report
  const missingOuter = scenario({
    behaviors: [async (b) => {
      const outerToken = Symbol('outer')
      const s = await submitReport(b.agent, 'ralph_report', COMPLETE, { parentToken: outerToken })
      assert.equal(s.error, undefined)
      emitResult(b.agent, s.exec, false)
      const guard = b.agent.tracker.guards[0]({ name: 'bash' })
      assert.equal(guard?.info.code, 'RALPH_ROUND_CLOSED')
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  await expectError(() => missingOuter.callRalph({ objective: 'goal' }), 'RALPH_REPORT_MISSING', 'PTC missing outer')
  // outer success → complete
  const good = scenario({
    behaviors: [async (b) => {
      const outerToken = Symbol('outer')
      const s = await submitReport(b.agent, 'ralph_report', COMPLETE, { parentToken: outerToken })
      assert.equal(s.error, undefined)
      emitResult(b.agent, s.exec, false)
      assert.equal(b.agent.tracker.guards[0]({ name: 'bash' })?.info.code, 'RALPH_ROUND_CLOSED')
      emitResult(b.agent, { name: 'run_code', token: outerToken }, false)
      assert.equal(b.agent.tracker.guards[0]({ name: 'bash' })?.info.code, 'RALPH_ROUND_CLOSED')
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const res = await good.callRalph({ objective: 'goal' })
  assert.equal(res.status, 'complete')
  // outer failure → missing report
  const bad = scenario({
    behaviors: [async (b) => {
      const outerToken = Symbol('outer')
      const s = await submitReport(b.agent, 'ralph_report', COMPLETE, { parentToken: outerToken })
      emitResult(b.agent, s.exec, false)
      emitResult(b.agent, { name: 'run_code', token: outerToken }, true)
      assert.equal(b.agent.tracker.guards[0]({ name: 'bash' }), undefined)
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  await expectError(() => bad.callRalph({ objective: 'goal' }), 'RALPH_REPORT_MISSING', 'PTC outer failed')
})

await test('a non-completed stopReason fails with RALPH_ROUND_FAILED and diagnostic', async () => {
  const h = scenario({
    behaviors: [async (b) => {
      await submitReport(b.agent, 'ralph_report', COMPLETE) // staged but never committed
      b.result.resolve({ stopReason: 'max-tokens', diagnostic: 'cut off', output: [] })
    }],
  })
  const error = await expectError(() => h.callRalph({ objective: 'goal' }), 'RALPH_ROUND_FAILED', 'max-tokens')
  assert.equal(error.message, 'Ralph round 1 ended without a completed turn (stopReason: max-tokens). Diagnostic: cut off\nNo previous handoff was available.')
})

// ---------------------------------------------------------------------------
// 3. Worker-setup failure / resumed workers
// ---------------------------------------------------------------------------

await test('report-tool registration failure fails the round with RALPH_ACTIVATION_FAILED (fail-fast)', async () => {
  const h = scenario({ failFirstWorkerSetup: true, behaviors: [reportAndComplete(COMPLETE)] })
  const error = await expectError(() => h.callRalph({ objective: 'goal' }), 'RALPH_ACTIVATION_FAILED', 'registration failed')
  assert.match(error.message, /could not be started: register failed/)
  assert.equal(h.specs.length, 1)
  assert.equal(h.disposeCalls.length, 0)
})

await test('a resumed earlier Ralph worker gets the deny list only, no report tool; other agents are untouched', async () => {
  const s = scenario()
  const created = s.state.listeners.get('agent/created').map(l => l.fn)
  const resumed = makeAgentForCreated('old-worker', 'Ralph rab12cd round 3')
  let out
  for (const fn of created) out = fn({ agent: resumed })
  assert.equal(out, undefined)
  assert.deepEqual(resumed.tracker.restrictions, [{ deny: defaultWorkerDeny('ralph') }])
  assert.equal(resumed.tracker.registered.length, 0)
  assert.equal(resumed.tracker.guards.length, 0)

  const stranger = makeAgentForCreated('other-agent', 'Some other label')
  for (const fn of created) out = fn({ agent: stranger })
  assert.equal(out, undefined)
  assert.equal(stranger.tracker.restrictions.length, 0)
  assert.equal(stranger.tracker.registered.length, 0)

  // label must match the exact pattern (lowercase run tag, digits for round)
  for (const label of ['Ralph rABCDEF round 3', 'Ralph rab12c round 3', 'Ralph rab12cd round x', 'ralph rab12cd round 3']) {
    const a = makeAgentForCreated('x-' + label, label)
    for (const fn of created) fn({ agent: a })
    assert.equal(a.tracker.restrictions.length, 0, `label ${label} should not be treated as a Ralph worker`)
  }
})

await test('isRalphWorker: first own descriptor is authoritative; an inherited fork-prefix descriptor does not brand a fork', async () => {
  const s = scenario()
  const created = s.state.listeners.get('agent/created').map(l => l.fn)
  // Own descriptor → resumed Ralph worker.
  const own = makeAgentForCreated('own-worker', 'Ralph rab12cd round 3')
  for (const fn of created) fn({ agent: own })
  assert.equal(own.tracker.restrictions.length, 1)

  // Fork: the first descriptor is inherited from the parent (isOwnSeq false); the fork's
  // own descriptor comes later. Host foldSubagentDescriptor reads the first descriptor,
  // so this session is not a Ralph worker.
  const fork = makeAgentForCreated('forked-agent', 'Ralph rab12cd round 3')
  fork.session.snapshotEvents = () => [
    { type: 'subagent/descriptor', seq: 10, data: { label: 'Ralph rab12cd round 3' } },
    { type: 'subagent/descriptor', seq: 11, data: { label: 'Ralph rzzzzzz round 1' } },
  ]
  fork.session.isOwnSeq = (seq) => seq === 11
  for (const fn of created) fn({ agent: fork })
  assert.equal(fork.tracker.restrictions.length, 0)
  assert.equal(fork.tracker.registered.length, 0)

  // Multiple own descriptors: the first is authoritative (host appends exactly one).
  const multi = makeAgentForCreated('multi-worker', 'unused')
  multi.session.snapshotEvents = () => [
    { type: 'subagent/descriptor', seq: 0, data: { label: 'Ralph rab12cd round 1' } },
    { type: 'subagent/descriptor', seq: 1, data: { label: 'not ralph' } },
  ]
  multi.session.isOwnSeq = () => true
  for (const fn of created) fn({ agent: multi })
  assert.equal(multi.tracker.restrictions.length, 1)

  // Without isOwnSeq (older shape) the first-descriptor check still applies.
  const legacy = makeAgentForCreated('legacy-worker', 'Ralph rab12cd round 2')
  delete legacy.session.isOwnSeq
  for (const fn of created) fn({ agent: legacy })
  assert.equal(legacy.tracker.restrictions.length, 1)
})

await test('a resumed-worker restrict failure is logged and swallowed (listener returns undefined)', async () => {
  const s = scenario()
  const agent = makeAgentForCreated('old-worker-2', 'Ralph rab12cd round 1')
  agent.tracker.failRestrict = true
  let out = 'sentinel'
  for (const fn of s.state.listeners.get('agent/created').map(l => l.fn)) out = fn({ agent })
  assert.equal(out, undefined)
  assert.equal(s.state.logs.length, 1)
  assert.equal(s.state.logs[0][0], 'ralph: worker setup failed')
})

// ---------------------------------------------------------------------------
// 4. Preflight / recheck errors (through the real ralph tool)
// ---------------------------------------------------------------------------

await test('missing calling agent and bad arguments are rejected before any preflight', async () => {
  const s = scenario({ behaviors: [reportAndComplete(COMPLETE)] })
  const noAgent = await expectError(() => s.toolDef.execute({ objective: 'x' }, { signal: new AbortController().signal }), 'TOOL_CONTEXT_UNAVAILABLE', 'no agent')
  assert.match(noAgent.message, /calling agent/)
  for (const objective of ['', '   ', '\n\t', 5, null, undefined, ['x']]) {
    const e = await expectError(() => s.callRalph({ objective }), 'INVALID_ARGS', `objective ${String(objective)}`)
    assert.ok(e.violations?.some(v => /objective/.test(v)))
  }
  const long = await expectError(() => s.callRalph({ objective: 'x'.repeat(8193) }), 'INVALID_ARGS', 'objective too long')
  assert.match(long.message, /8193 > 8192/)
  for (const maxRounds of [0, -1, 1.5, NaN, '2', true, 65]) {
    const e = await expectError(() => s.callRalph({ objective: 'ok', maxRounds }), 'INVALID_ARGS', `maxRounds ${String(maxRounds)}`)
  }
  // the trimmed objective is what the worker sees and what the length limit measures
  const h = scenario({ behaviors: [async (b) => {
    assert.ok(b.spec.prompt[0].text.includes('"ok"'))
    const r = await submitReport(b.agent, 'ralph_report', COMPLETE)
    emitResult(b.agent, r.exec, false)
    b.result.resolve({ stopReason: 'completed', output: [] })
  }] })
  const res = await h.callRalph({ objective: '   ok   ' })
  assert.equal(res.status, 'complete')
})

await test('a pre-aborted caller signal throws AbortError before preflight', async () => {
  const s = scenario({ behaviors: [reportAndComplete(COMPLETE)] })
  const ac = new AbortController(); ac.abort()
  let error
  try { await s.callRalph({ objective: 'ok' }, { signal: ac.signal }) } catch (e) { error = e }
  assert.equal(error?.name, 'AbortError')
  assert.equal(s.specs.length, 0)
})

await test('missing security services fail closed with TOOL_CONTEXT_UNAVAILABLE', async () => {
  for (const name of ['permissionPresets', 'planMode', 'sandboxPolicy']) {
    const s = scenario({ missingServices: [name], behaviors: [reportAndComplete(COMPLETE)] })
    const e = await expectError(() => s.callRalph({ objective: 'ok' }), 'TOOL_CONTEXT_UNAVAILABLE', `missing ${name}`)
    assert.match(e.message, /permissionPresets, planMode, and sandboxPolicy/)
    assert.equal(s.specs.length, 0)
  }
})

await test('provider preflight: missing, wrong context/continuable, missing capabilities', async () => {
  let s = scenario({ provider: null, behaviors: [reportAndComplete(COMPLETE)] })
  await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PROVIDER_UNAVAILABLE', 'no provider')
  assert.equal(s.specs.length, 0)
  for (const patch of [
    { continuable: false },
    { continuable: undefined },
    { inheritsParentContext: true },
    { capabilities: { depthLimit: false, agentPreset: true, agentOptions: true } },
    { capabilities: {} },
  ]) {
    const provider = { ...defaultProvider(), ...patch }
    s = scenario({ provider, behaviors: [reportAndComplete(COMPLETE)] })
    await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PROVIDER_UNSUPPORTED', `provider ${JSON.stringify(patch)}`)
    assert.equal(s.specs.length, 0)
  }
  // config that asks for options the provider cannot apply
  for (const [config, patch] of [
    [{ agentPreset: 'p' }, { capabilities: { depthLimit: true, agentPreset: false, agentOptions: true } }],
    [{ agentOptions: { model: 'm' } }, { capabilities: { depthLimit: true, agentPreset: true, agentOptions: false } }],
  ]) {
    const provider = { ...defaultProvider(), ...patch }
    s = scenario({ config, provider, ctrl: { presetResolve: async () => ({ id: 'p' }) }, behaviors: [reportAndComplete(COMPLETE)] })
    await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PROVIDER_UNSUPPORTED', `cap ${JSON.stringify(config)}`)
    assert.equal(s.specs.length, 0)
  }
})

await test('agentPreset preflight: missing service, unknown preset, broken preset, success and forwarding', async () => {
  let s = scenario({ config: { agentPreset: 'p' }, missingServices: ['agentPresets'], behaviors: [reportAndComplete(COMPLETE)] })
  await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PRESET_UNAVAILABLE', 'missing preset service')
  s = scenario({ config: { agentPreset: 'p' }, ctrl: { presetResolve: async () => { throw new Error('not-found') } }, behaviors: [reportAndComplete(COMPLETE)] })
  const unknown = await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PRESET_UNAVAILABLE', 'unknown preset')
  assert.match(unknown.message, /not-found/)
  s = scenario({ config: { agentPreset: 'p' }, ctrl: { preset: { id: 'p', broken: 'activation failed' } }, behaviors: [reportAndComplete(COMPLETE)] })
  const broken = await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PRESET_UNAVAILABLE', 'broken preset')
  assert.match(broken.message, /broken: activation failed/)
  let specToCheck
  const s2 = scenario({ config: { agentPreset: 'p', agentOptions: { model: 'm' } }, ctrl: { preset: { id: 'p' } }, behaviors: [async (b) => { specToCheck = b.spec; const r = await submitReport(b.agent, 'ralph_report', COMPLETE); emitResult(b.agent, r.exec, false); b.result.resolve({ stopReason: 'completed', output: [] }) }] })
  await s2.callRalph({ objective: 'ok' })
  assert.equal(specToCheck.agentPreset, 'p')
  assert.deepEqual(specToCheck.agentOptions, { model: 'm' })
})

await test('host depth setting is validated every round; maxDepth is passed explicitly', async () => {
  for (const maxDepth of [0, -1, 1.5, NaN, undefined, '1', Infinity]) {
    const s = scenario({ ctrl: { maxDepth }, behaviors: [reportAndComplete(COMPLETE)] })
    await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_DEPTH_EXCEEDED', `maxDepth ${String(maxDepth)}`)
    assert.equal(s.specs.length, 0)
  }
  const s = scenario({ ctrl: { maxDepth: 7 }, behaviors: [reportAndComplete(CONTINUE), reportAndComplete(COMPLETE)] })
  const res = await s.callRalph({ objective: 'ok' })
  assert.equal(res.status, 'complete')
  assert.equal(s.specs[0].maxDepth, 7)
  assert.equal(s.specs[1].maxDepth, 7)
})

await test('L6: the host depth setting is re-read per round and the updated value is passed to that round', async () => {
  const s = scenario({ behaviors: [
    async (b) => {
      const r = await submitReport(b.agent, 'ralph_report', CONTINUE)
      emitResult(b.agent, r.exec, false)
      b.ctrl.maxDepth = 3
      b.result.resolve({ stopReason: 'completed', output: [] })
    },
    reportAndComplete(COMPLETE),
  ] })
  const res = await s.callRalph({ objective: 'ok' })
  assert.equal(res.status, 'complete')
  assert.equal(s.specs[0].maxDepth, 1)
  assert.equal(s.specs[1].maxDepth, 3, 'round 2 startActivation must use the re-read depth')

  // A depth setting that becomes invalid mid-loop rejects in the next recheck, with handoff.
  const bad = scenario({ behaviors: [
    async (b) => {
      const r = await submitReport(b.agent, 'ralph_report', CONTINUE)
      emitResult(b.agent, r.exec, false)
      b.ctrl.maxDepth = 0
      b.result.resolve({ stopReason: 'completed', output: [] })
    },
    reportAndComplete(COMPLETE),
  ] })
  const error = await expectError(() => bad.callRalph({ objective: 'ok' }), 'RALPH_DEPTH_EXCEEDED', 'mid-loop depth')
  assert.match(error.message, /Last successful handoff:\n\{/)
  assert.equal(bad.specs.length, 1)
})

await test('plan mode (active or pending) is rejected every round', async () => {
  for (const plan of [{ active: true }, { active: false, pending: true }, { active: true, pending: false }]) {
    const s = scenario({ ctrl: { plan }, behaviors: [reportAndComplete(COMPLETE)] })
    await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PLAN_MODE', `plan ${JSON.stringify(plan)}`)
    assert.equal(s.specs.length, 0)
  }
  for (const plan of [{ active: false }, { active: false, pending: false }, undefined, null]) {
    const s = scenario({ ctrl: { plan }, behaviors: [reportAndComplete(COMPLETE)] })
    const res = await s.callRalph({ objective: 'ok' })
    assert.equal(res.status, 'complete', `plan ${JSON.stringify(plan)} should pass`)
  }
  // mid-loop switch: round 1 continues, then pending plan mode blocks round 2
  const s = scenario({ behaviors: [
    async (b) => {
      const r = await submitReport(b.agent, 'ralph_report', CONTINUE)
      emitResult(b.agent, r.exec, false)
      b.ctrl.plan = { active: false, pending: true }
      b.result.resolve({ stopReason: 'completed', output: [] })
    },
    reportAndComplete(COMPLETE),
  ] })
  const e = await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_PLAN_MODE', 'mid-loop plan')
  assert.equal(s.specs.length, 1)
  // fixed: the mid-loop rejection carries the first handoff and is bounded
  assert.match(e.message, /Last successful handoff:\n\{/)
  assert.ok(e.message.includes('"summary": "progress"'))
  assert.ok(e.message.length <= 16384)
})

await test('L8: permission-state read failures are wrapped as RALPH_ACTIVATION_FAILED', async () => {
  for (const [flag, detail] of [['planThrows', 'plan read failed'], ['overrideThrows', 'sandbox override read failed'], ['identityThrows', 'identity read failed']]) {
    const h = scenario({ ctrl: { [flag]: true }, behaviors: [reportAndComplete(COMPLETE)] })
    const error = await expectError(() => h.callRalph({ objective: 'ok' }), 'RALPH_ACTIVATION_FAILED', flag)
    assert.match(error.message, /could not read the parent session's permission state/)
    assert.ok(error.message.includes(detail), `${flag}: ${error.message}`)
    assert.equal(h.specs.length, 0)
  }
})

await test('full-access and Auto identities are blocked unless the matching switches are on', async () => {
  const cases = [
    // [config flags, ctrl overrides, shouldPass]
    [{ allowFullAccess: false, allowAuto: false }, { sandboxOverride: 'danger-full-access' }, false],
    [{ allowFullAccess: true, allowAuto: false }, { sandboxOverride: 'danger-full-access' }, true],
    [{ allowFullAccess: false, allowAuto: false }, { identity: 'danger-full-access' }, false],
    [{ allowFullAccess: true, allowAuto: false }, { identity: 'danger-full-access' }, true],
    [{ allowFullAccess: false, allowAuto: false }, { identity: 'auto', sandboxOverride: 'danger-full-access' }, false],
    [{ allowFullAccess: false, allowAuto: true }, { identity: 'auto', sandboxOverride: 'danger-full-access' }, false],
    [{ allowFullAccess: true, allowAuto: false }, { identity: 'auto', sandboxOverride: 'danger-full-access' }, false],
    [{ allowFullAccess: true, allowAuto: true }, { identity: 'auto', sandboxOverride: 'danger-full-access' }, true],
    [{ allowFullAccess: false, allowAuto: true }, { identity: 'auto', defaultMode: 'danger-full-access' }, false],
    [{ allowFullAccess: true, allowAuto: true }, { identity: 'auto', defaultMode: 'danger-full-access' }, true],
    [{ allowFullAccess: false, allowAuto: false }, { sandboxOverride: 'workspace-write', identity: 'custom' }, true],
  ]
  for (const [config, ctrl, shouldPass] of cases) {
    const s = scenario({ config, ctrl, behaviors: [reportAndComplete(COMPLETE)] })
    if (shouldPass) {
      const res = await s.callRalph({ objective: 'ok' })
      assert.equal(res.status, 'complete', `${JSON.stringify(config)} ${JSON.stringify(ctrl)} should pass`)
    } else {
      await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_FULL_ACCESS_BLOCKED', `${JSON.stringify(config)} ${JSON.stringify(ctrl)}`)
      assert.equal(s.specs.length, 0)
    }
  }
  // mid-loop escalation to full access blocks round 2
  const s = scenario({ behaviors: [
    async (b) => {
      const r = await submitReport(b.agent, 'ralph_report', CONTINUE)
      emitResult(b.agent, r.exec, false)
      b.ctrl.sandboxOverride = 'danger-full-access'
      b.result.resolve({ stopReason: 'completed', output: [] })
    },
    reportAndComplete(COMPLETE),
  ] })
  const fullError = await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_FULL_ACCESS_BLOCKED', 'mid-loop full access')
  assert.match(fullError.message, /Last successful handoff:\n\{/)
  assert.ok(fullError.message.includes('"summary": "progress"'))
  assert.equal(s.specs.length, 1)
})

await test('subagent capacity is checked every round; capacityOf failure maps to ACTIVATION_FAILED', async () => {
  let s = scenario({ ctrl: { capacity: { running: 8, limit: 8 } }, behaviors: [reportAndComplete(COMPLETE)] })
  await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_CAPACITY', 'capacity full')
  assert.equal(s.specs.length, 0)
  s = scenario({ ctrl: { capacity: { running: 7, limit: 8 } }, behaviors: [reportAndComplete(COMPLETE)] })
  assert.equal((await s.callRalph({ objective: 'ok' })).status, 'complete')
  s = scenario({ ctrl: { capacityOf: () => { throw new Error('UNAUTHORIZED') } }, behaviors: [reportAndComplete(COMPLETE)] })
  const e = await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_ACTIVATION_FAILED', 'capacityOf throws')
  assert.match(e.message, /UNAUTHORIZED/)
  assert.equal(s.specs.length, 0)
  // mid-loop capacity exhaustion
  s = scenario({ behaviors: [
    async (b) => {
      const r = await submitReport(b.agent, 'ralph_report', CONTINUE)
      emitResult(b.agent, r.exec, false)
      b.ctrl.capacity = { running: 8, limit: 8 }
      b.result.resolve({ stopReason: 'completed', output: [] })
    },
    reportAndComplete(COMPLETE),
  ] })
  const capacityError = await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_CAPACITY', 'mid-loop capacity')
  assert.match(capacityError.message, /Last successful handoff:\n\{/)
  assert.ok(capacityError.message.includes('"summary": "progress"'))
  assert.equal(s.specs.length, 1)
})

await test('activeRuns / same-directory limits reject a concurrent run; counters are released afterwards', async () => {
  // same directory, maxConcurrentRuns 2 / maxRunsPerDirectory 1
  let gate = deferred()
  let s = scenario({
    config: { maxConcurrentRuns: 2, maxRunsPerDirectory: 1 },
    behaviors: [async (b) => {
      await gate.promise
      const r = await submitReport(b.agent, 'ralph_report', COMPLETE)
      emitResult(b.agent, r.exec, false)
      b.result.resolve({ stopReason: 'completed', output: [] })
    }],
  })
  const first = s.callRalph({ objective: 'first' })
  while (s.specs.length === 0) await tick()
  await expectError(() => s.callRalph({ objective: 'second' }), 'RALPH_BUSY', 'same dir busy')
  gate.resolve()
  assert.equal((await first).status, 'complete')
  gate = deferred()
  // after release a new call is accepted (counter decremented)
  const s2 = scenario({
    config: { maxConcurrentRuns: 1, maxRunsPerDirectory: 2 },
    behaviors: [async (b) => { await gate.promise; const r = await submitReport(b.agent, 'ralph_report', COMPLETE); emitResult(b.agent, r.exec, false); b.result.resolve({ stopReason: 'completed', output: [] }) }],
  })
  const secondFirst = s2.callRalph({ objective: 'first' })
  while (s2.specs.length === 0) await tick()
  // other directory still rejected by maxConcurrentRuns
  const other = makeParent('other-parent', 'D:\\other')
  await expectError(() => s2.callRalph({ objective: 'second' }, { agent: other }), 'RALPH_BUSY', 'concurrency busy')
  gate.resolve()
  assert.equal((await secondFirst).status, 'complete')
  // after completion, same-dir call works again
  const s3 = scenario({ config: { maxConcurrentRuns: 2, maxRunsPerDirectory: 1 }, behaviors: [reportAndComplete(COMPLETE)] })
  assert.equal((await s3.callRalph({ objective: 'again' })).status, 'complete')
  // two different directories are both allowed when maxConcurrentRuns=2 / maxRunsPerDirectory=1
  const bothGate = deferred()
  const s4 = scenario({
    config: { maxConcurrentRuns: 2, maxRunsPerDirectory: 1 },
    behaviors: [async (b) => { await bothGate.promise; const r = await submitReport(b.agent, 'ralph_report', COMPLETE); emitResult(b.agent, r.exec, false); b.result.resolve({ stopReason: 'completed', output: [] }) }],
  })
  const a = s4.callRalph({ objective: 'a' })
  while (s4.specs.length === 0) await tick()
  const b = s4.callRalph({ objective: 'b' }, { agent: makeParent('parent-b', 'D:\\other') })
  while (s4.specs.length < 2) await tick()
  bothGate.resolve()
  assert.equal((await a).status, 'complete')
  assert.equal((await b).status, 'complete')
})

await test('an already-aborted plugin fiber makes the run end with RALPH_UNLOADED (no worker started)', async () => {
  const s = scenario({ behaviors: [reportAndComplete(COMPLETE)] })
  s.state.controller.abort()
  await expectError(() => s.callRalph({ objective: 'ok' }), 'RALPH_UNLOADED', 'fiber aborted')
  assert.equal(s.specs.length, 0)
})

// ---------------------------------------------------------------------------
// 5. Cancellation / unload / cleanup
// ---------------------------------------------------------------------------

await test('caller cancellation mid-round returns promptly, disposes the worker, and the plugin can unload cleanly', async () => {
  const ac = new AbortController()
  const h = scenario({
    behaviors: [async () => { await new Promise(() => {}) }], // stuck worker
  })
  const run = h.callRalph({ objective: 'ok' }, { signal: ac.signal })
  while (h.specs.length === 0) await tick()
  const started = Date.now()
  ac.abort()
  let error
  try { await run } catch (e) { error = e }
  assert.equal(error?.name, 'AbortError')
  assert.ok(Date.now() - started < 500, 'tool returned promptly')
  await tick(); await tick()
  assert.equal(h.disposeCalls.length, 1)
  // unload the plugin: every effect disposer resolves, tool/guard/prompt/listeners are removed
  await unloadPlugin(h.state)
  assert.equal(h.state.toolDefs.length, 0)
  assert.equal(h.state.guards.length, 0)
  assert.equal(h.state.sections.length, 0)
  assert.equal(h.state.listeners.get('agent/created')?.length ?? 0, 0)
  assert.equal(h.state.listeners.get('agent/disposed')?.length ?? 0, 0)
})

await test('H2: unload waits for an in-flight worker teardown tracked in activeDisposes (not a fiber task)', async () => {
  const ac = new AbortController()
  const h = scenario({
    behaviors: [async () => { await new Promise(() => {}) }],
    disposeDelayMs: 60,
  })
  const run = h.callRalph({ objective: 'ok' }, { signal: ac.signal }).then(value => ({ value }), error => ({ error }))
  while (h.specs.length === 0) await tick()
  ac.abort()
  await tick() // let onAbort start the background dispose and register it
  const outcome = await run
  const error = outcome.error
  assert.equal(error?.name, 'AbortError')
  const started = Date.now()
  await unloadPlugin(h.state)
  const elapsed = Date.now() - started
  assert.ok(elapsed >= 40, `unload should wait for the tracked teardown (waited ${elapsed}ms)`)
  assert.equal(h.disposeCalls.length, 1)
  assert.equal(h.state.fiberTaskCalls, 0)
})

await test('plugin unload during a run ends the tool with RALPH_UNLOADED and disposes the worker', async () => {
  const h = scenario({ behaviors: [async () => { await new Promise(() => {}) }] })
  const run = h.callRalph({ objective: 'ok' })
  while (h.specs.length === 0) await tick()
  h.state.controller.abort()
  // simulate the Cordis unload of the plugin effects as well
  const unload = unloadPlugin(h.state)
  let error
  try { await run } catch (e) { error = e }
  assert.equal(error?.code, 'RALPH_UNLOADED')
  await unload
  await tick(); await tick()
  assert.equal(h.disposeCalls.length, 1)
})

await test('FIXED (was DEVIATION A): plugin unload releases the per-agent disposers stored for resumed workers (DESIGN §5.7)', async () => {
  const s = scenario()
  const agent = makeAgentForCreated('old-worker', 'Ralph rab12cd round 2')
  for (const fn of s.state.listeners.get('agent/created').map(l => l.fn)) fn({ agent })
  assert.equal(agent.tracker.restrictions.length, 1)
  // unload every plugin-level effect (tool/guard/listeners/teardown effect)
  await unloadPlugin(s.state)
  // The stored per-agent disposer now runs the agent-context cleanup: restriction lifted.
  assert.equal(agent.tracker.effectDisposed.length, 1)
  assert.equal(agent.tracker.restrictionsLifted, 1)
  assert.equal(agent.tracker.restrictions.length, 0)
})

await test('FIXED (was DEVIATION B): a second-round plan-mode rejection carries the last handoff (DESIGN §7.2(a)3)', async () => {
  const s = scenario({ behaviors: [
    async (b) => {
      const r = await submitReport(b.agent, 'ralph_report', CONTINUE)
      emitResult(b.agent, r.exec, false)
      b.ctrl.plan = { active: true }
      b.result.resolve({ stopReason: 'completed', output: [] })
    },
    reportAndComplete(COMPLETE),
  ] })
  let error
  try { await s.callRalph({ objective: 'ok' }) } catch (e) { error = e }
  assert.equal(error?.code, 'RALPH_PLAN_MODE')
  assert.match(error.message, /^Ralph cannot run while the session is in plan mode/)
  assert.match(error.message, /Last successful handoff:\n\{/)
  assert.ok(error.message.includes('"summary": "progress"'))
})

// ---------------------------------------------------------------------------

let failed = 0
for (const r of results) {
  let line = `[${r.status}] ${r.name}`
  if (r.error) line += `\n      ${r.error?.message ?? String(r.error)}`
  console.log(line)
  if (r.status === 'FAIL') failed += 1
}
console.log(`\nSUMMARY: ${results.length} checks; ${results.filter(r => r.status === 'PASS').length} PASS, ${results.filter(r => r.status === 'FAIL').length} FAIL`)
if (failed > 0) process.exitCode = 1
