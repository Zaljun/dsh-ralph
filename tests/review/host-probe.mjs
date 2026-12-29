/**
 * Independent host-API probe: run under DSH's Node runtime (app.asar readable).
 *   $env:ELECTRON_RUN_AS_NODE='1'
 *   & $env:DSH_NODE_EXECUTABLE tests/review/host-probe.mjs
 * Read-only. Prints exact source snippets for APIs the plugin relies on.
 */
import fs from 'node:fs'
import path from 'node:path'

const dshPkg = process.env.DSH_INSTALL_DIR
if (!dshPkg) throw new Error('DSH_INSTALL_DIR is not set')
const ap = path.dirname(dshPkg) // .../@deepseek-ai

function grepFile(rel, patterns, context = 3, maxHits = 12) {
  const file = path.join(ap, rel)
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) { console.log(`\n## ${rel}: UNAVAILABLE ${e.message}`); return }
  const lines = text.split(/\r?\n/)
  console.log(`\n## ${rel} (${lines.length} lines)`)
  let hits = 0
  for (let i = 0; i < lines.length && hits < maxHits; i++) {
    if (patterns.some(p => p.test(lines[i]))) {
      const from = Math.max(0, i - context)
      const to = Math.min(lines.length, i + context + 1)
      console.log(`-- line ${i + 1}`)
      for (let j = from; j < to; j++) console.log(String(j + 1).padStart(5), lines[j])
      hits++
    }
  }
}

function listDir(rel) {
  try { console.log(`DIR ${rel}:`, fs.readdirSync(path.join(ap, rel)).slice(0, 40).join(', ')) } catch (e) { console.log(`DIR ${rel}: ${e.message}`) }
}

listDir('dsh-subagent')
listDir('dsh-subagent/src')
listDir('dsh-tools/src')
listDir('dsh-error')
listDir('dsh-system-prompt/src')

grepFile('dsh-subagent/src/index.ts', [/getProvider/, /resolveMaxDepth/, /capacityOf/, /startActivation/], 4, 12)
grepFile('dsh-subagent/src/types.ts', [/interface SubagentCapabilities/, /capabilities/, /SubagentProvider/, /getProvider/, /resolveMaxDepth/, /capacityOf/], 6, 12)
grepFile('dsh-error/README.md', [/HarnessError/, /constructor/, /code/], 4, 8)
grepFile('dsh-error/src/index.ts', [/class HarnessError/, /constructor/], 6, 4)
grepFile('dsh-system-prompt/src/index.ts', [/section\(/, /getSectionOrder/, /retirement/], 5, 12)
grepFile('dsh-tools/src/index.ts', [/guard\(/, /register\(/, /restrict\(/], 4, 8)
grepFile('dsh-permission-presets/src/index.ts', [/danger-full-access/, /'auto'/, /current\(/, /overrideOf|sandbox/], 4, 14)
grepFile('dsh-agent-preset-registry/src/index.ts', [/async resolve/, /broken/, /not-found/], 5, 8)
