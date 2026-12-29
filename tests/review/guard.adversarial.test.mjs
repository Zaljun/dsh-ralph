// Independent adversarial tests for lib/guard.js (do not modify lib/).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRalphGuard } from '../../lib/guard.js'

const DENY_REASON = 'The Ralph loop can only be started by a top-level session (delegation depth 0), and only when the human user asks for it.'

test('only the configured tool name is guarded; every other name is untouched', () => {
  const guard = createRalphGuard({ toolName: 'my_loop', delegationDepthOf: () => 9 })
  assert.equal(guard({ name: 'my_loop', agent: {} }).info.code, 'RALPH_ROOT_ONLY')
  for (const name of ['ralph', 'ralph_report', 'my_loop2', 'MY_LOOP', 'my_loop ', 'my_loop\u0000', 'run_code', '', undefined, null, 0]) {
    assert.equal(guard({ name, agent: {} }), undefined, `name=${String(name)}`)
  }
  for (const exec of [undefined, null, 'my_loop', 0, false]) {
    assert.equal(guard(exec), undefined)
  }
  assert.equal(guard({}), undefined)
  assert.equal(guard({ agent: {} }), undefined)
})

test('execution objects with the configured name but no agent are denied with the exact shape', () => {
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => 0 })
  for (const agent of [undefined, null]) {
    const deny = guard({ name: 'ralph', agent })
    assert.equal(deny.reason, DENY_REASON)
    assert.deepEqual(deny.info, { name: 'RalphError', code: 'RALPH_ROOT_ONLY' })
  }
  // other falsy agents are still passed to the depth reader
  let seen = []
  const g2 = createRalphGuard({ toolName: 'ralph', delegationDepthOf: (agent) => { seen.push(agent); return 0 } })
  for (const agent of [0, false, '', NaN]) {
    assert.equal(g2({ name: 'ralph', agent }), undefined)
  }
  assert.deepEqual(seen, [0, false, '', NaN])
})

test('only a numerically exact 0 allows; every other depth shape is denied', () => {
  const allowed = [0, -0]
  const denied = [1, -1, 2, 0.5, -0.5, Infinity, -Infinity, NaN, '0', '', false, true, null, undefined, 0n, {}, [], [0], new Number(0), Symbol('0')]
  for (const depth of allowed) {
    const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => depth })
    assert.equal(guard({ name: 'ralph', agent: {} }), undefined, `allowed depth=${String(depth)}`)
  }
  for (const depth of denied) {
    const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => depth })
    const out = guard({ name: 'ralph', agent: {} })
    assert.equal(out?.info?.code, 'RALPH_ROOT_ONLY', `denied depth=${String(depth)}`)
    assert.equal(out?.reason, DENY_REASON)
  }
})

test('a throwing depth reader denies conservatively and does not throw', () => {
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => { throw new Error('unreadable') } })
  assert.doesNotThrow(() => guard({ name: 'ralph', agent: {} }))
  assert.equal(guard({ name: 'ralph', agent: {} }).info.code, 'RALPH_ROOT_ONLY')
  // Non-tool executions still pass even when the depth reader would throw
  assert.equal(guard({ name: 'bash', agent: {} }), undefined)
})

test('the exact agent object is passed to delegationDepthOf once per guarded call', () => {
  const agent = { id: 'a' }
  const calls = []
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: (a) => { calls.push(a); return 0 } })
  guard({ name: 'ralph', agent })
  guard({ name: 'bash', agent })
  assert.deepEqual(calls, [agent])
})

test('DOCUMENTED EDGE: a throwing name/agent getter escapes the guard (host objects are plain)', () => {
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => 0 })
  const exec = { get name() { throw new Error('boom') }, agent: {} }
  assert.throws(() => guard(exec), /boom/)
})
