# src/runtime/controller/
The goal controller: the `/goal` state machine split into concern modules behind the `GoalController` facade in `core.ts`.

| File | What it is |
| --- | --- |
| `core.ts` | `GoalController` facade and the lifecycle transitions (`command`/`set`/`clear`/`restore`/`dispose`/`finish`). Thin delegators into the modules below keep every public method and prototype name stable. |
| `host.ts` | Composition-root `ControllerHost`; each module declares its own narrow subset of it. |
| `records.ts` | Read/snapshot side: directory tracking, `get`/`live`/`list`/`peek*`, `snapshot`, spend and context figures. |
| `events.ts` | Host event handlers: `onExecution*`, `onToolCalled`, `onUserPrompt`, `onSessionDeleted`, waiting-paint sync. |
| `evaluation.ts` | Judge→gate→verdict pipeline: `evaluate`, `landVerdict`, `recoverStaleVerdict`, verification, failure handling, deferral/check-in. |
| `persistence.ts` | Runtime bookkeeping: epochs, timers, evaluating ownership, invalidate/stale, deferral clearing. |
| `learning.ts` | Learning-journal reads and writes. |
| `state.ts` | `ControllerDeps` and the per-session `Runtime` type. |
| `loop.ts` | Retry/backoff timing constants. |
| `verdict.ts` | Verdict helpers, including condition-shape classification. |
| `verify.ts` | `verifyMet` and the `VerifyHost` contract for configured verify checks. |