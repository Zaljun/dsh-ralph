/** Ralph round report validation. Rules follow the old @deepseek-ai/dsh-tool-ralph contract. */

export const REPORT_KEYS = Object.freeze(['blocker', 'evidence', 'nextSteps', 'status', 'summary'])
export const REPORT_STATUSES = Object.freeze(['continue', 'complete', 'blocked'])

/** A non-empty string with no leading or trailing whitespace. */
export function isNormalizedText(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
}

/** An array whose every entry is a normalized text. */
export function isNormalizedList(value) {
  return Array.isArray(value) && value.every(isNormalizedText)
}

/**
 * Validate one candidate round report.
 * @param {unknown} report
 * @param {number} maxHandoffChars
 * @returns {string[]} human-readable violations; empty means valid
 */
export function validateReport(report, maxHandoffChars) {
  if (report === null || typeof report !== 'object' || Array.isArray(report)) {
    return ['Report must be a JSON object.']
  }
  const keys = Object.keys(report).sort().join(',')
  if (keys !== REPORT_KEYS.join(',')) {
    return ['Report must contain exactly these keys: status, summary, evidence, nextSteps, blocker.']
  }
  const violations = []
  if (!isNormalizedText(report.summary)) {
    violations.push('summary must be a non-empty string without leading or trailing whitespace.')
  }
  if (!isNormalizedList(report.evidence)) {
    violations.push('evidence must be an array of non-empty strings without leading or trailing whitespace.')
  }
  if (!isNormalizedList(report.nextSteps)) {
    violations.push('nextSteps must be an array of non-empty strings without leading or trailing whitespace.')
  }
  if (typeof report.blocker !== 'string' || report.blocker !== report.blocker.trim()) {
    violations.push('blocker must be a string without leading or trailing whitespace.')
  }
  switch (report.status) {
    case 'continue':
      if (!Array.isArray(report.nextSteps) || report.nextSteps.length === 0) {
        violations.push('A continuing report needs at least one nextSteps entry.')
      }
      if (report.blocker !== '') violations.push('A continuing report needs an empty blocker.')
      break
    case 'complete':
      if (!Array.isArray(report.evidence) || report.evidence.length === 0) {
        violations.push('A completion report needs at least one evidence entry.')
      }
      if (Array.isArray(report.nextSteps) && report.nextSteps.length !== 0) {
        violations.push('A completion report must not have nextSteps.')
      }
      if (report.blocker !== '') violations.push('A completion report needs an empty blocker.')
      break
    case 'blocked':
      if (!isNormalizedText(report.blocker)) {
        violations.push('A blocked report needs a concrete blocker.')
      }
      break
    default:
      violations.push(`status must be one of: ${REPORT_STATUSES.join(', ')}.`)
  }
  if (violations.length === 0) {
    let chars
    try {
      chars = JSON.stringify(report).length
    } catch {
      return ['Report must be serializable JSON.']
    }
    if (chars > maxHandoffChars) {
      violations.push(`Report exceeds maxHandoffChars (${chars} > ${maxHandoffChars}).`)
    }
  }
  return violations
}
