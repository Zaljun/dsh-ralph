import test from 'node:test'
import assert from 'node:assert/strict'
import { boundText, renderTerminal, renderRoundFailure, renderMissingReport, renderRoundTimeout, TRUNCATION_NOTICE } from '../../lib/render.js'

const LONE_SURROGATE = /(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF]))|(?:(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/
const report = { status: 'complete', summary: 'all done', evidence: ['tests green'], nextSteps: [], blocker: '' }

test('terminal texts keep the old wording and include the pretty report', () => {
  const complete = renderTerminal({ status: 'complete', roundsStarted: 1, report }, 100000)
  assert.match(complete, /^Ralph worker reported completion after 1 round\.\nFinal report:\n\{/)
  const blocked = renderTerminal({ status: 'blocked', roundsStarted: 2, report }, 100000)
  assert.match(blocked, /^Ralph worker reported a blocker after 2 rounds\./)
  const budget = renderTerminal({ status: 'budget-limited', roundsStarted: 3, report }, 100000)
  assert.match(budget, /^Ralph reached its 3 rounds limit; the worker reported work remaining\./)
  assert.ok(complete.includes(JSON.stringify(report, null, 2)))
})

test('bounds text and never splits a surrogate pair', () => {
  const text = 'a'.repeat(10) + '😀' + 'b'.repeat(30)
  for (let max = 1; max <= 60; max += 1) {
    const out = boundText(text, max)
    assert.ok(out.length <= max, `len ${out.length} > ${max}`)
    assert.ok(!LONE_SURROGATE.test(out), `lone surrogate at max=${max}`)
  }
  assert.equal(boundText('short', 50), 'short')
  assert.equal(boundText('a'.repeat(100), TRUNCATION_NOTICE.length - 1), TRUNCATION_NOTICE.slice(0, TRUNCATION_NOTICE.length - 1))
})

test('terminal text respects maxResultChars including its envelope', () => {
  const out = renderTerminal({ status: 'complete', roundsStarted: 1, report }, 80)
  assert.ok(out.length <= 80)
  assert.ok(out.endsWith(TRUNCATION_NOTICE))
})

test('failure texts include diagnostics and the last handoff', () => {
  const prev = { status: 'continue', summary: 's', evidence: [], nextSteps: ['n'], blocker: '' }
  const failed = renderRoundFailure({ round: 2, stopReason: 'error', diagnostic: 'boom', lastReport: prev }, 100000)
  assert.match(failed, /^Ralph round 2 ended without a completed turn \(stopReason: error\)\. Diagnostic: boom\nLast successful handoff:/)
  const first = renderRoundFailure({ round: 1, stopReason: 'aborted' }, 100000)
  assert.match(first, /^Ralph round 1 ended without a completed turn \(stopReason: aborted\)\.\nNo previous handoff was available\.$/)
  assert.match(renderMissingReport({ round: 2, lastReport: prev }, 100000), /^Ralph round 2 finished without a report\./)
  assert.match(renderRoundTimeout({ round: 3, lastReport: prev }, 100000), /^Ralph round 3 exceeded the round timeout\./)
})
