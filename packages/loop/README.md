# loop

A queue-driven conveyor that keeps an OpenCode parent session fed with work.
The worker never asks "what next?" — it pulls the top of a queue, works it,
reports done, and the next goal is already queued for its next turn.

This is the replacement for the old evaluator-driven `/loop` state machine.
There is no judge that proposes the next condition: the planner only stocks the
queue, the worker marks each goal done with a summary, and the loop closes at a
hard `maxLoops` cap (default 5). That bounded, file-backed design is the reason
it cannot snowball on a verdict loop.

## The whole design

```
     PLANNER (general)              QUEUE (one file)            PARENT (worker)
     child session              .goal-loop/loop/queue.jsonl          main session
          │                            │                            │
          │  append goals ────────────►│                            │
          │                            │  pop top, mark active ─────►│
          │                            │                            │ work + ship
          │                            │◄─── done <id> "<summary>" ───┤
          └────────────────────────────┤                            │
            (keeps queue >= min)       │  self-queues next turn ────►│
                                       │  via delivery:queue         │
                                       └────────────────────────────┘
```

Three roles, one file, no daemon:

| Piece | OpenCode built-in | Job |
|---|---|---|
| worker | parent session | work the top goal only |
| planner | `general` subagent (child session) | keep the queue stocked, never duplicate a done goal |
| conveyor | `session.prompt` with `delivery:"queue"` | wake the worker with the next goal |

The planner is told the cap and the completed count on every spawn, and is
forbidden from restating an existing or completed goal. The engine itself
returns `complete` and stops both dispatch and planner spawns once the cap is
reached, so a failing or over-eager planner cannot extend the loop.

The "keep it running" mechanism has two layers. First, OpenCode's own input
queue: a queued prompt becomes the session's next turn after the current one
ends. Second, the plugin owns a heartbeat: after `/loop` admits a goal it
re-ticks the queue on an interval and stops once the loop completes or is
cleared. The heartbeat is best-effort; `loop done` and a manual `loop tick`
also drive it, and a tick recovers any goal left `queued` by a failed dispatch.
If the parent session itself dies, goals stay queued — re-point the loop with
`init --parent <new-session>`; the queue is not lost.

## Install / setup

From the repo that owns the worker session:

```bash
# one command: fresh queue, first goal queued and dispatched to the worker
bun packages/loop/bin/loop.mjs start "<objective>" --parent <ses_id> --max-loops 5

# or point at a live parent session first, then drive it yourself
bun packages/loop/bin/loop.mjs init --parent <ses_id>
bun packages/loop/bin/loop.mjs add "<objective>"
bun packages/loop/bin/loop.mjs tick

# verify
bun packages/loop/bin/loop.mjs status
```

`start` is the one-call replacement for the old `/loop <objective>` arming path:
it resets any previous queue, records the objective as goal 1 and dispatches it
immediately. Re-running it supersedes the previous loop.

Create the heartbeat automation once, from the worker session's own Code Mode
tool (`automation.create`) so it inherits the right project scope. The plugin
already owns an in-process heartbeat, so this is only needed for CLI-driven
loops started outside a plugin session:

```
trigger: { type: "every", every: "5 minutes" }
action:  { type: "prompt", to: { session: "<ses_id>" },
           prompt: "Run: bun packages/loop/bin/loop.mjs tick --dir <loop-dir>" }
```

## Commands

- `init --parent <ses_id> [--dir <loop-dir>] [--min 3] [--stale-ms 600000] [--cooldown-ms 120000] [--agent general] [--max-loops 5]`
- `add "<text>"` — append a goal (the planner calls this)
- `tick` — one event: stock the queue, dispatch next goal if the worker is free; `complete` at the cap
- `done <id> "<summary>"` — worker marks a goal done, then next is queued at once
- `status` — counts plus `completed/maxLoops`, `remaining`, `complete` and `stopped`
- `drop <id>` — drop one goal by id
- `stop` (alias `clear`) — drop pending goals and close the loop until the next `start`
- `compact [--keep 20]` — trim old done goal records and planner markers; the completed tally is preserved, so trimming never reopens a capped loop

`maxLoops` is a hard completion cap, not a queue depth. Once that many goals
are done, `tick` returns `complete` forever until `init` starts a new loop.
It is clamped to at least 1: `maxLoops: 0` or a negative value would otherwise
mean "complete with zero work". Older config files without `maxLoops` load at
the default of 5.
## Files

- `src/queue.ts` — append-only event log; last event per id wins; corrupt lines skipped.
- `src/engine.ts` — pure decision logic (`tick`/`done`), injectable API, fully tested.
- `src/opencode.ts` — thin wrapper over `opencode api` CLI (no new dependencies).
- `src/config.ts` — config load/init at `.goal-loop/loop/config.json`.
- `src/cli.ts` — command dispatch.
- `bin/loop.mjs` — launcher.

## Failure modes handled
- **Empty queue** → planner child spawned; no work dispatched to a dead end.
- **Worker dies mid-goal** → active goal ages past `staleMs` and is requeued; never prompts a dead session.
- **Planner fails** → non-fatal: the worker is dispatched first, so a broken planner never blocks work. `planCooldownMs` stops a spawn storm.
- **Planner fails to append** → goals stay queued; the heartbeat re-ticks and requeues stale actives.
- **First dispatch throws** → the goal is rolled back to `queued` and the heartbeat retries it.
- **Stuck `queued` goal** → any tick (heartbeat, `done`, manual) dispatches it; a `queued` goal is never abandoned.
- **Corrupt queue line** → skipped, valid lines still load.
- **Duplicate goal** → deduped by content id.
- **Concurrent writers** → each state transition runs under a directory lock, so two ticks cannot dispatch the same goal twice.
- **API/CLI error** → surfaces a clear message; the goal stays `queued`, not half-active.
## Tests

```bash
cd packages/loop && bun test test
```

The engine is tested against a fake API, so no live server is needed. Two
small probes check the real `opencode api` dialect read-only.
