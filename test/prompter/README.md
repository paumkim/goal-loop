# test/prompter/

Files in `test/prompter`.

| File | What it is |
| --- | --- |
| `cleanup-behavior-pins.test.ts` | Behavior pins from the regression audit of the cleanup diff. |
| `driver-server-crash.test.ts` | A server that dies mid-task must end the poll loop now, not after the 20-minute wall clock. |
| `parse-bool.test.ts` | Equivalence proof for the parseBool consolidation (workstream CXLVI). |
| `priority-two-cli-backlog.test.ts` | Regression tests for CLI backlog items: channel --check must be read-only, and stable tags must outrank prereleases. |
| `prompter-apply.test.ts` | Outcome records carry a finish time only for terminal statuses; optional fields are omitted, not faked. |
| `prompter-backlog.test.ts` | — |
| `prompter-config-relocation.test.ts` | Regression for the configFile relocation path. |
| `prompter-config.test.ts` | — |
| `prompter-driver.test.ts` | — |
| `prompter-git.test.ts` | — |
| `prompter-intake.test.ts` | — |
| `prompter-objective.test.ts` | — |
| `prompter-propose-cli.test.ts` | — |
| `prompter-review.test.ts` | Approval is the gate that decides a task really landed: every refusal guard is pinned here. |
| `prompter-safety.test.ts` | — |
| `prompter-state.test.ts` | The prompter state journal is append-only and survives crashes: a torn tail must never hide earlier records. |
| `recover-running-markers.test.ts` | A crashed tick can leave several tasks `running`; recovery must mark each one on its own backlog line. |
| `verify-spawn-failure.test.ts` | `approve --verify` must report a broken verifier, never throw on empty spawn streams. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
