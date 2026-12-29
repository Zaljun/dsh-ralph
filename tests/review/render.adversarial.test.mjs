// Independent adversarial tests for lib/render.js (do not modify lib/).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  boundText, renderTerminal, renderRoundFailure, renderMissingReport, renderRoundTimeout,
  renderActivationFailure, handoffSuffix, TRUNCATION_NOTICE,
} from '../../lib/render.js'

const LONE_SURROGATE = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/
const report = { status: 'complete', summary: 'all done', evidence: ['tests green'], nextSteps: [], blocker: '' }

test('boundText never exceeds maxChars for extreme budgets including 0 and 1', () => {
  const samples = [
    'a'.repeat(100),
    '😀'.repeat(80),
    'a' + '😀'.repeat(80),
    '😀'.repeat(80) + 'a',
    '中'.repeat(100),
    ('ab😀中'.repeat(40)),
  ]
  for (const text of samples) {
    for (const max of [0, 1, 2, 13, 14, 15, 16, 17, 20, 50, 99, 100]) {
      const out = boundText(text, max)
      assert.ok(out.length <= max, `len ${out.length} > ${max} for ${JSON.stringify(text.slice(0, 6))}`)
    }
  }
  assert.equal(boundText('a'.repeat(100), 0), '')
  assert.equal(boundText('a'.repeat(100), 1), '\n')
  assert.equal(boundText('a'.repeat(100), 13), TRUNCATION_NOTICE.slice(0, 13))
  assert.equal(boundText('a'.repeat(100), 14), TRUNCATION_NOTICE)
})

test('boundText never introduces a lone surrogate when the input has only valid pairs', () => {
  for (let pad = 0; pad < 8; pad++) {
    const text = 'a'.repeat(pad) + '😀' + 'b'.repeat(40)
    for (let max = 0; max <= 50; max++) {
      const out = boundText(text, max)
      assert.ok(!LONE_SURROGATE.test(out), `lone surrogate pad=${pad} max=${max}`)
      assert.ok(out.length <= max)
    }
  }
  // Specifically force the cut between the two halves of a surrogate pair:
  // cut = max - notice.length; place a high surrogate at cut-1 and low at cut.
  for (const pad of [1, 2, 3, 4, 5]) {
    const max = TRUNCATION_NOTICE.length + pad
    const text = 'a'.repeat(pad - 1) + '😀' + 'b'.repeat(30)
    const out = boundText(text, max)
    assert.ok(!LONE_SURROGATE.test(out))
    // backing off one unit means the emoji is dropped and the result is shorter than max
    assert.ok(out.length <= max)
    assert.ok(!out.includes('😀'))
    assert.ok(out.endsWith(TRUNCATION_NOTICE))
  }
})

test('boundText returns text unchanged at or above its length and marks truncation only when cut', () => {
  const t = 'short text'
  assert.equal(boundText(t, t.length), t)
  assert.equal(boundText(t, t.length + 100), t)
  const long = 'x'.repeat(100)
  const out = boundText(long, 30)
  assert.equal(out.length, 30)
  assert.ok(out.endsWith(TRUNCATION_NOTICE))
  assert.equal(out, 'x'.repeat(30 - TRUNCATION_NOTICE.length) + TRUNCATION_NOTICE)
})

test('every terminal render includes its envelope within maxResultChars', () => {
  for (const status of ['complete', 'blocked', 'budget-limited']) {
    const full = renderTerminal({ status, roundsStarted: 3, report }, 100000)
    assert.ok(full.length > 0)
    for (const max of [1, 5, 14, 15, 20, 40, 79, 80, full.length - 1]) {
      const out = renderTerminal({ status, roundsStarted: 3, report }, max)
      assert.ok(out.length <= max, `${status} max=${max}: ${out.length}`)
      if (max > TRUNCATION_NOTICE.length) assert.ok(out.endsWith(TRUNCATION_NOTICE), `${status} max=${max} truncated marker`)
    }
    assert.equal(renderTerminal({ status, roundsStarted: 3, report }, full.length), full)
  }
})

test('the report cannot push the rendered terminal text past maxResultChars', () => {
  const huge = { status: 'complete', summary: '😀'.repeat(5000), evidence: ['e'], nextSteps: [], blocker: '' }
  const out = renderTerminal({ status: 'complete', roundsStarted: 1, report: huge }, 200)
  assert.ok(out.length <= 200)
  assert.ok(out.endsWith(TRUNCATION_NOTICE))
  assert.ok(out.startsWith('Ralph worker reported completion after 1 round.\nFinal report:\n{'))
  assert.ok(!LONE_SURROGATE.test(out))
})

test('failure/missing/timeout/activation texts stay bounded, keep diagnostics and handoff', () => {
  const prev = { status: 'continue', summary: 's😀', evidence: [], nextSteps: ['n'], blocker: '' }
  const diag = 'boom 😀 '.repeat(50)
  for (const max of [1, 5, 14, 30, 80, 200]) {
    for (const fn of [
      () => renderRoundFailure({ round: 2, stopReason: 'error', diagnostic: diag, lastReport: prev }, max),
      () => renderMissingReport({ round: 2, lastReport: prev }, max),
      () => renderRoundTimeout({ round: 2, lastReport: prev }, max),
      () => renderActivationFailure({ round: 2, reason: diag, lastReport: prev }, max),
    ]) {
      const out = fn()
      assert.ok(out.length <= max, `max=${max} got ${out.length}`)
      assert.ok(!LONE_SURROGATE.test(out))
    }
  }
  const failed = renderRoundFailure({ round: 2, stopReason: 'error', diagnostic: 'boom', lastReport: prev }, 100000)
  assert.match(failed, /^Ralph round 2 ended without a completed turn \(stopReason: error\)\. Diagnostic: boom\nLast successful handoff:/)
  assert.ok(failed.includes(JSON.stringify(prev, null, 2)))
  const noDiag = renderRoundFailure({ round: 1, stopReason: 'aborted', lastReport: undefined }, 100000)
  assert.equal(noDiag, 'Ralph round 1 ended without a completed turn (stopReason: aborted).\nNo previous handoff was available.')
  const emptyDiag = renderRoundFailure({ round: 1, stopReason: 'aborted', diagnostic: '', lastReport: undefined }, 100000)
  assert.equal(emptyDiag, noDiag)
  const missing = renderMissingReport({ round: 2, lastReport: undefined }, 100000)
  assert.equal(missing, 'Ralph round 2 finished without a report.\nNo previous handoff was available.')
  const timeout = renderRoundTimeout({ round: 3, lastReport: undefined }, 100000)
  assert.equal(timeout, 'Ralph round 3 exceeded the round timeout.\nNo previous handoff was available.')
  const activation = renderActivationFailure({ round: 4, reason: 'NOPE', lastReport: undefined }, 100000)
  assert.equal(activation, 'Ralph round 4 could not be started: NOPE.\nNo previous handoff was available.')
})

test('handoffSuffix pretty-prints the last report or states there was none', () => {
  const prev = { status: 'continue', summary: 's', evidence: [], nextSteps: ['n'], blocker: '' }
  assert.equal(handoffSuffix(undefined), 'No previous handoff was available.')
  assert.equal(handoffSuffix(prev), 'Last successful handoff:\n' + JSON.stringify(prev, null, 2))
  // empty arrays/0/'' falsy values still count as a report (only undefined means none)
  assert.ok(handoffSuffix({}).startsWith('Last successful handoff:'))
})

test('renderTerminal treats any non-complete/non-blocked status as the budget-limited wording (current behavior)', () => {
  for (const status of ['budget-limited', 'weird', undefined, null]) {
    const out = renderTerminal({ status, roundsStarted: 2, report }, 100000)
    assert.match(out, /^Ralph reached its 2 rounds limit; the worker reported work remaining\./)
  }
})
