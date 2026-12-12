# src/runtime/controller/
The goal controller: the `/goal` state machine split into concern modules behind the `GoalController` facade in `core.ts`.

| File | What it is |
| --- | --- |
| `core.ts` | `GoalController` facade (`command`/`set`/`clear`/`restore`/`dispose`/`finish` and the rest). Thin delegators into the modules below keep every public method and prototype name stable; only internal callers reach a module function directly. |
| `commands.ts` | The `/goal` command surface: parse, arm, set, planning paint, clear/status, and the change-risk strict-gate notice. |
| `lifecycle.ts` | Restart restore (adopt/prune/resume) and the background-drain sweep (`sweepDeferred`) that re-runs a deferred evaluation once background work ends. |
| `transitions.ts` | Terminal/pause settles and the continuation steer: `continueWith`, `settleTerminal`, `pause`, `finish` (storage prune + final-spend snapshot), and in-memory terminal retention. |
| `session-location.ts` | Session-directory reconciliation from host events so a goal follows its session across moves. |
| `host.ts` | Composition-root `ControllerHost`; each module declares its own narrow subset of it. |
| `records.ts` | Read/snapshot side: directory tracking, `get`/`live`/`list`/`peek*`, `snapshot`, spend and context figures. |
| `events.ts` | Host event handlers: `onExecution*`, `onToolCalled`, `onUserPrompt`, `onSessionDeleted`, waiting-paint sync. |
| `evaluation.ts` | Judge→gate→verdict pipeline: `evaluate`, `landVerdict`, `recoverStaleVerdict`, verification, failure handling, deferral/check-in. Scheduled retry/recovery entries (`scheduleBusyRetry`, `retryDeferredBackgroundCheck`, `evaluationFailed`, `scheduleAbstentionRetry`) are re-exported unchanged from `scheduled-retry/`. |
| `evaluation-failure.ts` | Pauses for evaluator outcomes that never became a judgeable answer (`handleUnusableVerdict`): an unreadable/foreign report or a judge the user cancelled. Kept out of the evaluation pipeline. |
| `scheduled-retry/` | Scheduled retry/recovery, split out of `evaluation.ts`/`core.ts` with names, timing and guards unchanged. `busy-retry.ts`: `scheduleBusyRetry` + `retryDeferredBackgroundCheck`. `abstention-retry.ts`: `scheduleAbstentionRetry`. `evaluator-retry.ts`: `evaluationFailed`. `restore-recovery.ts`: `resumePendingEvaluations` (called by `core.ts` `restore()`). |
| `persistence.ts` | Runtime bookkeeping: epochs, timers, evaluating ownership, invalidate/stale, deferral clearing. |
| `learning.ts` | Learning-journal reads and writes. |
| `state.ts` | `ControllerDeps` and the per-session `Runtime` type. |
| `loop.ts` | Retry/backoff timing constants. |
| `verdict.ts` | Verdict helpers, including condition-shape classification. |
| `verify.ts` | `verifyMet` and the `VerifyHost` contract for configured verify checks. |