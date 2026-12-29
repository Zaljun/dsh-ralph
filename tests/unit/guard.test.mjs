import test from 'node:test'
import assert from 'node:assert/strict'
import { createRalphGuard } from '../../lib/guard.js'

test('allows only depth 0 for the configured tool name', () => {
  let depth = 0
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => depth })
  assert.equal(guard({ name: 'ralph', agent: {} }), undefined)
  depth = 1
  const denied = guard({ name: 'ralph', agent: {} })
  assert.equal(denied.info.code, 'RALPH_ROOT_ONLY')
  assert.equal(denied.info.name, 'RalphError')
  assert.match(denied.reason, /delegation depth 0/)
  depth = 2
  assert.equal(guard({ name: 'ralph', agent: {} }).info.code, 'RALPH_ROOT_ONLY')
})

test('other tools are untouched', () => {
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => 5 })
  assert.equal(guard({ name: 'bash', agent: {} }), undefined)
  assert.equal(guard({ name: 'ralph_report', agent: {} }), undefined)
  assert.equal(guard(null), undefined)
  assert.equal(guard({}), undefined)
})

test('denies when the calling agent is missing or its depth is unreadable', () => {
  const guard = createRalphGuard({ toolName: 'ralph', delegationDepthOf: () => { throw new Error('bad depth') } })
  assert.equal(guard({ name: 'ralph', agent: undefined }).info.code, 'RALPH_ROOT_ONLY')
  assert.equal(guard({ name: 'ralph', agent: {} }).info.code, 'RALPH_ROOT_ONLY')
})
