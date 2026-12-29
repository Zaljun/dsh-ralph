import test from 'node:test'
import assert from 'node:assert/strict'
import { validateReport } from '../../lib/report.js'

const ok = () => ({ status: 'continue', summary: 'Did step one', evidence: ['ran the tests'], nextSteps: ['do step two'], blocker: '' })

test('accepts the three valid report shapes', () => {
  assert.deepEqual(validateReport(ok(), 16384), [])
  assert.deepEqual(validateReport({ ...ok(), status: 'complete', nextSteps: [] }, 16384), [])
  assert.deepEqual(validateReport({ ...ok(), status: 'blocked', nextSteps: [], blocker: 'needs network' }, 16384), [])
})

test('rejects non-object reports', () => {
  for (const v of [null, undefined, 'x', 42, []]) {
    assert.notDeepEqual(validateReport(v, 16384), [])
  }
})

test('requires exactly the five keys', () => {
  const missing = ok(); delete missing.blocker
  assert.match(validateReport(missing, 16384)[0], /exactly these keys/)
  assert.match(validateReport({ ...ok(), extra: 1 }, 16384)[0], /exactly these keys/)
})

test('requires normalized strings', () => {
  assert.match(validateReport({ ...ok(), summary: '  x' }, 16384).join(' '), /summary/)
  assert.match(validateReport({ ...ok(), summary: '' }, 16384).join(' '), /summary/)
  assert.match(validateReport({ ...ok(), summary: 5 }, 16384).join(' '), /summary/)
  assert.match(validateReport({ ...ok(), evidence: ['ok', ' pad'] }, 16384).join(' '), /evidence/)
  assert.match(validateReport({ ...ok(), evidence: ['ok', ''] }, 16384).join(' '), /evidence/)
  assert.match(validateReport({ ...ok(), evidence: ['ok', 3] }, 16384).join(' '), /evidence/)
  assert.match(validateReport({ ...ok(), nextSteps: 'x' }, 16384).join(' '), /nextSteps/)
  assert.match(validateReport({ ...ok(), blocker: undefined }, 16384).join(' '), /blocker/)
})

test('enforces the status-specific field rules', () => {
  assert.match(validateReport({ ...ok(), nextSteps: [] }, 16384).join(' '), /continuing report.*nextSteps/)
  assert.match(validateReport({ ...ok(), blocker: 'x' }, 16384).join(' '), /continuing report.*blocker/)
  assert.match(validateReport({ ...ok(), status: 'complete', evidence: [], nextSteps: [] }, 16384).join(' '), /completion report.*evidence/)
  assert.match(validateReport({ ...ok(), status: 'complete' }, 16384).join(' '), /completion report.*nextSteps/)
  assert.match(validateReport({ ...ok(), status: 'complete', nextSteps: [], blocker: 'x' }, 16384).join(' '), /completion report.*blocker/)
  assert.match(validateReport({ ...ok(), status: 'blocked', nextSteps: [], blocker: '' }, 16384).join(' '), /blocked report.*blocker/)
  assert.match(validateReport({ ...ok(), status: 'blocked', nextSteps: [], blocker: '  ' }, 16384).join(' '), /blocked report.*blocker/)
  assert.match(validateReport({ ...ok(), status: 'nope' }, 16384).join(' '), /status must be one of/)
})

test('rejects reports over maxHandoffChars instead of truncating', () => {
  const report = { ...ok(), summary: 'x'.repeat(200) }
  const violations = validateReport(report, 100)
  assert.ok(violations.some(v => v.includes('maxHandoffChars')))
  // exact boundary is accepted
  const size = JSON.stringify(report).length
  assert.deepEqual(validateReport(report, size), [])
})
