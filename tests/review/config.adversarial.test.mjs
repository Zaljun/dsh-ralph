// Independent adversarial tests for lib/config.js (do not modify lib/).
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConfig, resolveMaxRounds, defaultWorkerDeny, DEFAULTS, DEFAULT_WORKER_DENY_EXTRA } from '../../lib/config.js'

const label = (v) => {
  try { return typeof v === 'symbol' ? 'symbol' : (JSON.stringify(v) ?? String(v)) }
  catch { return typeof v }
}

const DESIGN_EXTRA = [
  'subagent', 'subagent_fork', 'list_subagent_models', 'interrupt_agent', 'list_agents', 'wait_agent', 'send_message',
  'session_send_message',
  'team_task_create', 'team_task_list', 'team_task_get', 'team_task_update',
  'session_search', 'session_event_search', 'session_trace', 'session_event_trace', 'session_event_read',
  'enter_worktree', 'exit_worktree', 'list_host', 'change_host',
  'ask_user_question', 'cua_run_code', 'cordis_inspect',
  'schedule_create', 'schedule_edit', 'create_goal', 'update_goal',
]

test('defaults match DESIGN §5.9', () => {
  for (const raw of [undefined, null, {}, [], 'x', 42, { toolName: undefined }]) {
    const c = normalizeConfig(raw)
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
    assert.equal(c.agentPreset, undefined)
    assert.equal(c.agentOptions, undefined)
    assert.equal(c.callTimeoutMs, undefined)
  }
})

test('the default worker deny list equals DESIGN §5.7 exactly, in order, once each', () => {
  assert.deepEqual([...DEFAULT_WORKER_DENY_EXTRA], DESIGN_EXTRA)
  const expected = ['ralph', ...DESIGN_EXTRA]
  const c = normalizeConfig({})
  assert.deepEqual(c.workerDeny, expected)
  assert.equal(new Set(c.workerDeny).size, c.workerDeny.length)
  assert.equal(c.workerDeny.length, 29)
  assert.deepEqual(c.workerDeny, defaultWorkerDeny('ralph'))
  assert.ok(!c.workerDeny.includes('run_code'))
  assert.ok(!c.workerDeny.includes('ralph_report'))
  // every default entry is a non-empty string
  assert.ok(c.workerDeny.every(n => typeof n === 'string' && n.length > 0))
})

test('an explicit workerDeny list replaces the default; [] is an intentional empty list', () => {
  assert.deepEqual(normalizeConfig({ workerDeny: [] }).workerDeny, [])
  assert.deepEqual(normalizeConfig({ workerDeny: ['x'] }).workerDeny, ['x'])
  assert.deepEqual(normalizeConfig({ workerDeny: ['subagent'] }).workerDeny, ['subagent'])
  // de-duplicated, order preserved
  assert.deepEqual(normalizeConfig({ workerDeny: ['b', 'a', 'b', 'c', 'a'] }).workerDeny, ['b', 'a', 'c'])
  // run_code is filtered out (tools.restrict refuses it)
  assert.deepEqual(normalizeConfig({ workerDeny: ['run_code', 'x', 'run_code'] }).workerDeny, ['x'])
  assert.deepEqual(normalizeConfig({ workerDeny: ['run_code'] }).workerDeny, [])
  // default list is not mutated and result is a fresh array
  const input = ['x']
  const c = normalizeConfig({ workerDeny: input })
  input.push('y')
  assert.deepEqual(c.workerDeny, ['x'])
  const d = normalizeConfig({ toolName: 'z' })
  assert.equal(d.workerDeny[0], 'z')
  assert.ok(!d.workerDeny.includes('ralph'))
  // explicit list is not augmented with the tool name
  assert.deepEqual(normalizeConfig({ toolName: 'z', workerDeny: [] }).workerDeny, [])
})

test('invalid workerDeny shapes are rejected', () => {
  for (const bad of ['ralph', null, 0, {}, { 0: 'x' }, [1], [null], [undefined], [''], [['x']], [{}], [Symbol('x')], ['x', 2]]) {
    assert.throws(() => normalizeConfig({ workerDeny: bad }), TypeError, `workerDeny=${label(bad)}`)
  }
})

test('tool/report tool names are validated and must differ', () => {
  const invalidNames = ['', ' ralph', 'ralph ', '\tralph', 'ralph\n', 'run_code', 5, null, {}, [], true, new String('ralph')]
  for (const v of invalidNames) {
    assert.throws(() => normalizeConfig({ toolName: v }), TypeError, `toolName=${String(v)}`)
    assert.throws(() => normalizeConfig({ reportToolName: v }), TypeError, `reportToolName=${String(v)}`)
  }
  assert.throws(() => normalizeConfig({ toolName: 'x', reportToolName: 'x' }), /reportToolName must differ/)
  assert.throws(() => normalizeConfig({ toolName: 'ralph', reportToolName: 'ralph' }), /reportToolName must differ/)
  assert.doesNotThrow(() => normalizeConfig({ toolName: 'a', reportToolName: 'b' }))
  // values with internal whitespace/newlines are accepted by config validation
  assert.equal(normalizeConfig({ toolName: 'a b' }).toolName, 'a b')
})

test('numeric fields require safe integers within range', () => {
  const intFields = {
    defaultRounds: 1, maxRounds: 1, maxObjectiveChars: 1, maxHandoffChars: 1, maxResultChars: 1,
    roundTimeoutMs: 0, maxConcurrentRuns: 1, maxRunsPerDirectory: 1, callTimeoutMs: 1,
  }
  const badNumbers = [0, -1, 1.5, NaN, Infinity, -Infinity, '5', null, true, {}, [], 2n, new Number(3)]
  for (const [field, min] of Object.entries(intFields)) {
    for (const bad of badNumbers) {
      if (bad === 0 && min === 0) continue
      assert.throws(() => normalizeConfig({ [field]: bad }), TypeError, `${field}=${String(bad)}`)
    }
    // minimum is accepted (except maxRounds/defaultRounds where min=1 is accepted)
    assert.doesNotThrow(() => normalizeConfig({ [field]: min }), `${field}=${min}`)
    // safe integer ceiling accepted
    assert.doesNotThrow(() => normalizeConfig({ [field]: Number.MAX_SAFE_INTEGER }), `${field}=MAX_SAFE_INTEGER`)
    // above the safe range rejected
    assert.throws(() => normalizeConfig({ [field]: Number.MAX_SAFE_INTEGER + 1 }), TypeError, `${field}=unsafe`)
  }
})

test('booleans are strict and provider is a non-empty trimmed string', () => {
  for (const field of ['allowFullAccess', 'allowAuto', 'promptSection']) {
    for (const bad of ['true', 1, 0, null, {}, []]) {
      assert.throws(() => normalizeConfig({ [field]: bad }), TypeError, `${field}=${String(bad)}`)
    }
    assert.doesNotThrow(() => normalizeConfig({ [field]: true }))
    assert.doesNotThrow(() => normalizeConfig({ [field]: false }))
  }
  for (const bad of ['', ' spawn', 'spawn ', '\tspawn', 5, null, {}, []]) {
    assert.throws(() => normalizeConfig({ provider: bad }), TypeError, `provider=${String(bad)}`)
  }
})

test('agentPreset / agentOptions / callTimeoutMs optional validation', () => {
  for (const bad of ['', 5, null, {}, []]) {
    assert.throws(() => normalizeConfig({ agentPreset: bad }), TypeError, `agentPreset=${String(bad)}`)
  }
  assert.equal(normalizeConfig({ agentPreset: 'p' }).agentPreset, 'p')
  for (const bad of [null, 'x', 5, [], true, (() => {})()]) {
    if (bad === undefined) continue
    assert.throws(() => normalizeConfig({ agentOptions: bad }), TypeError, `agentOptions=${String(bad)}`)
  }
  const options = { model: 'm', nested: { a: 1 } }
  const c = normalizeConfig({ agentOptions: options })
  assert.deepEqual(c.agentOptions, options)
  assert.notEqual(c.agentOptions, options)
  assert.equal(c.agentOptions.nested, options.nested) // shallow copy
  assert.throws(() => normalizeConfig({ callTimeoutMs: 0 }), TypeError)
  assert.equal(normalizeConfig({ callTimeoutMs: 1 }).callTimeoutMs, 1)
  // unknown keys are ignored, values with whitespace are passed through by design (schema does not trim)
  assert.equal(normalizeConfig({ unknown: 1 }).toolName, 'ralph')
})

test('defaultRounds is clamped to maxRounds but never below 1', () => {
  assert.equal(normalizeConfig({ defaultRounds: 99, maxRounds: 10 }).defaultRounds, 10)
  assert.equal(normalizeConfig({ defaultRounds: 10, maxRounds: 10 }).defaultRounds, 10)
  assert.equal(normalizeConfig({ defaultRounds: 5, maxRounds: 10 }).defaultRounds, 5)
  assert.equal(normalizeConfig({ defaultRounds: 1 }).defaultRounds, 1)
  assert.throws(() => normalizeConfig({ defaultRounds: 0 }), TypeError)
  // clamp keeps resolveMaxRounds(undefined) <= maxRounds
  const c = normalizeConfig({ defaultRounds: 500, maxRounds: 64 })
  assert.equal(c.defaultRounds, 64)
  assert.equal(resolveMaxRounds(undefined, c), 64)
})

test('resolveMaxRounds accepts only explicit positive safe integers up to the ceiling', () => {
  const c = normalizeConfig({ defaultRounds: 16, maxRounds: 64 })
  assert.equal(resolveMaxRounds(undefined, c), 16)
  assert.equal(resolveMaxRounds(1, c), 1)
  assert.equal(resolveMaxRounds(64, c), 64)
  for (const bad of [0, -0, -1, 1.5, NaN, Infinity, -Infinity, '5', null, true, 2n, {}, []]) {
    assert.throws(() => resolveMaxRounds(bad, c), RangeError, `requested=${String(bad)}`)
  }
  for (const over of [65, 1000, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => resolveMaxRounds(over, c), /exceeds the deployment ceiling/, `requested=${over}`)
  }
  // default from a clamped config
  assert.equal(resolveMaxRounds(undefined, normalizeConfig({ defaultRounds: 10, maxRounds: 3 })), 3)
})

test('DOCUMENTED EDGE: agentPreset and workerDeny are not trimmed/validated against whitespace', () => {
  assert.equal(normalizeConfig({ agentPreset: ' preset ' }).agentPreset, ' preset ')
  assert.deepEqual(normalizeConfig({ workerDeny: [' '] }).workerDeny, [' '])
  // Both are deployment-provided strings; host lookups / tool matching will simply miss.
})
