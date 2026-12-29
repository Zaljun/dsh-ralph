/** The global monotonic guard: only a top-level session (delegation depth 0) may start a Ralph loop. */

/**
 * @param {object} input
 * @param {string} input.toolName
 * @param {(agent: unknown) => number} input.delegationDepthOf
 * @returns {(execution: { name?: string, agent?: unknown }) => unknown}
 */
export function createRalphGuard({ toolName, delegationDepthOf }) {
  const deny = {
    reason: 'The Ralph loop can only be started by a top-level session (delegation depth 0), and only when the human user asks for it.',
    info: { name: 'RalphError', code: 'RALPH_ROOT_ONLY' },
  }
  return function ralphGuard(execution) {
    if (execution === null || typeof execution !== 'object' || execution.name !== toolName) return undefined
    if (execution.agent === undefined || execution.agent === null) return deny
    try {
      return delegationDepthOf(execution.agent) === 0 ? undefined : deny
    } catch {
      return deny
    }
  }
}
