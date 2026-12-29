// Independent adversarial tests for lib/loop.js (do not modify lib/).
import test from 'node:test'
import assert from 'node:assert/strict'
import { runRalphLoop } from '../../lib/loop.js'

class RalphError extends Error {
  constructor(message, code, options) { super(message, options); this.name = 'RalphError'; this.code = code }
}
class AbortRalphError extends RalphError {}
const ORIGINAL = { status: 'continue', summary: 'first progress', evidence: ['e1'], nextSteps: ['next'], blocker: '' }
const COMPLETE = { status: 'complete', summary: 'done', evidence: ['ok'], nextSteps: [], blocker: '' }
const BLOCKED = { status: 'blocked', summary: 'stuck', evidence: [], nextSteps: [], blocker: 'needs human' }
const report = (status) => status === 'complete' ? COMPLETE : status === 'blocked' ? BLOCKED : { ...ORIGINAL }

function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }
const neverAbort = () => ({ signal: new AbortController().signal, abortReason: () => new RalphError('aborted', 'RALPH_ABORTED') })

/**
 * Seam harness. Each scripts[i] is (input, controls) => run; input.state is the
 * loop's round entry (so tests can attach a captured report the way agent/created
 * does in the real plugin).
 */
function harness(scripts, { disposeFactory } = {}) {
  const rounds = new Map()
  const starts = []
  const disposeCalls = []
  let index = 0
  const seam = {
    async startWorker(input) {
      const script = scripts[index]
      index += 1
      if (script === undefined) throw new Error('unexpected round')
      const state = rounds.get(input.childId)
      const call = { ...input, state }
      starts.push(call)
      const run = await script(call, { rounds })
      const defaultDispose = async () => { disposeCalls.push(input.childId) }
      const dispose = run.dispose ?? (disposeFactory
        ? () => { disposeCalls.push(input.childId); return disposeFactory(input.childId, disposeCalls.length)() }
        : defaultDispose)
      return {
        result: run.result,
        dispose,
      }
    },
  }
  return { rounds, seam, starts, disposeCalls }
}

function makeRun(state, options = {}) {
  const { reportValue, capture = 'value', diagnostic, rejectResult } = options
  const stopReason = Object.prototype.hasOwnProperty.call(options, 'stopReason') ? options.stopReason : 'completed'
  if (capture === 'value') state.attachment = { captured: () => reportValue }
  else if (capture === 'null') state.attachment = { captured: () => null }
  else if (capture === 'throw') state.attachment = { captured: () => { throw new Error('capture exploded') } }
  const d = deferred()
  if (rejectResult !== undefined) d.reject(rejectResult)
  else d.resolve({ stopReason, diagnostic, output: [] })
  return { result: d.promise }
}

function opts(h, extra = {}) {
  const { rechecks = [], signals = [], recheck, signalForRound, override, ...rest } = extra
  const base = {
    rounds: h.rounds, seam: h.seam, objective: 'Reach the goal', maxRounds: 5, maxDepth: 1,
    reportToolName: 'ralph_report', maxResultChars: 100000,
    recheck: (round) => { rechecks.push(round); return recheck?.(round) },
    signalForRound: (round) => { signals.push(round); return (signalForRound ?? neverAbort)(round) },
    RalphError,
  }
  h.rechecks = rechecks
  h.signals = signals
  return { ...base, ...rest, ...(override ?? {}) }
}

test('continue -> complete: two fresh workers, report handoff, depth/signal propagated, state cleared', async () => {
  const h = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    (input) => makeRun(input.state, { reportValue: COMPLETE }),
  ])
  const res = await runRalphLoop(opts(h))
  assert.deepEqual(res, { status: 'complete', roundsStarted: 2, report: COMPLETE })
  assert.equal(h.starts.length, 2)
  assert.notEqual(h.starts[0].childId, h.starts[1].childId)
  assert.match(h.starts[0].childId, /^[0-9a-f-]{36}$/)
  assert.equal(h.starts[0].round, 1)
  assert.equal(h.starts[1].round, 2)
  assert.equal(h.starts[0].maxDepth, 1)
  assert.equal(h.starts[1].maxDepth, 1)
  assert.equal(h.starts[0].state.round, 1)
  assert.equal(h.starts[1].state.round, 2)
  assert.ok(h.starts[1].prompt.includes(JSON.stringify(ORIGINAL)))
  assert.match(h.starts[1].prompt, /Ralph round: 2 of 5\./)
  assert.match(h.starts[0].prompt, /\(none — this is the first round\)/)
  assert.deepEqual(h.rechecks, [1, 2], 'recheck runs once at the start of every round')
  assert.deepEqual(h.signals, [1, 2], 'signalForRound runs once per round')
  assert.equal(h.rounds.size, 0)
  assert.equal(h.disposeCalls.length, 2)
  assert.ok(h.starts[0].signal instanceof AbortSignal)
})

test('complete/blocked end immediately; budget-limited carries the last continue report', async () => {
  for (const [status, expected] of [['complete', COMPLETE], ['blocked', BLOCKED]]) {
    const h = harness([(input) => makeRun(input.state, { reportValue: report(status) })])
    const res = await runRalphLoop(opts(h, { maxRounds: 4 }))
    assert.deepEqual(res, { status, roundsStarted: 1, report: report(status) })
    assert.equal(h.starts.length, 1)
    assert.equal(h.rounds.size, 0)
    assert.equal(h.disposeCalls.length, 1)
    assert.deepEqual(h.rechecks, [1])
  }
  for (const maxRounds of [1, 2, 3]) {
    const h = harness(Array.from({ length: maxRounds }, () => (input) => makeRun(input.state, { reportValue: ORIGINAL })))
    const res = await runRalphLoop(opts(h, { maxRounds }))
    assert.deepEqual(res, { status: 'budget-limited', roundsStarted: maxRounds, report: ORIGINAL })
    assert.equal(h.starts.length, maxRounds)
    assert.equal(h.disposeCalls.length, maxRounds)
    assert.equal(h.rounds.size, 0)
  }
})

test('every non-completed stopReason fails with the documented text and the last handoff', async () => {
  for (const stopReason of ['error', 'aborted', 'max-tokens', 'refusal', 'weird-extension', undefined]) {
    const h = harness([
      (input) => makeRun(input.state, { reportValue: ORIGINAL }),
      (input) => makeRun(input.state, { stopReason, diagnostic: 'diag here' }),
    ])
    await assert.rejects(runRalphLoop(opts(h)), (err) => {
      assert.ok(err instanceof RalphError)
      assert.equal(err.code, 'RALPH_ROUND_FAILED')
      assert.ok(err.message.startsWith(`Ralph round 2 ended without a completed turn (stopReason: ${String(stopReason)}). Diagnostic: diag here\n`))
      assert.ok(err.message.includes('Last successful handoff:\n' + JSON.stringify(ORIGINAL, null, 2)))
      return true
    })
    assert.equal(h.starts.length, 2)
    assert.equal(h.disposeCalls.length, 2)
    assert.equal(h.rounds.size, 0)
  }
})

test('first-round abnormal stop has no handoff and no diagnostic when absent/empty', async () => {
  for (const diagnostic of [undefined, '']) {
    const h = harness([(input) => makeRun(input.state, { stopReason: 'refusal', diagnostic })])
    await assert.rejects(runRalphLoop(opts(h)), (err) => {
      assert.equal(err.code, 'RALPH_ROUND_FAILED')
      assert.equal(err.message, 'Ralph round 1 ended without a completed turn (stopReason: refusal).\nNo previous handoff was available.')
      return true
    })
  }
})

test('a completed worker with no/null captured report is RALPH_REPORT_MISSING and cleanup still happens', async () => {
  for (const capture of ['none', 'null']) {
    const h = harness([
      (input) => makeRun(input.state, { reportValue: ORIGINAL }),
      (input) => makeRun(input.state, { capture: capture === 'null' ? 'null' : 'undefined' }),
    ])
    await assert.rejects(runRalphLoop(opts(h)), (err) => {
      assert.equal(err.code, 'RALPH_REPORT_MISSING')
      assert.ok(err.message.startsWith('Ralph round 2 finished without a report.\nLast successful handoff:'))
      return true
    })
    assert.equal(h.disposeCalls.length, 2)
    assert.equal(h.rounds.size, 0)
  }
})

test('first-round missing report has the no-handoff suffix', async () => {
  const h = harness([(input) => makeRun(input.state, {})])
  await assert.rejects(runRalphLoop(opts(h)), (err) => {
    assert.equal(err.code, 'RALPH_REPORT_MISSING')
    assert.equal(err.message, 'Ralph round 1 finished without a report.\nNo previous handoff was available.')
    return true
  })
})

test('error text respects maxResultChars even with a huge handoff and diagnostic', async () => {
  const huge = { status: 'continue', summary: '😀'.repeat(2000), evidence: [], nextSteps: ['n'], blocker: '' }
  for (const [script, code] of [
    [(input) => makeRun(input.state, { stopReason: 'error', diagnostic: 'd'.repeat(3000) }), 'RALPH_ROUND_FAILED'],
    [(input) => makeRun(input.state, {}), 'RALPH_REPORT_MISSING'],
    [(input) => makeRun(input.state, { rejectResult: new Error('r'.repeat(3000)) }), 'RALPH_ACTIVATION_FAILED'],
    [() => { throw new Error('s'.repeat(3000)) }, 'RALPH_ACTIVATION_FAILED'],
  ]) {
    const h = harness([
      (input) => makeRun(input.state, { reportValue: huge }),
      script,
    ])
    await assert.rejects(runRalphLoop(opts(h, { override: { maxResultChars: 120 } })), (err) => {
      assert.equal(err.code, code)
      assert.ok(err.message.length <= 120, `${code} message length ${err.message.length}`)
      return true
    })
  }
})

test('startWorker rejection is RALPH_ACTIVATION_FAILED with cause; no dispose, round entry cleared', async () => {
  const boom = new Error('NO_PROVIDER')
  const h = harness([() => { throw boom }])
  await assert.rejects(runRalphLoop(opts(h)), (err) => {
    assert.ok(err instanceof RalphError)
    assert.equal(err.code, 'RALPH_ACTIVATION_FAILED')
    assert.ok(err.message.startsWith('Ralph round 1 could not be started: NO_PROVIDER'))
    assert.equal(err.cause, boom)
    return true
  })
  assert.equal(h.starts.length, 1)
  assert.equal(h.disposeCalls.length, 0)
  assert.equal(h.rounds.size, 0)
  assert.deepEqual(h.rechecks, [1])
})

test('second-round startWorker rejection carries the first handoff', async () => {
  const h = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    () => { throw new Error('CAPACITY') },
  ])
  await assert.rejects(runRalphLoop(opts(h)), (err) => {
    assert.equal(err.code, 'RALPH_ACTIVATION_FAILED')
    assert.match(err.message, /Ralph round 2 could not be started: CAPACITY\./)
    assert.ok(err.message.includes('Last successful handoff:\n' + JSON.stringify(ORIGINAL, null, 2)))
    return true
  })
  assert.equal(h.disposeCalls.length, 1)
  assert.equal(h.rounds.size, 0)
})

test('a result rejection is RALPH_ACTIVATION_FAILED, while a throw after abort maps to the abort reason', async () => {
  const cause = new Error('activation result rejected')
  const h1 = harness([(input) => makeRun(input.state, { rejectResult: cause })])
  await assert.rejects(runRalphLoop(opts(h1)), (err) => {
    assert.equal(err.code, 'RALPH_ACTIVATION_FAILED')
    assert.equal(err.cause, cause)
    assert.match(err.message, /Ralph round 1 could not be started: activation result rejected/)
    return true
  })
  assert.equal(h1.disposeCalls.length, 1)
  assert.equal(h1.rounds.size, 0)

  const ac = new AbortController()
  const h2 = harness([async () => { ac.abort(); throw new Error('aborted during start') }])
  await assert.rejects(runRalphLoop(opts(h2, {
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }),
  })), (err) => err.code === 'RALPH_UNLOADED')
  assert.equal(h2.disposeCalls.length, 0)
  assert.equal(h2.rounds.size, 0)
})

test('a pre-aborted round never starts; abort between rounds does not start the next worker', async () => {
  const ac0 = new AbortController(); ac0.abort()
  const h0 = harness([(input) => makeRun(input.state, { reportValue: COMPLETE })])
  await assert.rejects(runRalphLoop(opts(h0, {
    signalForRound: () => ({ signal: ac0.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }),
  })), (err) => err.code === 'RALPH_UNLOADED')
  assert.equal(h0.starts.length, 0)
  assert.deepEqual(h0.rechecks, [])
  assert.equal(h0.rounds.size, 0)

  const ac1 = new AbortController()
  const h1 = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    (input) => makeRun(input.state, { reportValue: COMPLETE }),
  ])
  await assert.rejects(runRalphLoop(opts(h1, {
    signalForRound: (round) => {
      if (round === 2) ac1.abort()
      return { signal: ac1.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }
    },
  })), (err) => err.code === 'RALPH_UNLOADED')
  assert.equal(h1.starts.length, 1)
  assert.deepEqual(h1.rechecks, [1])
  assert.equal(h1.disposeCalls.length, 1)
  assert.equal(h1.rounds.size, 0)
})

test('recheck rejection on round 1 propagates unchanged without starting; round 2 rejection also stops', async () => {
  const plan = new RalphError('plan mode', 'RALPH_PLAN_MODE')
  const h = harness([(input) => makeRun(input.state, { reportValue: COMPLETE })])
  await assert.rejects(runRalphLoop(opts(h, { recheck: () => { throw plan } })), err => err === plan)
  assert.equal(h.starts.length, 0)
  assert.equal(h.rounds.size, 0)

  const full = new RalphError('full access', 'RALPH_FULL_ACCESS_BLOCKED')
  const h2 = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    (input) => makeRun(input.state, { reportValue: COMPLETE }),
  ])
  await assert.rejects(runRalphLoop(opts(h2, { recheck: (round) => { if (round === 2) throw full } })), err => err === full)
  assert.equal(h2.starts.length, 1)
  assert.equal(h2.disposeCalls.length, 1)
  assert.equal(h2.rounds.size, 0)
})

test('an async recheck that resolves after abort yields the abort reason and never starts the worker', async () => {
  const ac = new AbortController()
  const h = harness([(input) => makeRun(input.state, { reportValue: COMPLETE })])
  const pending = deferred()
  const run = runRalphLoop(opts(h, {
    recheck: () => pending.promise.then(() => { ac.abort() }),
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }),
  }))
  pending.resolve()
  await assert.rejects(run, err => err.code === 'RALPH_UNLOADED')
  assert.equal(h.starts.length, 0)
  assert.equal(h.rounds.size, 0)
})

test('caller cancellation returns promptly without awaiting a stuck dispose, disposes exactly once, and clears state', async () => {
  const ac = new AbortController()
  const d = deferred()
  let disposeCount = 0
  let releaseDispose
  const h = harness([(input) => {
    input.state.attachment = { captured: () => COMPLETE }
    return {
      result: d.promise,
      dispose: () => { disposeCount += 1; return new Promise((resolve) => { releaseDispose = resolve }) },
    }
  }])
  const run = runRalphLoop(opts(h, {
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new DOMException('Ralph loop aborted', 'AbortError') }),
  }))
  while (h.starts.length === 0) await new Promise(r => setTimeout(r, 1))
  const started = Date.now()
  ac.abort()
  await assert.rejects(run, err => err instanceof DOMException && err.name === 'AbortError')
  assert.ok(Date.now() - started < 500, 'returns without waiting for dispose')
  assert.equal(disposeCount, 1)
  assert.equal(h.rounds.size, 0)
  // Aborting again / resolving the result later neither throws nor disposes a second time.
  ac.abort()
  d.resolve({ stopReason: 'completed', output: [] })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(disposeCount, 1)
  releaseDispose?.()
})

test('dispose rejection (async) never replaces the loop result or the abort reason', async () => {
  const h = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    (input) => makeRun(input.state, { reportValue: COMPLETE }),
  ], { disposeFactory: () => async () => { throw new Error('teardown failed') } })
  const res = await runRalphLoop(opts(h))
  assert.equal(res.status, 'complete')
  assert.equal(h.disposeCalls.length, 2)
  assert.equal(h.rounds.size, 0)

  const ac = new AbortController()
  const d = deferred()
  const h2 = harness([(input) => {
    input.state.attachment = { captured: () => COMPLETE }
    return { result: d.promise, dispose: async () => { throw new Error('teardown failed') } }
  }])
  const run = runRalphLoop(opts(h2, {
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }),
  }))
  while (h2.starts.length === 0) await new Promise(r => setTimeout(r, 1))
  ac.abort()
  await assert.rejects(run, err => err.code === 'RALPH_UNLOADED')
  await new Promise(r => setTimeout(r, 10))
  assert.equal(h2.rounds.size, 0)
})

test('a report captured during the race is snapshotted before dispose clears the round attachment', async () => {
  let h
  h = harness([(input) => {
    input.state.attachment = { captured: () => COMPLETE }
    return {
      result: Promise.resolve({ stopReason: 'completed', output: [] }),
      dispose: async () => { input.state.attachment = undefined },
    }
  }])
  const res = await runRalphLoop(opts(h))
  assert.equal(res.status, 'complete')
  assert.deepEqual(res.report, COMPLETE)
})

test('capture throwing after a completed turn is treated as RALPH_ACTIVATION_FAILED and still disposes', async () => {
  const h = harness([(input) => makeRun(input.state, { capture: 'throw' })])
  await assert.rejects(runRalphLoop(opts(h)), (err) => {
    assert.equal(err.code, 'RALPH_ACTIVATION_FAILED')
    assert.match(err.message, /capture exploded/)
    return true
  })
  assert.equal(h.disposeCalls.length, 1)
  assert.equal(h.rounds.size, 0)
})

test('blocked reports may carry nextSteps/evidence and still terminate (DESIGN §5.4 does not forbid them)', async () => {
  const blocked = { status: 'blocked', summary: 's', evidence: ['e'], nextSteps: ['later'], blocker: 'b' }
  const h = harness([(input) => makeRun(input.state, { reportValue: blocked })])
  const res = await runRalphLoop(opts(h))
  assert.equal(res.status, 'blocked')
  assert.deepEqual(res.report, blocked)
})

test('round entries exist before the worker starts and are removed even when startWorker throws synchronously', async () => {
  let seen
  const h = harness([(input) => { seen = input.state.round; throw new Error('nope') }])
  await assert.rejects(runRalphLoop(opts(h)), err => err.code === 'RALPH_ACTIVATION_FAILED')
  assert.equal(seen, 1)
  assert.equal(h.rounds.size, 0)
})

test('second-round recheck handoff is bounded and preserves the original error identity and code', async () => {
  const plan = new RalphError('plan mode ' + 'x'.repeat(50), 'RALPH_PLAN_MODE')
  const h = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    (input) => makeRun(input.state, { reportValue: COMPLETE }),
  ])
  await assert.rejects(runRalphLoop(opts(h, { override: { maxResultChars: 200 }, recheck: (round) => { if (round === 2) throw plan } })), (err) => {
    assert.equal(err, plan, 'writable message keeps the original object')
    assert.equal(err.code, 'RALPH_PLAN_MODE')
    assert.ok(err.message.length <= 200, `message length ${err.message.length}`)
    assert.match(err.message, /^plan mode/)
    assert.match(err.message, /Last successful handoff:/)
    return true
  })
  assert.equal(h.starts.length, 1)
})

test('a second-round recheck error with a non-writable message is wrapped with the same code and handoff', async () => {
  const frozen = new RalphError('original plan failure', 'RALPH_PLAN_MODE')
  Object.defineProperty(frozen, 'message', { value: 'original plan failure', writable: false, configurable: true })
  const h = harness([
    (input) => makeRun(input.state, { reportValue: ORIGINAL }),
    (input) => makeRun(input.state, { reportValue: COMPLETE }),
  ])
  await assert.rejects(runRalphLoop(opts(h, { recheck: (round) => { if (round === 2) throw frozen } })), (err) => {
    assert.notEqual(err, frozen)
    assert.ok(err instanceof RalphError)
    assert.equal(err.code, 'RALPH_PLAN_MODE')
    assert.match(err.message, /^original plan failure\nLast successful handoff:/)
    assert.equal(err.cause, frozen)
    return true
  })
  assert.equal(h.starts.length, 1)
})
