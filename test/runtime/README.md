# test/runtime/
Files in `test/runtime`.
| File | What it is |
| --- | --- |
| `background-tracker.test.ts` | — |
| `background-wait-restart.test.ts` | — |
| `change-risk.test.ts` | — |
| `context-meter.test.ts` | — |
| `context-size.test.ts` | The HUD context meter's token estimator. Ported verbatim from compactor.test.ts when boundary |
| `controller-background-deferral.test.ts` | — |
| `controller-harness.ts` | Wait out the router's stream-idle window: judging fires only after the provider stream goes quiet. |
| `controller-lifecycle.test.ts` | — |
| `controller-pause-clear.test.ts` | — |
| `controller-retry-failures.test.ts` | — |
| `controller-terminal-restore.test.ts` | — |
| `drain-order.test.ts` | A turn is judged when its provider stream goes idle, not when `session.execution.succeeded` arrives. |
| `evaluator-surface.test.ts` | The evaluator's public surface after the loop removal: `evaluate` and `isEvaluating` remain, the |
| `evaluator.test.ts` | consensus: 2 with a pinned judge model — the native verdict is met, the model cast is the second vote. |
| `event-router-shell-updated.test.ts` | — |
| `event-router.test.ts` | — |
| `failure-signature-escalation.test.ts` | — |
| `file-log.test.ts` | The opt-in file sink (`OPENCODE_GOAL_LOG_FILE`): JSONL lines, best-effort semantics, one-generation |
| `goal-limits.test.ts` | Multi-line paste that stands in for a whole file copied from the clipboard. |
| `headless-background.test.ts` | Headless-session tracking was removed: goal-loop rides the native OpenCode session and creates no headless |
| `hooks-unread-fail-closed.test.ts` | Regression guard for the context hook's unread-message hint. The old code swallowed every count |
| `hot-reload.test.ts` | — |
| `internal-wake.test.ts` | A turn is judged only when its provider stream goes idle. `session.execution.succeeded` is bookkeeping, |
| `interrupted-evaluation-restart.test.ts` | — |
| `learning-log.test.ts` | — |
| `legacy-loop-absent.test.ts` | The judge-driven `/loop` state machine used to live in these three runtime modules: the controller |
| `messaging.test.ts` | — |
| `outcome-telemetry.test.ts` | — |
| `plain-goal-regression.test.ts` | Plain /goal assertions that used to live in test/runtime/loop.test.ts. The loop fixtures around them |
| `priority-two-transcript-budget.test.ts` | A configured transcript budget must reach renderTranscript without a hidden 20k floor. |
| `restore-under-validated.test.ts` | — |
| `rpc-strict-json.test.ts` | — |
| `sanitize.test.ts` | — |
| `session-directory.test.ts` | — |
| `session-reports.test.ts` | Stable marker of an email-like message wake, whatever body it carries. |
| `store.test.ts` | — |
| `terminal-goal-retention.test.ts` | — |
| `terminal-pruning-finish.test.ts` | — |
| `terminal-pruning-restore.test.ts` | — |
| `terminal-record-deletion.test.ts` | — |
| `verifier.test.ts` | The verification gate's shell runner (`createVerifier`). The controller's `met` gate is only as |
| `verify-abort-owner.test.ts` | — |
| `verify.test.ts` | — |
> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
