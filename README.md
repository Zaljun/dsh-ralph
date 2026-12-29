# @j3s5i3/dsh-ralph

Foreground fresh-agent Ralph loop for DeepSeek Harness `0.4.0-rc.1`.

The model calls the `ralph` tool with one immutable objective. Each round starts a fresh child agent (`spawn`, `delivery: 'caller'`, fresh context) that works in the shared workspace and submits a bounded structured report through the plugin-owned `ralph_report` tool. Only the committed report carries over to the next round. The call returns when a worker reports `complete`, reports `blocked`, or the round limit is reached.

## Usage

- Use it only when the human user explicitly asks for a Ralph loop or fresh-agent iteration. Ordinary long-running work belongs in the current session.
- Every round is a fresh agent: the parent conversation and earlier worker sessions are never seeded; the workspace is the long-term memory.
- Completion and blockers are worker self-reports, not independent verification.
- Workers run under the delegated permission scope (approval pinned to `never`; operations that need approval are rejected).

## Install (development)

This checkout has no build step: `lib/` is hand-written ESM JavaScript. The plugin loads the host packages (`@deepseek-ai/dsh-tools`, `dsh-error`, `dsh-subagent`, `schemastery`) from the running DSH installation (`DSH_INSTALL_DIR` or the Desktop executable path).

- Install the directory as a bundle with the Plugin Manager (`plugin_manager install_bundle`, absolute path) or **Plugins → Add plugin**.
- For an isolated CLI check, see `tests/e2e/run.ps1`.

## Configuration (profile `cordis.patch.yml`)

```yaml
- id: dsh-ralph
  config:
    defaultRounds: 16
    maxRounds: 64
```

| Field | Default | Meaning |
|---|---|---|
| `toolName` / `reportToolName` | `ralph` / `ralph_report` | Model-facing tool names |
| `provider` | `spawn` | Subagent provider; must be a local continuable fresh-context backend |
| `defaultRounds` / `maxRounds` | `16` / `64` | Default and ceiling for one call |
| `maxObjectiveChars` / `maxHandoffChars` / `maxResultChars` | `8192` / `16384` / `16384` | Text bounds |
| `agentPreset` / `agentOptions` | – | Optional worker preset / fixed model route |
| `allowFullAccess` / `allowAuto` | `false` / `false` | Allow workers to inherit full-access sandbox mode / the Auto identity |
| `promptSection` | `true` | Register the `tool:ralph` usage-policy prompt section |
| `roundTimeoutMs` | `0` | Per-round wall-clock limit (0 = none); 45–60 minutes recommended |
| `workerDeny` | see `lib/config.js` | Tool names hidden from workers |
| `maxConcurrentRuns` / `maxRunsPerDirectory` | `2` / `1` | Concurrency limits |
| `callTimeoutMs` | – | Optional `timeoutMs` declared on the `ralph` tool |

## Tests

```sh
# deterministic unit tests, no DSH needed (50 tests)
node --test --test-isolation=none "tests/unit/*.test.mjs"

# Windows: isolated DSH_HOME under .e2e/ + scripted stub LLM, real headless host,
# two-round loop end to end (16 assertions). Requires the running DSH install.
powershell -NoProfile -ExecutionPolicy Bypass -File tests/e2e/run.ps1
```

`npm test` and `npm run test:e2e` wrap the same commands. `--test-isolation=none` is only needed in sandboxed environments where the test runner cannot spawn child processes; it also lets `node --test` expand the quoted glob itself on Windows.

The e2e harness needs `DSH_INSTALL_DIR` and `DSH_NODE_EXECUTABLE` (both set by the DSH tool environment). It creates the isolated profile once, writes `.e2e/ralph.patch.yml` (plugin + stub LLM overlay), and checks the parent/worker tool surfaces and both committed rounds from `.e2e/stub-calls.jsonl`.

This plugin has not been published to npm; the unscoped name `dsh-ralph` on npm belongs to an unrelated third-party PRD-style loop.
