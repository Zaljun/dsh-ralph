// Independent adversarial tests for lib/report-runtime.js (do not modify lib/).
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
const validContinue = { status: 'continue', summary: 'more', evidence: ['e'], nextSteps: ['n'], blocker: '' }
let tokenSeq = 0
function execOf(name = 'ralph_report', extra = {}) {
  tokenSeq += 1
  return {
    name, token: Symbol(`t${tokenSeq}`), callId: `call-${tokenSeq}`,
    concludeTurn() { this.concluded = true },
    ...extra,
  }
}

function setup(over = {}) {
  const reg = {
    tool: undefined, guard: undefined, resultListeners: [], disposed: 0, events: [],
    registerCalls: 0, guardCalls: 0, onCalls: 0,
  }
  const workerCtx = {
    tools: {
      register(def) {
        reg.registerCalls += 1
        reg.tool = def
        return () => { reg.disposed += 1; if (reg.tool === def) reg.tool = undefined }
      },
      guard(fn) {
        reg.guardCalls += 1
        reg.guard = fn
        return () => { reg.disposed += 1; if (reg.guard === fn) reg.guard = undefined }
      },
    },
    on(event, fn) {
      reg.onCalls += 1
      reg.events.push(event)
      if (event !== 'tools/result') throw new Error('unexpected event ' + event)
      reg.resultListeners.push(fn)
      return () => {
        reg.disposed += 1
        const at = reg.resultListeners.indexOf(fn)
        if (at !== -1) reg.resultListeners.splice(at, 1)
      }
    },
  }
  const state = { canComplete: true, canCompleteCalls: 0, round: { round: 1 } }
  const maxHandoffValues = []
  const attachment = attachReportRuntime({
    workerCtx, round: state.round, reportToolName: 'ralph_report', maxHandoffChars: 16384,
    defineTool: (options) => options, ToolArgsError, RalphError,
    canComplete: () => { state.canCompleteCalls += 1; return state.canComplete },
    validateReport: (report, max) => { maxHandoffValues.push(max); return validateReport(report, max) },
    ...over,
  })
  return { attachment, reg, state, maxHandoffValues }
}
function emit(reg, exec, result) {
  for (const listener of reg.resultListeners) listener(exec, result)
}
const success = { isError: false, content: [] }
const failure = { isError: true, error: { message: 'post-execute turned this into an error' }, content: [] }

test('the tool definition matches DESIGN §5.2', () => {
  const { reg } = setup()
  assert.equal(reg.registerCalls, 1)
  assert.equal(reg.tool.name, 'ralph_report')
  assert.equal(reg.tool.host, 'independent')
  assert.equal(reg.tool.isConcurrencySafe, undefined)
  assert.equal(reg.tool.guidance, undefined)
  assert.equal(reg.tool.parameters.status.type, 'string')
  assert.deepEqual(reg.tool.parameters.status.enum, ['continue', 'complete', 'blocked'])
  for (const [key, type] of [['status', 'string'], ['summary', 'string'], ['evidence', 'array'], ['nextSteps', 'array'], ['blocker', 'string']]) {
    assert.equal(reg.tool.parameters[key].type, type, key)
    assert.equal(reg.tool.parameters[key].required, true, key)
  }
  assert.deepEqual(reg.tool.parameters.evidence.items, { type: 'string' })
  assert.deepEqual(reg.tool.parameters.nextSteps.items, { type: 'string' })
  assert.deepEqual(reg.tool.output.schema, {
    type: 'object',
    additionalProperties: false,
    properties: {
      accepted: { type: 'boolean', const: true, required: true },
      round: { type: 'integer', required: true },
      status: { type: 'string', required: true },
    },
  })
  assert.deepEqual(reg.tool.output.render(undefined, { round: 3, status: 'complete' }), [
    { type: 'text', text: 'Report recorded for round 3 (complete). This round is over.' },
  ])
  assert.match(reg.tool.description, /Call it exactly once/)
  assert.equal(reg.guardCalls, 1)
  assert.deepEqual(reg.events, ['tools/result'])
  assert.equal(reg.onCalls, 1)
})

test('invalid arguments are rejected before canComplete is consulted, stage nothing and conclude nothing', () => {
  for (const bad of [
    { ...valid, summary: ' pad ' },
    { ...valid, status: 'nope' },
    { ...valid, evidence: [] },
    { ...valid, blocker: 'x' },
    { ...valid, extra: 1 },
    'not an object',
    null,
    undefined,
  ]) {
    const { reg, state, attachment } = setup()
    const exec = execOf()
    assert.throws(() => reg.tool.execute(bad, exec), ToolArgsError)
    assert.equal(exec.concluded, undefined)
    assert.equal(state.canCompleteCalls, 0)
    assert.equal(attachment.captured(), undefined)
    assert.equal(attachment.acceptsInput(), true)
    assert.equal(reg.guard({ name: 'x' }), undefined)
  }
})

test('maxHandoffChars is forwarded verbatim to validateReport', () => {
  const { reg, maxHandoffValues } = setup({ maxHandoffChars: 72 })
  assert.throws(() => reg.tool.execute({ ...valid, summary: 'x'.repeat(200) }, execOf()), ToolArgsError)
  assert.deepEqual(maxHandoffValues, [72])
  // exact boundary with the real validator
  const report = { ...valid }
  const size = JSON.stringify(report).length
  const { reg: reg2 } = setup({ maxHandoffChars: size })
  assert.doesNotThrow(() => reg2.tool.execute(report, execOf()))
})

test('pending input refuses submission with RALPH_REPORT_PENDING_INPUT before staging/concluding', () => {
  const { reg, state, attachment } = setup()
  state.canComplete = false
  const exec = execOf()
  assert.throws(() => reg.tool.execute(valid, exec), err => err instanceof RalphError && err.code === 'RALPH_REPORT_PENDING_INPUT')
  assert.equal(exec.concluded, undefined)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), true)
  assert.equal(reg.guard({ name: 'x' }), undefined)
  // after the inbox drains, a retry is accepted
  state.canComplete = true
  const retry = execOf()
  assert.deepEqual(reg.tool.execute(valid, retry), { accepted: true, round: 1, status: 'complete' })
  assert.equal(retry.concluded, true)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), false) // staged, awaiting the authoritative result
  assert.equal(reg.guard({ name: 'x' }), undefined) // staged alone does not close the round
})

test('two-phase commit: success captures once, and the terminal guard closes the round for every tool', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  assert.deepEqual(reg.tool.execute(valid, exec), { accepted: true, round: 1, status: 'complete' })
  assert.equal(exec.concluded, true)
  assert.equal(attachment.acceptsInput(), false)
  assert.equal(attachment.captured(), undefined)
  assert.equal(reg.guard({ name: 'bash' }), undefined)
  emit(reg, exec, success)
  assert.deepEqual(attachment.captured(), valid)
  assert.equal(attachment.acceptsInput(), false)
  for (const name of ['bash', 'ralph_report', 'read', undefined]) {
    const denial = reg.guard({ name })
    assert.equal(denial.info.code, 'RALPH_ROUND_CLOSED')
    assert.equal(denial.info.name, 'RalphError')
    assert.match(denial.reason, /report has been submitted/)
  }
})

test('an error final result discards the staged report and leaves the round open for a retry', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  reg.tool.execute(valid, exec)
  emit(reg, exec, failure)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), true)
  assert.equal(reg.guard({ name: 'bash' }), undefined)
  // same execution object can be retried after an error result
  reg.tool.execute(valid, exec)
  emit(reg, exec, success)
  assert.deepEqual(attachment.captured(), valid)
})

test('results for other executions or other tools never commit a staged report', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  reg.tool.execute(valid, exec)
  emit(reg, execOf('ralph_report'), success) // same name, different execution
  emit(reg, execOf('bash'), success)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), false)
  emit(reg, exec, success)
  assert.deepEqual(attachment.captured(), valid)
})

test('the first authoritative success is captured; a later successful report cannot replace it', () => {
  const { reg, attachment } = setup()
  const first = execOf()
  const second = execOf()
  reg.tool.execute(valid, first) // both are staged before either result (direct body calls)
  reg.tool.execute(validContinue, second)
  emit(reg, first, success)
  assert.deepEqual(attachment.captured(), valid)
  emit(reg, second, success)
  assert.deepEqual(attachment.captured(), valid, 'first authoritative success wins')
})

test('PTC nested report waits for its enclosing execution: success commits, failure discards, guard closes while pending', () => {
  // success path
  {
    const { reg, attachment } = setup()
    const outerToken = Symbol('outer')
    const inner = execOf('ralph_report', { parent: { token: outerToken, host: undefined } })
    reg.tool.execute(valid, inner)
    emit(reg, inner, success)
    assert.equal(attachment.captured(), undefined)
    assert.equal(attachment.acceptsInput(), false)
    assert.equal(reg.guard({ name: 'bash' }).info.code, 'RALPH_ROUND_CLOSED')
    // unrelated outer token does not commit
    emit(reg, { name: 'run_code', token: Symbol('other') }, success)
    assert.equal(attachment.captured(), undefined)
    assert.equal(reg.guard({ name: 'bash' }).info.code, 'RALPH_ROUND_CLOSED')
    emit(reg, { name: 'run_code', token: outerToken }, success)
    assert.deepEqual(attachment.captured(), valid)
    assert.equal(reg.guard({ name: 'bash' }).info.code, 'RALPH_ROUND_CLOSED')
  }
  // failure path
  {
    const { reg, attachment } = setup()
    const outerToken = Symbol('outer')
    const inner = execOf('ralph_report', { parent: { token: outerToken, host: undefined } })
    reg.tool.execute(valid, inner)
    emit(reg, inner, success)
    assert.equal(reg.guard({ name: 'x' }).info.code, 'RALPH_ROUND_CLOSED')
    emit(reg, { name: 'run_code', token: outerToken }, failure)
    assert.equal(attachment.captured(), undefined)
    assert.equal(attachment.acceptsInput(), true)
    assert.equal(reg.guard({ name: 'x' }), undefined)
  }
})

test('PTC nested report whose own result is an error is discarded and never pends', () => {
  const { reg, attachment } = setup()
  const outerToken = Symbol('outer')
  const inner = execOf('ralph_report', { parent: { token: outerToken, host: undefined } })
  reg.tool.execute(valid, inner)
  emit(reg, inner, failure)
  assert.equal(attachment.captured(), undefined)
  assert.equal(reg.guard({ name: 'x' }), undefined)
  emit(reg, { name: 'run_code', token: outerToken }, success)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), true)
})

test('a successful nested report whose enclosing result is missing stays pending and closes the round', () => {
  const { reg, attachment } = setup()
  const outerToken = Symbol('outer')
  const inner = execOf('ralph_report', { parent: { token: outerToken, host: undefined } })
  reg.tool.execute(valid, inner)
  emit(reg, inner, success)
  assert.equal(attachment.captured(), undefined)
  assert.equal(attachment.acceptsInput(), false)
  assert.equal(reg.guard({ name: 'x' }).info.code, 'RALPH_ROUND_CLOSED')
})

test('second nested success while pending is ignored; the first pending report is the one committed', () => {
  const { reg, attachment } = setup()
  const outerToken = Symbol('outer')
  const inner1 = execOf('ralph_report', { parent: { token: outerToken, host: undefined } })
  const inner2 = execOf('ralph_report', { parent: { token: outerToken, host: undefined } })
  reg.tool.execute(valid, inner1)
  reg.tool.execute(validContinue, inner2)
  emit(reg, inner1, success)
  emit(reg, inner2, success)
  assert.equal(attachment.captured(), undefined)
  emit(reg, { name: 'run_code', token: outerToken }, success)
  assert.deepEqual(attachment.captured(), valid)
})

test('dispose releases each registration exactly once and is idempotent; captured survives', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  reg.tool.execute(valid, exec)
  emit(reg, exec, success)
  assert.equal(reg.disposed, 0)
  attachment.dispose()
  assert.equal(reg.disposed, 3)
  assert.deepEqual(attachment.captured(), valid)
  attachment.dispose()
  assert.equal(reg.disposed, 3)
  attachment.dispose()
  assert.equal(reg.disposed, 3)
})

test('after dispose, later tools/result events do not capture (listener released)', () => {
  const { reg, attachment } = setup()
  const exec = execOf()
  reg.tool.execute(valid, exec)
  attachment.dispose()
  emit(reg, exec, success) // fake ctx still invokes the recorded listener
  assert.equal(attachment.captured(), undefined)
  // dispose() releases registrations but does not clear the staged map; it is unused after teardown.
  assert.equal(attachment.acceptsInput(), false)
})

test('validateReport receives the raw args; the tool stores the same args object', () => {
  let seen
  const { reg, attachment } = setup({ validateReport: (value) => { seen = value; return [] } })
  const exec = execOf()
  reg.tool.execute(valid, exec)
  emit(reg, exec, success)
  assert.equal(seen, valid)
  assert.equal(attachment.captured(), valid)
})
