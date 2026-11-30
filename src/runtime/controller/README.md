# src/runtime/controller/

The goal controller: state, loop timers, verdict settlement and the big core.

| File | What it is |
| --- | --- |
| `core.ts` | — |
| `index.ts` | — |
| `loop.ts` | Idle check-in backoff tops out at 4× the base interval so a stalled goal still gets periodic reminders. |
| `state.ts` | — |
| `verdict.ts` | Conditions that name production of a thing: tests/files/merges/commits/artifacts. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
