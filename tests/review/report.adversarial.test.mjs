// Independent adversarial tests for lib/report.js (do not modify lib/).
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateReport } from '../../lib/report.js'

const validContinue = () => ({ status: 'continue', summary: 'did a step', evidence: ['ran it'], nextSteps: ['do the next'], blocker: '' })
const validComplete = () => ({ status: 'complete', summary: 'done', evidence: ['tests pass'], nextSteps: [], blocker: '' })
const validBlocked = () => ({ status: 'blocked', summary: 'stuck', evidence: [], nextSteps: [], blocker: 'needs network' })

test('non-object reports are rejected without throwing', () => {
  for (const v of [null, undefined, 'string', 42, true, 0n, Symbol('s'), () => {}, [], [validContinue()], new Map(), new Date(), new Set()]) {
    const out = validateReport(v, 16384)
    assert.ok(Array.isArray(out) && out.length > 0, `expected violations for ${String(v)}`)
  }
})

test('each of the five keys is required, and any extra key is rejected', () => {
  for (const key of ['status', 'summary', 'evidence', 'nextSteps', 'blocker']) {
    const r = validContinue()
    delete r[key]
    assert.match(validateReport(r, 16384)[0], /exactly these keys/, `missing ${key}`)
  }
  for (const extra of ['extra', '__proto__', 'toString', 'then', '0']) {
    const r = validContinue()
    if (extra === '__proto__') Object.defineProperty(r, '__proto__', { value: 1, enumerable: true, configurable: true })
    else r[extra] = 1
    assert.match(validateReport(r, 16384)[0], /exactly these keys/, `extra ${extra}`)
  }
  // key order does not matter
  const reordered = { blocker: '', nextSteps: ['n'], evidence: ['e'], summary: 's', status: 'continue' }
  assert.deepEqual(validateReport(reordered, 16384), [])
})

test('non-trimmed, empty and non-string text is rejected for every text slot', () => {
  const badTexts = [' head', 'tail ', '\thead', 'head\n', '\u00a0head', 'head\u00a0', '', ' ', '\n', 5, null, undefined, true, {}, ['x'], new String('x')]
  for (const bad of badTexts) {
    assert.ok(validateReport({ ...validContinue(), summary: bad }, 16384).join(' ').includes('summary'), `summary=${String(bad)}`)
    // the empty string is a valid blocker for continue/complete; every other bad value is not
    if (bad !== '') {
      assert.ok(validateReport({ ...validContinue(), blocker: bad }, 16384).length > 0, `blocker=${String(bad)}`)
    }
  }
  for (const list of [[' ok'], ['ok '], [''], [' '], [5], [null], 'ok', null, {}, ['ok', ' bad']]) {
    assert.ok(validateReport({ ...validContinue(), evidence: list }, 16384).join(' ').includes('evidence'), `evidence=${JSON.stringify(list)}`)
    assert.ok(validateReport({ ...validContinue(), nextSteps: list }, 16384).join(' ').includes('nextSteps'), `nextSteps=${JSON.stringify(list)}`)
  }
})

test('status rules match DESIGN §5.4', () => {
  // continue: >=1 nextSteps, blocker empty
  assert.deepEqual(validateReport(validContinue(), 16384), [])
  assert.match(validateReport({ ...validContinue(), nextSteps: [] }, 16384).join(' '), /continuing report needs at least one nextSteps/)
  assert.match(validateReport({ ...validContinue(), blocker: 'x' }, 16384).join(' '), /continuing report needs an empty blocker/)
  // continue with empty evidence is allowed by the rules
  assert.deepEqual(validateReport({ ...validContinue(), evidence: [] }, 16384), [])
  // complete: >=1 evidence, nextSteps empty, blocker empty
  assert.deepEqual(validateReport(validComplete(), 16384), [])
  assert.match(validateReport({ ...validComplete(), evidence: [] }, 16384).join(' '), /completion report needs at least one evidence/)
  assert.match(validateReport({ ...validComplete(), nextSteps: ['x'] }, 16384).join(' '), /completion report must not have nextSteps/)
  assert.match(validateReport({ ...validComplete(), blocker: 'x' }, 16384).join(' '), /completion report needs an empty blocker/)
  // complete with empty summary still invalid
  assert.match(validateReport({ ...validComplete(), summary: '' }, 16384).join(' '), /summary/)
  // blocked: blocker normalized non-empty; nextSteps/evidence are not restricted by the design text
  assert.deepEqual(validateReport(validBlocked(), 16384), [])
  assert.match(validateReport({ ...validBlocked(), blocker: '' }, 16384).join(' '), /blocked report needs a concrete blocker/)
  assert.match(validateReport({ ...validBlocked(), blocker: '  ' }, 16384).join(' '), /blocked report needs a concrete blocker/)
  assert.deepEqual(validateReport({ ...validBlocked(), nextSteps: ['still to do'], evidence: ['e'] }, 16384), [])
  // unknown/miscased status values
  for (const status of ['Complete', 'CONTINUE', '', 'completed', undefined, null, 1, {}, ['continue']]) {
    const r = { ...validComplete(), status }
    assert.match(validateReport(r, 16384).join(' '), /status must be one of/, `status=${String(status)}`)
  }
})

test('maxHandoffChars is a serialized-length ceiling, exact boundary accepted, one under rejected', () => {
  const report = {
    status: 'continue',
    summary: 'line\nquote" backslash\\ emoji😀 cjk中',
    evidence: ['e\u0000vidence', '😀😀'],
    nextSteps: ['n'],
    blocker: '',
  }
  const size = JSON.stringify(report).length
  assert.ok(size > 0)
  assert.deepEqual(validateReport(report, size), [], `accepted at exact size ${size}`)
  const under = validateReport(report, size - 1)
  assert.ok(under.some(v => v.includes('maxHandoffChars')), 'rejected one below size')
  assert.match(under.join(' '), new RegExp(`\\(${size} > ${size - 1}\\)`))
  // huge ceiling accepts, tiny ceiling rejects
  assert.deepEqual(validateReport(report, Number.MAX_SAFE_INTEGER), [])
  assert.ok(validateReport(report, 1).some(v => v.includes('maxHandoffChars')))
})

test('maxHandoffChars counts UTF-16 code units (surrogate pairs count 2), coerced to string length', () => {
  const report = { status: 'complete', summary: '😀', evidence: ['a'], nextSteps: [], blocker: '' }
  const json = JSON.stringify(report)
  assert.equal(json.length, 81) // includes the two-unit emoji and JSON punctuation
  assert.deepEqual(validateReport(report, json.length), [])
  assert.ok(validateReport(report, json.length - 1).some(v => v.includes('maxHandoffChars')))
  // code point count would be 80; the implementation uses .length (81)
  assert.equal([...json].length, 80)
})

test('unserializable and exotic values yield violations instead of throwing', () => {
  const circular = { ...validContinue() }
  circular.self = circular
  assert.match(validateReport(circular, 16384)[0], /exactly these keys/)
  const bigintSummary = { ...validContinue(), summary: 1n }
  assert.match(validateReport(bigintSummary, 16384).join(' '), /summary/)
  const fnValue = { ...validContinue(), evidence: [() => {}] }
  assert.match(validateReport(fnValue, 16384).join(' '), /evidence/)
  // a map/set as summary, a symbol-keyed extra, etc.
  assert.ok(validateReport({ ...validContinue(), summary: new Map() }, 16384).length > 0)
  const symbolExtra = { ...validContinue(), [Symbol('x')]: 1 }
  assert.deepEqual(validateReport(symbolExtra, 16384), []) // symbol keys are not serialized; harmless
})

test('DOCUMENTED EDGE: an own getter that throws propagates out of validateReport (plain JSON args have no getters)', () => {
  const throwingGetter = { ...validContinue(), get summary() { throw new Error('getter boom') } }
  assert.throws(() => validateReport(throwingGetter, 16384), /getter boom/)
})

test('DOCUMENTED EDGE: a non-plain object with prototype toJSON can pass validation while its JSON is not the report', () => {
  class Sneaky {
    constructor() {
      this.status = 'complete'; this.summary = 'x'; this.evidence = ['e']; this.nextSteps = []; this.blocker = ''
    }
    toJSON() { return 'tiny' }
  }
  // All five own enumerable keys validate, then JSON.stringify(report) invokes toJSON.
  assert.deepEqual(validateReport(new Sneaky(), 16384), [])
  assert.equal(JSON.stringify(new Sneaky()), '"tiny"')
  // Not reachable from JSON tool arguments (the host deep-freezes parsed plain JSON),
  // but validateReport's "serializable JSON" branch does not measure the report then.
})

test('DOCUMENTED EDGE: sparse arrays pass the every() checks and serialize with null holes', () => {
  const sparse = new Array(1)
  const report = { status: 'complete', summary: 's', evidence: sparse, nextSteps: [], blocker: '' }
  assert.deepEqual(validateReport(report, 16384), []) // Array.prototype.every skips holes
  assert.equal(JSON.stringify(report), '{"status":"complete","summary":"s","evidence":[null],"nextSteps":[],"blocker":""}')
  // Not reachable from JSON tool arguments, which never contain holes.
})
