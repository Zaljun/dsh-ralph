import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, resolveMaxRounds, defaultWorkerDeny, DEFAULTS } from '../../lib/config.js'

test('defaults resolve as designed', () => {
  const c = normalizeConfig({})
  assert.equal(c.toolName, 'ralph')
  assert.equal(c.reportToolName, 'ralph_report')
  assert.equal(c.provider, 'spawn')
  assert.equal(c.defaultRounds, 16)
  assert.equal(c.maxRounds, 64)
  assert.equal(c.maxObjectiveChars, 8192)
  assert.equal(c.maxHandoffChars, 16384)
  assert.equal(c.maxResultChars, 16384)
  assert.equal(c.allowFullAccess, false)
  assert.equal(c.allowAuto, false)
  assert.equal(c.promptSection, true)
  assert.equal(c.roundTimeoutMs, 0)
  assert.equal(c.maxConcurrentRuns, 2)
  assert.equal(c.maxRunsPerDirectory, 1)
  assert.deepEqual(c.workerDeny, defaultWorkerDeny('ralph'))
  for (const name of ['subagent', 'subagent_fork', 'list_subagent_models', 'interrupt_agent', 'list_agents', 'wait_agent', 'send_message', 'session_send_message', 'team_task_create', 'session_search', 'enter_worktree', 'list_host', 'ask_user_question', 'cua_run_code', 'cordis_inspect', 'schedule_create', 'create_goal']) {
    assert.ok(c.workerDeny.includes(name), `missing ${name}`)
  }
  assert.ok(!c.workerDeny.includes('run_code'))
  assert.equal(normalizeConfig(undefined).toolName, 'ralph')
})

test('workerDeny follows toolName and drops run_code', () => {
  const a = normalizeConfig({ toolName: 'loop_it' })
  assert.equal(a.workerDeny[0], 'loop_it')
  assert.ok(!a.workerDeny.includes('ralph'))
  const b = normalizeConfig({ workerDeny: ['run_code', 'x', 'x'] })
  assert.deepEqual(b.workerDeny, ['x'])
  // An explicit empty list means "deny nothing"; omitted means the default list.
  assert.deepEqual(normalizeConfig({ workerDeny: [] }).workerDeny, [])
})

test('defaultRounds is clamped to maxRounds', () => {
  assert.equal(normalizeConfig({ defaultRounds: 99, maxRounds: 10 }).defaultRounds, 10)
})

test('rejects invalid values', () => {
  assert.throws(() => normalizeConfig({ toolName: '' }), TypeError)
  assert.throws(() => normalizeConfig({ toolName: 'run_code' }), TypeError)
  assert.throws(() => normalizeConfig({ toolName: 'x', reportToolName: 'x' }), TypeError)
  assert.throws(() => normalizeConfig({ maxRounds: 0 }), TypeError)
  assert.throws(() => normalizeConfig({ maxRounds: 1.5 }), TypeError)
  assert.throws(() => normalizeConfig({ allowFullAccess: 'yes' }), TypeError)
  assert.throws(() => normalizeConfig({ workerDeny: 'ralph' }), TypeError)
  assert.throws(() => normalizeConfig({ roundTimeoutMs: -1 }), TypeError)
  assert.throws(() => normalizeConfig({ maxConcurrentRuns: 0 }), TypeError)
})

test('resolveMaxRounds enforces default and ceiling', () => {
  const c = normalizeConfig({})
  assert.equal(resolveMaxRounds(undefined, c), 16)
  assert.equal(resolveMaxRounds(5, c), 5)
  assert.equal(resolveMaxRounds(64, c), 64)
  assert.throws(() => resolveMaxRounds(65, c), RangeError)
  assert.throws(() => resolveMaxRounds(0, c), RangeError)
  assert.throws(() => resolveMaxRounds(1.5, c), RangeError)
  assert.throws(() => resolveMaxRounds('5', c), RangeError)
  assert.equal(DEFAULTS.maxRounds, 64)
})
