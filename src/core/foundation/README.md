# src/core/foundation/

Startup workflow, config, constants, shared types, the serial queue and abortable sleep.

| File | What it is |
| --- | --- |
| `abort-sleep.ts` | Abortable sleep used by reconnecting loops. |
| `bootstrap.ts` | Cold-start bootstrap for startup/workflow layout. |
| `config.ts` | Config resolution and defaults; canonical unions are re-exported from here. |
| `constants.ts` | Shared magic numbers for the boundary-compaction machinery. |
| `serial-queue.ts` | Minimal per-key promise-chain serialiser shared by the goal store and the agent inbox. |
| `types.ts` | Shared type unions and records used across every module. |
| `workflow.ts` | Startup workflow scaffold: templates and layout logic for first-run / re-run bootstrap. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
