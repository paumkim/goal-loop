# test/core/
Files in `test/core`.
| File | What it is |
| --- | --- |
| `blank-env-config.test.ts` | — |
| `changed-paths.test.ts` | — |
| `commit-rule.test.ts` | Pins the exact bytes of every prompt builder that carries the commit rule, before and after the |
| `config-defaults.test.ts` | Pins the option defaults documented in README.md and docs/config.html to the code. |
| `config.test.ts` | — |
| `constants.test.ts` | — |
| `context-size.test.ts` | The context estimate is read from the post-compaction window of the session context payload. |
| `core-fixtures.ts` | Test-only fixture: the no-git policy is a stub for prompt assertions, not a production export. |
| `dossier-attest.test.ts` | Unit tests for the attestation re-probe — `goal.dossier.attest`, the palette command that |
| `dossier-export.test.ts` | — |
| `dossier-index.test.ts` | Unit tests for the dossier index — the `goal.dossier.index` palette command's artifact. |
| `dossier-outline.test.ts` | Unit tests for `src/core/evidence/dossier-outline.ts` — the pure section slicer behind the dialog's |
| `dossier-plain-goal.test.ts` | `buildLoopDossier` kept its name but lost every loop-only section. A plain `/goal` record should |
| `dossier-review.test.ts` | Unit tests for the record review — the `goal.dossier.review` palette command's artifact. The |
| `dossier-seal.test.ts` | Unit tests for the sealed dossier — the `goal.dossier.seal` palette command and the dossier |
| `dossier-view.test.ts` | Tests for the dossier view-model (`dossierLines`) — the classifier behind the dialog's |
| `dossier.test.ts` | — |
| `entries.test.ts` | — |
| `env-vars.test.ts` | Pins the OPENCODE_GOAL_* environment surface to the documents that explain it. |
| `errors.test.ts` | — |
| `evaluation-gate.test.ts` | The pre-verdict abstention gate. A bare evaluation request (no <condition>, no fresh evidence, or live sessions) |
| `evaluator-agent-foreign.test.ts` | Guards around a native evaluator report. `verdictFromNativeReport` must still reject a cached |
| `evaluator-agent.test.ts` | — |
| `evaluator-request-context.test.ts` | Regression: the judge child's own `<goal-evaluation>` request must survive the `context` hook's |
| `evaluator-subagent-report.test.ts` | A delegated child's completion wakes its idle parent; it is not the parent's finished work. The harness |
| `failure-signature.test.ts` | — |
| `find.test.ts` | Unit tests for the find-in-record module — the dossier tab's live spotlight. Matching is |
| `format.test.ts` | — |
| `harness-idle-wake.test.ts` | nativeVerdict must not summon a judge for an idle parent woken only by a delegated child's report. |
| `history.test.ts` | — |
| `index-error-surface.test.ts` | Source-level guard for the one user-facing error surface in the server plugin: the background |
| `judge-dispatch.test.ts` | The single dispatch point: verdict requests yield verdicts, message requests yield replies, never cross. |
| `name-fields.test.ts` | Name-field consistency after the `goal-loop` rename (Workstream LXXIX). |
| `native-evaluation.test.ts` | — |
| `notes.test.ts` | End-of-record notes are history, not instructions: the `<goal-note final>` variant stays in the |
| `opencode-cli.test.ts` | — |
| `parse.test.ts` | — |
| `plan-scope.test.ts` | Regression guard for a fix-from-session-history: the evaluator/planner subagent-child rework kept the |
| `planner.test.ts` | — |
| `priority-two-planner.test.ts` | — |
| `priority-two-verdict.test.ts` | — |
| `priority-two-wire-snapshot.test.ts` | — |
| `prompt-retired-exports.test.ts` | The prompt surface used to export a whole second contract for the judge-driven loop: loop |
| `prompts.test.ts` | — |
| `reach-record.test.ts` | Unit tests for the record-in-reach module — the dossier tab's reach row and the |
| `repull.test.ts` | — |
| `retired-config-and-fields.test.ts` | The retired loop knobs vanished from the config surface and the wire read model. The guard must stay |
| `rpc-handlers.test.ts` | — |
| `rpc-pump.test.ts` | Regression tests for the reconnecting RPC event pump. |
| `sign-record.test.ts` | Unit tests for the record-under-seal module — the dossier tab's sign row and the |
| `terminal-record-prune.test.ts` | Terminal goal records at plugin storage are bounded: restore/startup prunes achieved/impossible/cleared/failed |
| `todo-candidates.test.ts` | — |
| `transcript.test.ts` | — |
| `truncate-cache.test.ts` | `truncate` now memoizes a pure computation. The risk is a stale or mis-keyed hit, so this pins the |
| `verdict.test.ts` | — |
| `verify-matrix-goal-declared.test.ts` | Compile-time identity: the re-exported aliases must be the very same union as the canonical one. |
| `verify-record.test.ts` | Unit tests for the record-on-trial module — the dossier tab's verify row and the |
> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
