import { runRalphLoop } from '../../lib/loop.js'

class RalphError extends Error {
  constructor(message, code, options) { super(message, options); this.name = 'RalphError'; this.code = code }
}

const unhandled = []
process.on('unhandledRejection', (reason) => { unhandled.push(reason) })

const ac = new AbortController()
const rounds = new Map()
let disposeCalls = 0

const seam = {
  async startWorker() {
    // Simulate the second-check path: startActivation resolves after the caller
    // signal was aborted (or the abort lands between startWorker's resolve and
    // the loop's continuation).
    await Promise.resolve()
    ac.abort()
    return {
      result: new Promise(() => {}),
      dispose: async () => { disposeCalls += 1 },
    }
  },
}

let error
try {
  await runRalphLoop({
    rounds, seam, objective: 'x', maxRounds: 2, maxDepth: 1, reportToolName: 'ralph_report', maxResultChars: 10000,
    recheck: () => {}, signalForRound: () => ({ signal: ac.signal, abortReason: () => new RalphError('Ralph loop aborted', 'RALPH_ABORTED') }),
    RalphError,
  })
} catch (e) { error = e }

await new Promise(r => setTimeout(r, 20))
console.log('thrown:', error?.code ?? error?.name)
console.log('unhandled rejections:', unhandled.length, unhandled.map(e => e?.code ?? e?.name ?? String(e)))
console.log('disposeCalls:', disposeCalls)
console.log('rounds.size:', rounds.size)
