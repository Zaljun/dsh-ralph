/** Parent-facing text rendering, bounded by maxResultChars. */

export const TRUNCATION_NOTICE = '\n… [truncated]'

/**
 * Bound a text to maxChars UTF-16 code units without splitting a surrogate pair.
 * @param {string} text
 * @param {number} maxChars
 */
export function boundText(text, maxChars) {
  if (text.length <= maxChars) return text
  if (maxChars <= TRUNCATION_NOTICE.length) return TRUNCATION_NOTICE.slice(0, maxChars)
  let cut = maxChars - TRUNCATION_NOTICE.length
  // If the cut lands between a high and a low surrogate, back off one unit.
  const code = text.charCodeAt(cut - 1)
  if (code >= 0xd800 && code <= 0xdbff) {
    const next = text.charCodeAt(cut)
    if (next >= 0xdc00 && next <= 0xdfff) cut -= 1
  }
  return text.slice(0, cut) + TRUNCATION_NOTICE
}

function pretty(report) {
  try {
    return JSON.stringify(report, null, 2)
  } catch {
    return String(report)
  }
}

function rounds(n) {
  return `${n} round${n === 1 ? '' : 's'}`
}

/** Suffix describing the last successful handoff, or its absence. */
export function handoffSuffix(lastReport) {
  return lastReport === undefined
    ? 'No previous handoff was available.'
    : `Last successful handoff:\n${pretty(lastReport)}`
}

/**
 * Terminal success text.
 * @param {{ status: string, roundsStarted: number, report: object }} result
 * @param {number} maxChars
 */
export function renderTerminal(result, maxChars) {
  const label = rounds(result.roundsStarted)
  let text
  switch (result.status) {
    case 'complete':
      text = `Ralph worker reported completion after ${label}.\nFinal report:\n${pretty(result.report)}`
      break
    case 'blocked':
      text = `Ralph worker reported a blocker after ${label}.\nFinal report:\n${pretty(result.report)}`
      break
    default:
      text = `Ralph reached its ${label} limit; the worker reported work remaining.\nFinal report:\n${pretty(result.report)}`
  }
  return boundText(text, maxChars)
}

/** A worker that ended without a completed turn. */
export function renderRoundFailure({ round, stopReason, diagnostic, lastReport }, maxChars) {
  const diag = diagnostic === undefined || diagnostic === '' ? '' : ` Diagnostic: ${diagnostic}`
  const text = `Ralph round ${round} ended without a completed turn (stopReason: ${stopReason}).${diag}\n${handoffSuffix(lastReport)}`
  return boundText(text, maxChars)
}

/** A completed worker that never submitted a report. */
export function renderMissingReport({ round, lastReport }, maxChars) {
  return boundText(`Ralph round ${round} finished without a report.\n${handoffSuffix(lastReport)}`, maxChars)
}

/** A round that exceeded its wall-clock budget. */
export function renderRoundTimeout({ round, lastReport }, maxChars) {
  return boundText(`Ralph round ${round} exceeded the round timeout.\n${handoffSuffix(lastReport)}`, maxChars)
}

/** The round could not be started or ended abnormally. */
export function renderActivationFailure({ round, reason, lastReport }, maxChars) {
  return boundText(`Ralph round ${round} could not be started: ${reason}.\n${handoffSuffix(lastReport)}`, maxChars)
}
