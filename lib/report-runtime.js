/**
 * Per-worker report runtime: the `ralph_report` tool, its terminal guard, and the
 * authoritative two-phase capture. Mirrors the old dsh-subagent structured-output
 * runtime (concludeTurn + terminal guard + tools/result commit + pending-input refusal).
 */

/**
 * @param {object} input
 * @param {import('@deepseek-ai/cordis').Context} input.workerCtx  the worker's agent.ctx
 * @param {{ round: number }} input.round
 * @param {string} input.reportToolName
 * @param {number} input.maxHandoffChars
 * @param {Function} input.defineTool
 * @param {Function} input.ToolArgsError
 * @param {Function} input.RalphError
 * @param {() => boolean} input.canComplete   whether accepted input has been processed
 * @param {(value: unknown, max: number) => string[]} input.validateReport
 */
export function attachReportRuntime({ workerCtx, round, reportToolName, maxHandoffChars, defineTool, ToolArgsError, RalphError, canComplete, validateReport }) {
  /** Validated reports staged by the tool body, awaiting THEIR OWN authoritative tools/result. */
  const staged = new Map()
  /** Successful nested report waiting for its enclosing PTC execution to commit. */
  let pending
  let captured

  const disposers = []

  disposers.push(workerCtx.tools.register(defineTool({
    name: reportToolName,
    host: 'independent',
    description: 'Submit your end-of-round report for the Ralph loop. Call it exactly once, when this round\'s work is done and verified; the call ends your turn. The loop reads only this report; a plain text answer does not count. If the call is rejected, fix the listed problems and call it again.',
    parameters: {
      status: { type: 'string', enum: ['continue', 'complete', 'blocked'], required: true, description: 'continue: useful work remains (nextSteps required); complete: the objective is done (evidence required, nextSteps empty); blocked: no meaningful progress is possible without human input or an external-state change (blocker required).' },
      summary: { type: 'string', required: true, description: 'Non-empty, trimmed summary of what you did this round and what you verified.' },
      evidence: { type: 'array', items: { type: 'string' }, required: true, description: 'Concrete checks you ran or observed (commands, file paths, test results). Empty only for continue or blocked.' },
      nextSteps: { type: 'array', items: { type: 'string' }, required: true, description: 'Remaining work, most important first. Empty only for complete or blocked.' },
      blocker: { type: 'string', required: true, description: 'The concrete blocker when status is blocked; otherwise the empty string.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          accepted: { type: 'boolean', const: true, required: true },
          round: { type: 'integer', required: true },
          status: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `Report recorded for round ${value.round} (${value.status}). This round is over.` }],
    },
    execute(args, exec) {
      const violations = validateReport(args, maxHandoffChars)
      // ToolArgsError → isError result: the model retries within the same turn.
      if (violations.length > 0) throw new ToolArgsError(violations)
      if (!canComplete()) {
        throw new RalphError('Process pending messages before submitting your report.', 'RALPH_REPORT_PENDING_INPUT')
      }
      // Two-phase commit, keyed by THIS execution: later transformable waterfalls
      // (post-execute) may still turn the success into an error.
      staged.set(exec, { value: args })
      exec.concludeTurn()
      return { accepted: true, round: round.round, status: args.status }
    },
  })))

  // Terminal within the step. Guards run after the pre-execute waterfall and are
  // monotonic, so no later listener can resurrect dispatch. Calls that precede
  // capture in the same response remain untouched.
  disposers.push(workerCtx.tools.guard(exec => captured === undefined && pending === undefined
    ? undefined
    : { reason: 'The round report has been submitted; this round is over.', info: { name: 'RalphError', code: 'RALPH_ROUND_CLOSED' } }))

  // Commit observes the immutable, authoritative result after the complete pipeline.
  disposers.push(workerCtx.on('tools/result', (exec, result) => {
    if (exec.name === reportToolName) {
      const entry = staged.get(exec)
      if (entry === undefined) return
      staged.delete(exec)
      if (result.isError) return
      if (exec.parent === undefined) {
        if (captured === undefined) captured = { value: entry.value }
      } else if (captured === undefined && pending === undefined) {
        pending = { parent: exec.parent.token, value: entry.value }
      }
      return
    }
    if (pending?.parent !== exec.token) return
    const entry = pending
    pending = undefined
    if (!result.isError && captured === undefined) captured = { value: entry.value }
  }))

  return {
    captured: () => captured?.value,
    acceptsInput: () => staged.size === 0 && pending === undefined && captured === undefined,
    dispose: () => {
      for (const d of disposers.splice(0).reverse()) {
        try { if (typeof d === 'function') d() } catch { /* the agent ctx is disposing */ }
      }
    },
  }
}
