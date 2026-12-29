/**
 * E2E stub LLM adapter (test fixture, not shipped).
 * Registers provider `stub` and replays a scripted list of model responses:
 *   [{ "text": "..." } | { "toolCalls": [{ "name": "...", "arguments": {...} }] }, ...]
 * Environment: RALPH_STUB_SCRIPT (script JSON path), RALPH_STUB_LOG (JSONL log path).
 */
import fs from 'node:fs'

export const name = 'e2e-stub-llm'
export const inject = ['llm']

export function apply(ctx) {
  const scriptPath = process.env.RALPH_STUB_SCRIPT
  if (!scriptPath) throw new Error('e2e-stub-llm: RALPH_STUB_SCRIPT is required')
  const logPath = process.env.RALPH_STUB_LOG
  const script = JSON.parse(fs.readFileSync(scriptPath, 'utf8'))
  let call = 0
  let scriptStep = 0

  const adapter = {
    providerInfo(provider) { return { id: provider, name: 'Stub' } },
    providerRetryPolicy() { return undefined },
    imageRequestPricing() { return undefined },
    imageRequestTarget(_provider, _model, image) { return { width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes } },
    async listModels() { return [{ id: 'stub-model', name: 'stub-model' }] },
    async resolveModel(provider, model) { return { provider, id: model, name: model, contextWindow: 200000, maxTokens: 8000 } },
    async prepareCall(provider, model) {
      const resolved = await this.resolveModel(provider, model)
      return { model: resolved, stream: options => this.stream(options) }
    },
    async *stream(options) {
      const n = ++call
      const toolNames = Array.isArray(options.tools) ? options.tools.map(t => t.name) : []
      // Auxiliary calls (session title generation and similar) are issued with no tools.
      // They must not consume the scripted agent turns.
      const aux = toolNames.length === 0
      if (!aux) scriptStep += 1
      if (logPath) {
        const messages = Array.isArray(options.messages) ? options.messages : []
        const roles = messages.map(m => m.role)
        const lastText = (() => {
          const last = messages[messages.length - 1]
          const content = last?.content
          if (typeof content === 'string') return content.slice(0, 160)
          if (Array.isArray(content)) return content.filter(b => b.type === 'text').map(b => b.text).join(' ').slice(0, 160)
          return ''
        })()
        const hasRalphPrompt = messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'text' && b.text.includes('foreground Ralph loop')))
        fs.appendFileSync(logPath, JSON.stringify({ n, aux, scriptStep, provider: options.provider, model: options.model, toolNames, messageCount: messages.length, roles, lastText, hasRalphPrompt }) + '\n')
      }
      if (aux) {
        const text = 'E2E session'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const step = script[scriptStep - 1]
      if (step === undefined) {
        const text = 'stub script exhausted'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      if (Array.isArray(step.toolCalls) && step.toolCalls.length > 0) {
        let index = 0
        for (const tc of step.toolCalls) {
          const id = `stub-${scriptStep}-${index}`
          const block = { type: 'tool-call', id, name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) }
          yield { type: 'block-start', index, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index, id, name: tc.name, argumentsDelta: block.arguments }
          yield { type: 'block-end', index, block }
          index += 1
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      } else {
        const text = step.text ?? ''
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
    },
  }

  ctx.effect(() => ctx.llm.registerAdapter(['stub'], adapter), 'e2e-stub-llm: adapter')
}
