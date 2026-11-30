# test/core/

Files in `test/core`.

| File | What it is |
| --- | --- |
| `blank-env-config.test.ts` | — |
| `changed-paths.test.ts` | — |
| `commit-rule.test.ts` | — |
| `config-defaults.test.ts` | Pins the option defaults documented in README.md and docs/config.html to the code. |
| `constants.test.ts` | The boundary-compaction constants are the single source of truth shared by the controller (evidence checks) and the compactor (request cooldown,… |
| `context-size.test.ts` | The context estimate is read from the post-compaction window of the session context payload. |
| `core.test.ts` | — |
| `dossier-attest.test.ts` | Unit tests for the attestation re-probe — `goal.dossier.attest`, the palette command that answers what a counterparty holding a sealed dossier asks… |
| `dossier-export.test.ts` | — |
| `dossier-index.test.ts` | Unit tests for the dossier index — the `goal.dossier.index` palette command's artifact. |
| `dossier-outline.test.ts` | Unit tests for `src/core/evidence/dossier-outline.ts` — the pure section slicer behind the dialog's outline rail. |
| `dossier-plain-goal.test.ts` | `buildLoopDossier` kept its name but lost every loop-only section. |
| `dossier-review.test.ts` | Unit tests for the record review — the `goal.dossier.review` palette command's artifact. |
| `dossier-seal.test.ts` | Unit tests for the sealed dossier — the `goal.dossier.seal` palette command and the dossier view's seal row. |
| `dossier-view.test.ts` | Tests for the dossier view-model (`dossierLines`) — the classifier behind the dialog's `dossier` view. |
| `dossier.test.ts` | — |
| `entries.test.ts` | — |
| `env-vars.test.ts` | Pins the OPENCODE_GOAL_* environment surface to the documents that explain it. |
| `evaluation-gate.test.ts` | The pre-verdict abstention gate. |
| `evaluator-agent-foreign.test.ts` | Guards around a native evaluator report. |
| `evaluator-request-context.test.ts` | Regression: the judge child's own `<goal-evaluation>` request must survive the `context` hook's goal-grammar strip. |
| `evaluator-subagent-report.test.ts` | A delegated child's completion wakes its idle parent; it is not the parent's finished work. |
| `failure-signature.test.ts` | — |
| `find.test.ts` | Unit tests for the find-in-record module — the dossier tab's live spotlight. |
| `harness-idle-wake.test.ts` | nativeVerdict must not summon a judge for an idle parent woken only by a delegated child's report. |
| `history.test.ts` | — |
| `index-error-surface.test.ts` | Source-level guard for the one user-facing error surface in the server plugin: the background update-check notice. |
| `judge-dispatch.test.ts` | The single dispatch point: verdict requests yield verdicts, message requests yield replies, never cross. |
| `name-fields.test.ts` | Name-field consistency after the `goal-loop` rename (Workstream LXXIX). |
| `notes.test.ts` | End-of-record notes are history, not instructions: the `<goal-note final>` variant stays in the session (and on the terminal as the outcome line) but… |
| `opencode-cli.test.ts` | — |
| `plan-scope.test.ts` | Regression guard for a fix-from-session-history: the evaluator/planner subagent-child rework kept the planner's scope in a per-session map that was… |
| `priority-two-planner.test.ts` | — |
| `priority-two-verdict.test.ts` | — |
| `priority-two-wire-snapshot.test.ts` | — |
| `prompt-retired-exports.test.ts` | The prompt surface used to export a whole second contract for the judge-driven loop: loop continuation/re-anchor blocks, next-goal planners, their… |
| `reach-record.test.ts` | Unit tests for the record-in-reach module — the dossier tab's reach row and the `goal.dossier.reach` palette twin. |
| `repull.test.ts` | — |
| `retired-config-and-fields.test.ts` | The retired loop knobs vanished from the config surface and the wire read model. |
| `rpc-handlers.test.ts` | — |
| `rpc-pump.test.ts` | Regression tests for the reconnecting RPC event pump. |
| `sign-record.test.ts` | Unit tests for the record-under-seal module — the dossier tab's sign row and the `goal.dossier.sign` palette twin. |
| `terminal-record-prune.test.ts` | Terminal goal records at plugin storage are bounded: restore/startup prunes achieved/impossible/cleared/failed records past an explicit age cap (30… |
| `todo-candidates.test.ts` | — |
| `truncate-cache.test.ts` | `truncate` now memoizes a pure computation. |
| `verify-matrix-goal-declared.test.ts` | Compile-time identity: the re-exported aliases must be the very same union as the canonical one. |
| `verify-record.test.ts` | Unit tests for the record-on-trial module — the dossier tab's verify row and the `goal.dossier.verify` palette twin. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
