/** The Ralph round state machine. Pure orchestration over a narrow seam. */

import { randomUUID } from 'node:crypto'
import { buildRoundPrompt } from './prompt.js'
import { boundText, handoffSuffix, renderRoundFailure, renderMissingReport, renderRoundTimeout, renderActivationFailure } from './render.js'

function errorMessage(err) {
  if (err instanceof Error) return err.message
  return typeof err === 'string' ? err : String(err)
}

/**
 * @param {object} opts
 * @param {Map<string, { round: number, attachment?: { captured(): object | undefined } }>} opts.rounds
 * @param {{ startWorker(input: { round: number, childId: string, prompt: string, maxDepth: number, signal: AbortSignal }): Promise<{ result: Promise<{ stopReason: string, output: readonly unknown[], diagnostic?: string }>, dispose(): Promise<void> }> }} opts.seam
 * @param {string} opts.objective
 * @param {number} opts.maxRounds
 * @param {number} opts.maxDepth
 * @param {string} opts.reportToolName
 * @param {number} opts.maxResultChars
 * @param {(round: number) => Promise<void> | void} opts.recheck
 * @param {(round: number) => { signal: AbortSignal, abortReason: () => unknown }} opts.signalForRound
 * @param {new (message: string, code: string, options?: { cause?: unknown }) => Error} opts.RalphError
 */
export async function runRalphLoop(opts) {
  const { rounds, seam, objective, maxRounds, maxDepth, reportToolName, maxResultChars, recheck, signalForRound, RalphError } = opts
  /** @type {object | undefined} */
  let previous

  /**
   * Attach the last successful handoff to an error raised mid-loop. The original
   * error object is kept when its message is writable (so its identity and code
   * survive); otherwise a wrapper with the same code is thrown.
   */
  function withHandoff(error) {
    if (previous === undefined) return error
    const text = boundText(`${errorMessage(error)}\n${handoffSuffix(previous)}`, maxResultChars)
    if (error instanceof Error) {
      try {
        error.message = text
        return error
      } catch { /* message not writable: fall through to a wrapper */ }
      const code = typeof error.code === 'string' ? error.code : 'RALPH_ACTIVATION_FAILED'
      return new RalphError(text, code, { cause: error })
    }
    return new RalphError(text, 'RALPH_ACTIVATION_FAILED', { cause: error })
  }

  /**
   * Timeout aborts are re-rendered through renderRoundTimeout so they respect
   * maxResultChars and carry the last handoff; caller cancels (AbortError) and
   * RALPH_UNLOADED keep their identity.
   */
  function mapAbortError(reason, round) {
    if (reason !== null && typeof reason === 'object' && reason.code === 'RALPH_ROUND_TIMEOUT') {
      return new RalphError(renderRoundTimeout({ round, lastReport: previous }, maxResultChars), 'RALPH_ROUND_TIMEOUT', { cause: reason })
    }
    return reason
  }

  for (let round = 1; round <= maxRounds; round += 1) {
    const { signal, abortReason } = signalForRound(round)
    if (signal.aborted) throw mapAbortError(abortReason(), round)
    try {
      await recheck(round)
    } catch (error) {
      throw withHandoff(error)
    }
    if (signal.aborted) throw mapAbortError(abortReason(), round)

    const childId = randomUUID()
    /** @type {{ round: number, attachment?: { captured(): object | undefined } }} */
    const state = { round, attachment: undefined }
    rounds.set(childId, state)
    try {
      const prompt = buildRoundPrompt({ objective, round, maxRounds, previous, reportToolName })

      /** @type {{ result: Promise<{ stopReason: string, output: readonly unknown[], diagnostic?: string }>, dispose(): Promise<void> }} */
      let run
      try {
        run = await seam.startWorker({ round, childId, prompt, maxDepth, signal })
      } catch (err) {
        if (signal.aborted) throw mapAbortError(abortReason(), round)
        throw new RalphError(renderActivationFailure({ round, reason: errorMessage(err), lastReport: previous }, maxResultChars), 'RALPH_ACTIVATION_FAILED', { cause: err })
      }

      // Caller cancellation / unload / round timeout: dispose the worker without
      // waiting for its quiescence (the tool must return promptly), and race the
      // result so a stuck tool call cannot hold the parent turn.
      let disposeStarted = false
      const startDispose = () => {
        if (disposeStarted) return
        disposeStarted = true
        // Promise.resolve().then(...) wraps a synchronous throw from dispose(),
        // which must never escape an abort listener or replace a captured result.
        void Promise.resolve().then(() => run.dispose()).catch(() => {})
      }
      let rejectAborted
      const aborted = new Promise((_, reject) => { rejectAborted = reject })
      // If the signal is already aborted below and Promise.race is never reached,
      // this rejection must not surface as an unhandled rejection.
      aborted.catch(() => {})
      const onAbort = () => {
        startDispose()
        rejectAborted(mapAbortError(abortReason(), round))
      }
      let result
      /** Snapshot the committed report BEFORE teardown: disposing the worker runs its
       * effect cleanup, which may detach the attachment from the round state. */
      let report
      try {
        if (signal.aborted) throw mapAbortError(abortReason(), round)
        signal.addEventListener('abort', onAbort, { once: true })
        result = await Promise.race([run.result, aborted])
        report = state.attachment?.captured()
      } catch (err) {
        if (signal.aborted) throw mapAbortError(abortReason(), round)
        throw new RalphError(renderActivationFailure({ round, reason: errorMessage(err), lastReport: previous }, maxResultChars), 'RALPH_ACTIVATION_FAILED', { cause: err })
      } finally {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) startDispose() // background teardown; do not block the parent turn
        else if (!disposeStarted) {
          disposeStarted = true
          try {
            await Promise.resolve().then(() => run.dispose())
          } catch { /* a dispose failure never replaces an already captured result */ }
        }
      }

      if (result.stopReason !== 'completed') {
        throw new RalphError(renderRoundFailure({ round, stopReason: result.stopReason, diagnostic: result.diagnostic, lastReport: previous }, maxResultChars), 'RALPH_ROUND_FAILED')
      }

      // Only an authoritatively committed report counts.
      if (report === undefined || report === null) {
        throw new RalphError(renderMissingReport({ round, lastReport: previous }, maxResultChars), 'RALPH_REPORT_MISSING')
      }
      if (report.status === 'complete') return { status: 'complete', roundsStarted: round, report }
      if (report.status === 'blocked') return { status: 'blocked', roundsStarted: round, report }
      previous = report
    } finally {
      rounds.delete(childId)
    }
  }

  return { status: 'budget-limited', roundsStarted: maxRounds, report: previous }
}
