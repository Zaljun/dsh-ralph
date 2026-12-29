# Ralph loop

Run a foreground Ralph loop toward one immutable objective. Each round is a fresh worker agent with no parent conversation and no earlier worker history; only a bounded structured report crosses rounds, and the shared workspace is the long-term memory.

## When to use it

Only when the human user explicitly asks for a Ralph loop or fresh-agent iteration. For ordinary long-running work in the current session, keep working in the session.

## What you get

- `complete` — a worker reported the objective is done, with evidence.
- `blocked` — a worker reported a concrete blocker that needs a human or an external change.
- `budget-limited` — the round limit was reached while work remained.

These are worker reports, not independent verification. Workers run under the permission scope fixed when their round starts (approval is pinned to `never`): operations that need approval are rejected, so a worker that needs broader access reports `blocked`.

## Limits

- One fresh worker per round; workers cannot start subagents, other loops, team tasks, or scheduled work.
- No background runs, resume, token/price budgets, or progress panel in this version.
- `roundTimeoutMs` (default 0, off) bounds one round's wall-clock time.
