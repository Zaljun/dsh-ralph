import test from 'node:test'
import assert from 'node:assert/strict'
import { attachReportRuntime } from '../../lib/report-runtime.js'
import { validateReport } from '../../lib/report.js'

class ToolArgsError extends Error {
  constructor(violations) { super(violations.join('; ')); this.name = 'ToolArgsError'; this.violations = violations }
}
class RalphError extends Error {
  constructor(message, code) { super(message); this.name = 'RalphError'; this.code = code }
}

const valid = { status: 'complete', summary: 'done', evidence: ['ok'], nextSteps: [], blocker: '' }

function setup(over = {}) {
  const reg = { tool: undefined, guard: undefined, resultListeners: [], disposed: 0 }
  const workerCtx = {
    tools: {
      register(def) { reg.tool = def; return () => { reg.disposed += 1 } },
      guard(fn) { reg.guard = fn; return () => { reg.disposed += 1 } },
    },
    on(event, fn) {
      if (event !== 'tools/result') throw new Error('unexpected event ' + event)
      reg.resultListeners.push(fn)
      return () => { reg.disposed += 1 }
    },
  }
  const state = { canComplete: true, round: { round: 1 } }
  const attachment = attachReportRuntime({
    workerCtx, round: state.round, reportToolName: 'ralph_report', maxHandoffChars: 16384,
    defineTool: options => options, ToolArgsError, RalphError,
    canComplete: () => state.canComplete, validateReport, ...over,
  })
  return { attachment, reg, state }
}
function emit(reg, exec, result) { for (const listener of reg.resultListeners) listener(exec, result) }
function execOf(token = 't1', extra = {}) { return { name: 'ralph_report', token, concludeTurn() { this.concluded = true }, ...extra } }

test('attaches the ralph_report tool and an initially idle terminal guard', () => {
  const { reg, attachment } = setup()
  assert.equal(reg.tool.name, 'ralph_report')
  assert.equal(reg.tool.host, 'independent')
  assert.equal(reg.tool.isConcurrencySafe, undefined)
  assert.equal(reg.tool.guidance, undefined)
  assert.equal(reg.resultListeners.length, 1)
  assert.equal(reg.guard({ name: 'bash' }), undefined)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), true)
})

test('invalid arguments are rejected and never staged', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  assert.throws(() => reg.tool.execute({ ...valid, summary: ' pad ' }, exec), ToolArgsError)
  assert.equal(exec.concluded, undefined)
  assert.equal(attachment.captured(), undefined)
  assert.equal(reg.guard({ name: 'bash' }), undefined)
})

test('pending input refuses submission', () => {
  const { reg, state } = setup()
  state.canComplete = false
  assert.throws(() => reg.tool.execute(valid, execOf()), err => err instanceof RalphError && err.code === 'RALPH_REPORT_PENDING_INPUT')
})

test('report is captured only on the authoritative successful tools/result, then the round is closed', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  const value = reg.tool.execute(valid, exec)
  assert.deepEqual(value, { accepted: true, round: 1, status: 'complete' })
  assert.equal(exec.concluded, true)
  assert.equal(attachment.captured(), undefined) // staged, not yet committed
  assert.equal(attachReportRuntimeGuardIdle(reg), true)
  emit(reg, exec, { isError: false, content: [] })
  assert.deepEqual(attachment.captured(), valid)
  const denial = reg.guard({ name: 'bash' })
  assert.equal(denial.info.code, 'RALPH_ROUND_CLOSED')
  assert.equal(attachment.acceptsInput(), false)
})
function attachReportRuntimeGuardIdle(reg) { return reg.guard({ name: 'x' }) === undefined }

test('an error final result discards the staged report and keeps the round open', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  reg.tool.execute(valid, exec)
  emit(reg, exec, { isError: true, error: { message: 'blocked by post-execute policy' } })
  assert.equal(attachment.captured(), undefined)
  assert.equal(reg.guard({ name: 'bash' }), undefined)
  // a later retry may still succeed
  const retry = execOf('t2')
  reg.tool.execute(valid, retry)
  emit(reg, retry, { isError: false, content: [] })
  assert.deepEqual(attachment.captured(), valid)
})

test('PTC nested report commits only after its enclosing execution succeeds', () => {
  const { reg, attachment } = setup()
  const inner = execOf('inner', { parent: { token: 'outer' } })
  reg.tool.execute(valid, inner)
  emit(reg, inner, { isError: false, content: [] })
  assert.equal(attachment.captured(), undefined) // waiting on the enclosing run_code result
  assert.equal(reg.guard({ name: 'x' }).info.code, 'RALPH_ROUND_CLOSED') // pending closes the round too
  emit(reg, { token: 'outer', name: 'run_code' }, { isError: false, content: [] })
  assert.deepEqual(attachment.captured(), valid)
  assert.equal(reg.guard({ name: 'x' }).info.code, 'RALPH_ROUND_CLOSED')
})

test('PTC nested report is discarded when the enclosing execution fails', () => {
  const { reg, attachment } = setup()
  const inner = execOf('inner', { parent: { token: 'outer' } })
  reg.tool.execute(valid, inner)
  emit(reg, inner, { isError: false, content: [] })
  emit(reg, { token: 'outer', name: 'run_code' }, { isError: true, error: { message: 'outer failed' } })
  assert.equal(attachment.captured(), undefined)
  assert.equal(reg.guard({ name: 'x' }), undefined)
})

test('dispose releases every scoped registration', () => {
  const { reg, attachment } = setup()
  attachment.dispose()
  assert.equal(reg.disposed, 3)
})
