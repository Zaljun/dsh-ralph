import test from 'node:test'
import assert from 'node:assert/strict'
import { runRalphLoop } from '../../lib/loop.js'

class RalphError extends Error {
  constructor(message, code, options) { super(message, options); this.name = 'RalphError'; this.code = code }
}
const report = (status) => status === 'complete'
  ? { status, summary: 'done', evidence: ['ok'], nextSteps: [], blocker: '' }
  : status === 'blocked'
    ? { status, summary: 'stuck', evidence: [], nextSteps: [], blocker: 'needs human' }
    : { status: 'continue', summary: 'progress', evidence: ['e'], nextSteps: ['next'], blocker: '' }

function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }
const neverAbort = () => ({ signal: new AbortController().signal, abortReason: () => new Error('aborted') })

/** Scripted seam: each startWorker consumes one script entry. */
function scripted(scripts, { disposeImpl } = {}) {
  const rounds = new Map()
  const prompts = []
  const disposeCalls = []
  let started = 0
  const seam = {
    async startWorker({ childId, prompt }) {
      const index = started++
      const script = scripts[index]
      if (script === undefined) throw new Error('unexpected round')
      if (script.mode === 'throw') throw new Error(script.message ?? 'start exploded')
      prompts.push(prompt)
      const state = rounds.get(childId)
      const d = deferred()
      if (script.mode === 'hang') {
        script.onStart?.()
      } else if (script.mode === 'fail') {
        d.resolve({ stopReason: script.stopReason ?? 'error', diagnostic: script.diagnostic, output: [] })
      } else {
        state.attachment = { captured: () => script.report }
        d.resolve({ stopReason: 'completed', output: [] })
      }
      return {
        result: d.promise,
        dispose: async () => {
          disposeCalls.push(childId)
          if (disposeImpl) await disposeImpl(childId)
        },
      }
    },
  }
  return { rounds, seam, prompts, disposeCalls, get started() { return started } }
}

function opts(rounds, seam, extra = {}) {
  return {
    rounds, seam, objective: 'Make the tests pass', maxRounds: 5, maxDepth: 1, reportToolName: 'ralph_report', maxResultChars: 100000,
    recheck: () => {}, signalForRound: neverAbort, RalphError, ...extra,
  }
}

test('completes after one round and clears the round entry', async () => {
  const h = scripted([{ mode: 'complete', report: report('complete') }])
  const res = await runRalphLoop(opts(h.rounds, h.seam))
  assert.equal(res.status, 'complete')
  assert.equal(res.roundsStarted, 1)
  assert.deepEqual(res.report, report('complete'))
  assert.equal(h.started, 1)
  assert.equal(h.rounds.size, 0)
  assert.equal(h.disposeCalls.length, 1)
})

test('second round sees the first report and a fresh prompt', async () => {
  const first = report('continue')
  const h = scripted([{ mode: 'complete', report: first }, { mode: 'complete', report: report('complete') }])
  const res = await runRalphLoop(opts(h.rounds, h.seam))
  assert.equal(res.status, 'complete')
  assert.equal(res.roundsStarted, 2)
  assert.ok(h.prompts[1].includes(JSON.stringify(first)))
  assert.match(h.prompts[1], /Ralph round: 2 of 5\./)
  assert.match(h.prompts[0], /\(none — this is the first round\)/)
})

test('blocked ends the loop immediately', async () => {
  const h = scripted([{ mode: 'complete', report: report('blocked') }, { mode: 'complete', report: report('complete') }])
  const res = await runRalphLoop(opts(h.rounds, h.seam))
  assert.equal(res.status, 'blocked')
  assert.equal(res.roundsStarted, 1)
  assert.equal(h.started, 1)
})

test('running out of rounds yields budget-limited with the last report', async () => {
  const h = scripted([{ mode: 'complete', report: report('continue') }, { mode: 'complete', report: report('continue') }])
  const res = await runRalphLoop(opts(h.rounds, h.seam, { maxRounds: 2 }))
  assert.equal(res.status, 'budget-limited')
  assert.equal(res.roundsStarted, 2)
  assert.deepEqual(res.report, report('continue'))
})

test('a non-completed worker fails the run with the last handoff', async () => {
  const h = scripted([{ mode: 'complete', report: report('continue') }, { mode: 'fail', stopReason: 'max-tokens', diagnostic: 'cut off' }])
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam)), (err) => {
    assert.equal(err.code, 'RALPH_ROUND_FAILED')
    assert.match(err.message, /Ralph round 2 ended without a completed turn \(stopReason: max-tokens\)\. Diagnostic: cut off/)
    assert.match(err.message, /Last successful handoff:/)
    assert.ok(err.message.includes(JSON.stringify(report('continue'), null, 2)))
    return true
  })
  assert.equal(h.rounds.size, 0)
})

test('first-round failure has no previous handoff', async () => {
  const h = scripted([{ mode: 'fail', stopReason: 'refusal' }])
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam)), (err) => {
    assert.equal(err.code, 'RALPH_ROUND_FAILED')
    assert.match(err.message, /No previous handoff was available\.$/)
    return true
  })
})

test('a completed worker without a committed report fails with REPORT_MISSING', async () => {
  const first = report('continue')
  const h = scripted([{ mode: 'complete', report: first }, { mode: 'complete', report: undefined }])
  // second worker resolves completed but never attaches a captured report
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam)), (err) => {
    assert.equal(err.code, 'RALPH_REPORT_MISSING')
    assert.match(err.message, /^Ralph round 2 finished without a report\./)
    assert.match(err.message, /Last successful handoff:/)
    return true
  })
})

test('startActivation failure is RALPH_ACTIVATION_FAILED and cleans up', async () => {
  const h = scripted([{ mode: 'throw', message: 'NO_PROVIDER' }])
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam)), (err) => {
    assert.equal(err.code, 'RALPH_ACTIVATION_FAILED')
    assert.match(err.message, /Ralph round 1 could not be started: NO_PROVIDER/)
    return true
  })
  assert.equal(h.rounds.size, 0)
})

test('a failed recheck prevents starting the worker', async () => {
  const h = scripted([{ mode: 'complete', report: report('complete') }])
  const blocked = new RalphError('plan mode', 'RALPH_PLAN_MODE')
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam, { recheck: () => { throw blocked } })), err => err === blocked)
  assert.equal(h.started, 0)
})

test('caller cancellation returns at once with the abort reason and disposes the worker', async () => {
  const ac = new AbortController()
  let hanging = false
  const h = scripted([{ mode: 'hang', onStart: () => { hanging = true } }])
  const run = runRalphLoop(opts(h.rounds, h.seam, {
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new DOMException('Ralph loop aborted', 'AbortError') }),
  }))
  while (!hanging) await new Promise(r => setTimeout(r, 1))
  ac.abort()
  await assert.rejects(run, err => err instanceof DOMException && err.name === 'AbortError')
  await new Promise(r => setTimeout(r, 5))
  assert.equal(h.disposeCalls.length, 1)
  assert.equal(h.rounds.size, 0)
})

test('round timeout maps to RALPH_ROUND_TIMEOUT', async () => {
  const ac = new AbortController()
  let hanging = false
  const h = scripted([{ mode: 'hang', onStart: () => { hanging = true } }])
  const run = runRalphLoop(opts(h.rounds, h.seam, {
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph round 1 exceeded the round timeout.', 'RALPH_ROUND_TIMEOUT') }),
  }))
  while (!hanging) await new Promise(r => setTimeout(r, 1))
  ac.abort()
  await assert.rejects(run, err => err.code === 'RALPH_ROUND_TIMEOUT')
})

test('a throw from dispose does not replace a captured result', async () => {
  const h = scripted([{ mode: 'complete', report: report('complete') }], { disposeImpl: () => { throw new Error('teardown failed') } })
  const res = await runRalphLoop(opts(h.rounds, h.seam))
  assert.equal(res.status, 'complete')
})

test('a report captured before teardown survives dispose clearing the round state', async () => {
  // Regression: the worker's effect cleanup detaches its runtime from the round
  // state during dispose; the loop must snapshot the committed report first.
  const holder = {}
  const h = scripted([{ mode: 'complete', report: report('complete') }], {
    disposeImpl: (childId) => {
      const state = holder.rounds.get(childId)
      if (state !== undefined) state.attachment = undefined
    },
  })
  holder.rounds = h.rounds
  const res = await runRalphLoop(opts(h.rounds, h.seam))
  assert.equal(res.status, 'complete')
  assert.deepEqual(res.report, report('complete'))
})

test('a second-round recheck failure carries the last successful handoff', async () => {
  const plan = new RalphError('Ralph cannot run while the session is in plan mode (including a pending switch).', 'RALPH_PLAN_MODE')
  const h = scripted([{ mode: 'complete', report: report('continue') }, { mode: 'complete', report: report('complete') }])
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam, { recheck: (round) => { if (round === 2) throw plan } })), (err) => {
    assert.equal(err, plan)
    assert.equal(err.code, 'RALPH_PLAN_MODE')
    assert.match(err.message, /^Ralph cannot run while the session is in plan mode/)
    assert.match(err.message, /Last successful handoff:\n\{/)
    assert.ok(err.message.includes(JSON.stringify(report('continue'), null, 2)))
    return true
  })
  assert.equal(h.started, 1)
})

test('a first-round recheck failure keeps its original message (no handoff yet)', async () => {
  const blocked = new RalphError('plan mode', 'RALPH_PLAN_MODE')
  const h = scripted([{ mode: 'complete', report: report('complete') }])
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam, { recheck: () => { throw blocked } })), err => err === blocked && err.message === 'plan mode')
})

test('a second-round timeout carries the last handoff and respects maxResultChars', async () => {
  const ac = new AbortController()
  let hanging = false
  const h = scripted([{ mode: 'complete', report: report('continue') }, { mode: 'hang', onStart: () => { hanging = true } }])
  const run = runRalphLoop(opts(h.rounds, h.seam, {
    maxResultChars: 200,
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph round 2 exceeded the round timeout.', 'RALPH_ROUND_TIMEOUT') }),
  }))
  while (!hanging) await new Promise(r => setTimeout(r, 1))
  ac.abort()
  await assert.rejects(run, (err) => {
    assert.equal(err.code, 'RALPH_ROUND_TIMEOUT')
    assert.match(err.message, /^Ralph round 2 exceeded the round timeout\./)
    assert.match(err.message, /Last successful handoff:/)
    assert.ok(err.message.length <= 200, `len ${err.message.length} > 200`)
    return true
  })
})

test('a first-round timeout still names the round and has no previous handoff', async () => {
  const ac = new AbortController()
  let hanging = false
  const h = scripted([{ mode: 'hang', onStart: () => { hanging = true } }])
  const run = runRalphLoop(opts(h.rounds, h.seam, {
    signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph round 1 exceeded the round timeout.', 'RALPH_ROUND_TIMEOUT') }),
  }))
  while (!hanging) await new Promise(r => setTimeout(r, 1))
  ac.abort()
  await assert.rejects(run, (err) => {
    assert.equal(err.code, 'RALPH_ROUND_TIMEOUT')
    assert.match(err.message, /^Ralph round 1 exceeded the round timeout\./)
    assert.match(err.message, /No previous handoff was available\./)
    return true
  })
})

test('a signal aborted while startWorker returns leaves no unhandled rejection', async () => {
  const seen = []
  const onUnhandled = (reason) => { seen.push(reason) }
  process.on('unhandledRejection', onUnhandled)
  try {
    const ac = new AbortController()
    const rounds = new Map()
    let disposed = 0
    const seam = {
      async startWorker() {
        await Promise.resolve()
        ac.abort() // aborted after the host published the activation, before the loop's second check
        return { result: new Promise(() => {}), dispose: async () => { disposed += 1 } }
      },
    }
    let error
    try {
      await runRalphLoop({
        rounds, seam, objective: 'x', maxRounds: 2, maxDepth: 1, reportToolName: 'ralph_report', maxResultChars: 10000,
        recheck: () => {}, signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }),
        RalphError,
      })
    } catch (e) { error = e }
    assert.equal(error?.code, 'RALPH_UNLOADED')
    await new Promise(r => setTimeout(r, 20))
    assert.equal(seen.length, 0, `unhandled rejection(s): ${seen.map(e => e?.code ?? e?.name ?? String(e)).join(', ')}`)
    assert.equal(disposed, 1)
    assert.equal(rounds.size, 0)
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('a synchronous throw from dispose is swallowed and keeps the captured result', async () => {
  const rounds = new Map()
  let childId
  const seam = {
    async startWorker(input) {
      childId = input.childId
      const state = rounds.get(childId)
      state.attachment = { captured: () => report('complete') }
      return {
        result: Promise.resolve({ stopReason: 'completed', output: [] }),
        dispose: () => { throw new Error('sync dispose failure') },
      }
    },
  }
  const res = await runRalphLoop(opts(rounds, seam))
  assert.equal(res.status, 'complete')
  assert.deepEqual(res.report, report('complete'))
  assert.equal(rounds.size, 0)
})

test('an already aborted signal never starts a worker', async () => {
  const ac = new AbortController(); ac.abort()
  const h = scripted([{ mode: 'complete', report: report('complete') }])
  await assert.rejects(runRalphLoop(opts(h.rounds, h.seam, { signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph unloaded', 'RALPH_UNLOADED') }) })), err => err.code === 'RALPH_UNLOADED')
  assert.equal(h.started, 0)
})
