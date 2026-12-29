/**
 * Independent probe: run under the DSH Node runtime so that lib/index.js can
 * resolve the host packages from the installed app.asar.
 *
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & $env:DSH_NODE_EXECUTABLE tests/review/schema-probe.mjs
 *
 * Prints how the exported schemastery Config normalizes omitted fields and
 * explicit empty arrays. Read-only: no profile is touched.
 */
import { pathToFileURL } from 'node:url'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..', '..')
const { Config, normalizeConfig } = await import(pathToFileURL(path.join(root, 'lib', 'index.js')).href)

const cases = [
  ['omitted', {}],
  ['undefined', undefined],
  ['workerDeny=[]', { workerDeny: [] }],
  ['workerDeny=[x]', { workerDeny: ['x'] }],
  ['workerDeny=[run_code,x]', { workerDeny: ['run_code', 'x'] }],
  ['agentOptions={}', { agentOptions: {} }],
  ['agentOptions=undefined', { agentOptions: undefined }],
  ['maxRounds=1.5', { maxRounds: 1.5 }],
  ['maxRounds="5"', { maxRounds: '5' }],
  ['toolName=""', { toolName: '' }],
  ['toolName=" ralph "', { toolName: ' ralph ' }],
  ['unknown key', { bogus: 1 }],
  ['allowAuto=true', { allowAuto: true }],
  ['defaultRounds=99,maxRounds=10', { defaultRounds: 99, maxRounds: 10 }],
  ['callTimeoutMs=0', { callTimeoutMs: 0 }],
  ['workerDeny=[""]', { workerDeny: [''] }],
  ['workerDeny=[1]', { workerDeny: [1] }],
  ['agentOptions extra key', { agentOptions: { model: 'm', bogus: 1 } }],
]

const pickKeys = ['workerDeny', 'agentOptions', 'maxRounds', 'defaultRounds', 'toolName', 'allowAuto', 'callTimeoutMs', 'bogus']
for (const [label, input] of cases) {
  try {
    const out = Config(input)
    const contract = {}
    for (const k of pickKeys) if (Object.prototype.hasOwnProperty.call(out, k)) contract[k] = out[k]
    console.log('SCHEMA', label, '=>', JSON.stringify(contract))
    // What apply() will actually see: schema output -> normalizeConfig.
    const resolved = normalizeConfig(out)
    console.log('  NORMALIZED workerDenyLen=', resolved.workerDeny.length,
      'first=', resolved.workerDeny[0], 'hasSubagent=', resolved.workerDeny.includes('subagent'),
      'agentOptions=', resolved.agentOptions === undefined ? 'undefined' : JSON.stringify(resolved.agentOptions))
  } catch (e) {
    console.log('SCHEMA', label, '=> THREW', e?.name, String(e?.message).split('\n')[0])
  }
}

console.log('SCHEMA omitted own workerDeny?', Object.prototype.hasOwnProperty.call(Config({}), 'workerDeny'))
console.log('SCHEMA omitted own agentOptions?', Object.prototype.hasOwnProperty.call(Config({}), 'agentOptions'))
