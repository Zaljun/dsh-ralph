/** dsh-ralph configuration: defaults, validation, and the worker deny list. */

/** Extra tools denied to Ralph workers by default (beyond the configured tool name). */
export const DEFAULT_WORKER_DENY_EXTRA = Object.freeze([
  // loop and delegation: a worker is a leaf in P1
  'subagent', 'subagent_fork', 'list_subagent_models', 'interrupt_agent', 'list_agents', 'wait_agent', 'send_message',
  // cross-session side effects
  'session_send_message',
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  // cross-session context leaks
  'session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read',
  // changing directory or execution host
  'enter_worktree', 'exit_worktree', 'list_host', 'change_host',
  // human interaction and host control
  'ask_user_question', 'cua_run_code', 'cordis_inspect',
  // already refused by their own hosts for subagents; kept as defense in depth
  'schedule_create', 'schedule_edit', 'create_goal', 'update_goal',
])

export const DEFAULTS = Object.freeze({
  toolName: 'ralph',
  reportToolName: 'ralph_report',
  provider: 'spawn',
  defaultRounds: 16,
  maxRounds: 64,
  maxObjectiveChars: 8192,
  maxHandoffChars: 16384,
  maxResultChars: 16384,
  allowFullAccess: false,
  allowAuto: false,
  promptSection: true,
  roundTimeoutMs: 0,
  maxConcurrentRuns: 2,
  maxRunsPerDirectory: 1,
})

/** The default worker deny list for one configured tool name. */
export function defaultWorkerDeny(toolName) {
  return [toolName, ...DEFAULT_WORKER_DENY_EXTRA]
}

function fail(message) {
  throw new TypeError(`dsh-ralph: ${message}`)
}

function safeIntegerAtLeast(value, name, min) {
  if (!Number.isSafeInteger(value) || value < min) {
    fail(`${name} must be a ${min === 0 ? 'non-negative' : 'positive'} safe integer`)
  }
  return value
}

function normalizedName(value, name) {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) {
    fail(`${name} must be a non-empty string without surrounding whitespace`)
  }
  if (value === 'run_code') fail(`${name} must not be the reserved name run_code`)
  return value
}

function boolean(value, name) {
  if (typeof value !== 'boolean') fail(`${name} must be a boolean`)
  return value
}

/**
 * Validate a raw plugin config (already normalized by the Loader when the Config
 * schema is exported, or passed directly) and return a resolved snapshot.
 * @param {Record<string, unknown> | undefined} raw
 */
export function normalizeConfig(raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const pick = (key) => (input[key] === undefined ? DEFAULTS[key] : input[key])

  const toolName = normalizedName(pick('toolName'), 'toolName')
  const reportToolName = normalizedName(pick('reportToolName'), 'reportToolName')
  if (reportToolName === toolName) fail('reportToolName must differ from toolName')

  const provider = pick('provider')
  if (typeof provider !== 'string' || provider.length === 0 || provider !== provider.trim()) {
    fail('provider must be a non-empty string without surrounding whitespace')
  }

  const maxRounds = safeIntegerAtLeast(pick('maxRounds'), 'maxRounds', 1)
  const defaultRounds = Math.min(safeIntegerAtLeast(pick('defaultRounds'), 'defaultRounds', 1), maxRounds)
  const maxObjectiveChars = safeIntegerAtLeast(pick('maxObjectiveChars'), 'maxObjectiveChars', 1)
  const maxHandoffChars = safeIntegerAtLeast(pick('maxHandoffChars'), 'maxHandoffChars', 1)
  const maxResultChars = safeIntegerAtLeast(pick('maxResultChars'), 'maxResultChars', 1)
  const roundTimeoutMs = safeIntegerAtLeast(pick('roundTimeoutMs'), 'roundTimeoutMs', 0)
  const maxConcurrentRuns = safeIntegerAtLeast(pick('maxConcurrentRuns'), 'maxConcurrentRuns', 1)
  const maxRunsPerDirectory = safeIntegerAtLeast(pick('maxRunsPerDirectory'), 'maxRunsPerDirectory', 1)

  const allowFullAccess = boolean(pick('allowFullAccess'), 'allowFullAccess')
  const allowAuto = boolean(pick('allowAuto'), 'allowAuto')
  const promptSection = boolean(pick('promptSection'), 'promptSection')

  let workerDeny
  if (input.workerDeny === undefined) {
    workerDeny = defaultWorkerDeny(toolName)
  } else {
    if (!Array.isArray(input.workerDeny) || input.workerDeny.some(n => typeof n !== 'string' || n.length === 0)) {
      fail('workerDeny must be an array of non-empty tool names')
    }
    workerDeny = [...new Set(input.workerDeny)]
  }
  // tools.restrict() rejects the reserved program entry name.
  workerDeny = workerDeny.filter(n => n !== 'run_code')

  let agentPreset
  if (input.agentPreset !== undefined) {
    if (typeof input.agentPreset !== 'string' || input.agentPreset.length === 0) fail('agentPreset must be a non-empty string')
    agentPreset = input.agentPreset
  }

  let agentOptions
  if (input.agentOptions !== undefined) {
    if (input.agentOptions === null || typeof input.agentOptions !== 'object' || Array.isArray(input.agentOptions)) {
      fail('agentOptions must be an object')
    }
    agentOptions = { ...input.agentOptions }
  }

  let callTimeoutMs
  if (input.callTimeoutMs !== undefined) callTimeoutMs = safeIntegerAtLeast(input.callTimeoutMs, 'callTimeoutMs', 1)

  return {
    toolName, reportToolName, provider, defaultRounds, maxRounds, maxObjectiveChars, maxHandoffChars, maxResultChars,
    allowFullAccess, allowAuto, promptSection, roundTimeoutMs, maxConcurrentRuns, maxRunsPerDirectory,
    workerDeny, agentPreset, agentOptions, callTimeoutMs,
  }
}

/** Resolve the model-supplied round cap against the configured ceiling. */
export function resolveMaxRounds(requested, config) {
  if (requested === undefined) return config.defaultRounds
  if (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested < 1) {
    throw new RangeError('Ralph maxRounds must be a positive safe integer')
  }
  if (requested > config.maxRounds) {
    throw new RangeError(`Ralph maxRounds ${requested} exceeds the deployment ceiling ${config.maxRounds}`)
  }
  return requested
}
