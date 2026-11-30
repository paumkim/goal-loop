# src/core/telemetry/

Learning log, outcome telemetry, history, file log, improvement backlog, snapshot cache, TODO triage.

| File | What it is |
| --- | --- |
| `entries.ts` | Bounded cache of per-session goal snapshots for the TUI. |
| `file-log.ts` | Opt-in file sink for the plugin's logger. |
| `history.ts` | Pure helpers behind the goal-history rendering in the TUI detail dialog (`src/tui-history.tsx`). |
| `improvement-backlog.ts` | Persistent improvement backlog for autonomous "keep improving" loops. |
| `learning-log.ts` | — |
| `outcome-telemetry.ts` | Structured outcome telemetry derived from the durable learning journal. |
| `todo-candidates.ts` | Read-only triage of TODO/FIXME/HACK/XXX marker comments for the improvement backlog. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
