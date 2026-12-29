import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const installer = process.env.DSH_INSTALL_DIR
const req = createRequire(path.join(installer, 'package.json'))
const toolsPath = req.resolve('@deepseek-ai/dsh-tools')
const tools = await import(pathToFileURL(toolsPath).href)
const def = tools.defineTool({
  name: 'shape_probe',
  description: 'x',
  parameters: {
    objective: { type: 'string', required: true, description: 'obj' },
    maxRounds: { type: 'integer', description: 'cap' },
  },
  output: {
    schema: {
      type: 'object', additionalProperties: false,
      properties: {
        status: { type: 'string', enum: ['complete', 'blocked', 'budget-limited'], required: true },
        roundsStarted: { type: 'integer', required: true },
        report: { type: 'json', required: true },
      },
    },
    render: () => [],
    presentationMeta: () => ({}),
  },
  presentCall: (args) => ({ card: 'generic', title: 'Ralph', rawInput: args.objective }),
  timeoutMs: 123,
  async execute() { return {} },
})
console.log('keys:', Object.keys(def))
console.log('parameters:', JSON.stringify(def.parameters))
console.log('output keys:', Object.keys(def.output))
console.log('output.schema:', JSON.stringify(def.output.schema))
console.log('timeoutMs:', def.timeoutMs)
console.log('presentCall:', JSON.stringify(def.presentCall?.({ objective: 'x' })))
const report = tools.defineTool({
  name: 'report_probe',
  description: 'x',
  parameters: {
    status: { type: 'string', enum: ['continue', 'complete', 'blocked'], required: true },
    summary: { type: 'string', required: true },
    evidence: { type: 'array', items: { type: 'string' }, required: true },
    nextSteps: { type: 'array', items: { type: 'string' }, required: true },
    blocker: { type: 'string', required: true },
  },
  output: {
    schema: {
      type: 'object', additionalProperties: false,
      properties: {
        accepted: { type: 'boolean', const: true, required: true },
        round: { type: 'integer', required: true },
        status: { type: 'string', required: true },
      },
    },
    render: () => [],
  },
  async execute() { return {} },
})
console.log('report parameters:', JSON.stringify(report.parameters))
console.log('report output.schema:', JSON.stringify(report.output.schema))
