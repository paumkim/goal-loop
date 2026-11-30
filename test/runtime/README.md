# test/runtime/

Files in `test/runtime`.

| File | What it is |
| --- | --- |
| `change-risk.test.ts` | — |
| `context-size.test.ts` | The HUD context meter's token estimator. |
| `controller.test.ts` | — |
| `drain-order.test.ts` | A turn is judged when its provider stream goes idle, not when `session.execution.succeeded` arrives. |
| `evaluator-surface.test.ts` | The evaluator's public surface after the loop removal: `evaluate` and `isEvaluating` remain, the next-condition planner (`nextGoal`) and context… |
| `evaluator.test.ts` | — |
| `file-log.test.ts` | The opt-in file sink (`OPENCODE_GOAL_LOG_FILE`): JSONL lines, best-effort semantics, one-generation rotation so very long sessions cannot grow the… |
| `goal-limits.test.ts` | Multi-line paste that stands in for a whole file copied from the clipboard. |
| `headless-background.test.ts` | — |
| `hooks-unread-fail-closed.test.ts` | Regression guard for the context hook's unread-message hint. |
| `internal-wake.test.ts` | A turn is judged only when its provider stream goes idle. |
| `learning-log.test.ts` | — |
| `legacy-loop-absent.test.ts` | The judge-driven `/loop` state machine used to live in these three runtime modules: the controller advanced it, the evaluator planned its next… |
| `messaging.test.ts` | — |
| `outcome-telemetry.test.ts` | — |
| `priority-two-transcript-budget.test.ts` | A configured transcript budget must reach renderTranscript without a hidden 20k floor. |
| `sanitize.test.ts` | — |
| `session-directory.test.ts` | — |
| `session-reports.test.ts` | — |
| `store.test.ts` | — |
| `verifier.test.ts` | The verification gate's shell runner (`createVerifier`). |
| `verify-abort-owner.test.ts` | — |
| `verify.test.ts` | — |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
