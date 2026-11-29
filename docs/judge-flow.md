# Judge flow — source of truth

This document is the single authority for how the goal-loop judge (the `evaluator` subagent) is created, prompted, read, and dispatched. If implementation and this document disagree, the implementation is wrong. Historical rationale lives in `SPEC.md` and the changelog; this page describes the current design only.

## One primitive

The judge is **one native OpenCode subagent child session per working session**. There is no second-level judge, no container session, and no worker-delegation prompt. The judge child is created once and reused for verdicts, loop summaries, arm-time planning, and message replies. Next-goal planning is the one exception: it runs in a separate cached `loop-planner` child, not by re-prompting the judge with a second role (see "Wake handling" below).

- Created with **`parentID` set to the working session id**. The judge is a real child in that session's family, so it appears in the terminal's subagents view while it runs and stays navigable as a child afterwards. A judge must never be a top-level session: omitting `parentID` produces a standalone session that is invisible in the footer and clutters the top-level session list. There is no config flag, env var or mode that makes the judge headless or parentless.
- Registered on the `evaluator` agent, which is `mode: subagent` with deny-all permissions. It has **no tools**.
- Cached in `evaluatorChildBySession` keyed by the worker session id.
- Its text is read from the child's own event stream, not from a queued completion report. Each `spawnHostChild` caller supplies an `observe` callback that subscribes to that stream; the verdict/message path does so in `spawnEvaluator` and the arm-time plan in `planGoal`. Both share the same child cache but track different `active` sets (`evaluatorChildren`, `plannerChildren`).

## One request, two shapes

The caller prompts that one child with one of two shapes. Both use the same `spawnHostChild` call:

1. **Verdict shape** — `<goal-evaluation>` rubric with the armed condition and the turn digest. The judge answers with the verdict template.
2. **Message shape** — `<goal-message from="...">body</goal-message>` followed by a text-only contract: answer in plain text, call no tools, emit no `Verdict:`/`met` line. The judge answers with the reply text.

There is no `MESSAGE_WAKE_TEXT` tool-calling hint. The judge is never told to call `goal_msg_read` or `goal_msg_send`; it cannot use either.

## One dispatch point

All primary judge text — verdict requests and message replies — passes through one classifier, `classifyJudgeText(request, text)`, which returns exactly one of:

| Request | Text | Result |
| --- | --- | --- |
| verdict | has an authoritative verdict field | `verdict` — parse with `verdictFromNativeReport`, then evaluate |
| message | any non-empty text, no verdict field | `reply` — deliver to the sender with `messaging.send` |
| either | empty / unreadable / wrong shape | `unreadable` — fail closed; the caller throws `EvaluatorVerdictError` |

The classifier never judges a message reply as a verdict and never sends a verdict as a message. A verdict is authoritative only if it carries a real `verdict`/`met` field; a `status`/`result` field from a foreign rubric is rejected.

"Fail closed" here is a deliberate state change, not a no-op: `nativeVerdict` throws `EvaluatorVerdictError`, `Evaluator.evaluate` prefixes it once, and `GoalController` pauses the goal with the diagnostic. That pause is one notice and stops the wake→judge→garbage loop. The opt-in `consensus: 2` second vote is the one generation that still parses with `parseVerdict` directly; it is a confirmation vote, not a primary dispatch, and never advances goal state on its own.

## Wake handling

The shared evaluator child is parented to the goal owner. OpenCode folds a parented child's completion into the owner's transcript, but that folded turn is internal plumbing, not a work turn:

- The router (`src/runtime/events.ts`) owns the `childParents` / `wakePending` / `wakeRunning` guard. It is on the primary verdict path.
- `childParents` (child id → parent id), populated from `session.created`.
- `wakePending` (owner id → stamp), set on a parented evaluator child's `session.execution.succeeded`.
- `wakeRunning` (owner ids), set on the owner's next `session.execution.started` when a stamp is inside the short window and no continuation steer is active; that turn's `succeeded` is then dropped without judging. A continuation steer (loop arm / goal-continuation) is real work and is never dropped. A fresh execution with no pending stamp clears any stale `wakeRunning` mark.
- The judge digest filters child reports with `isPluginReport` / `isInternalChildReport` / `withoutSubagentReports`, so a child's folded completion is never scored as the owner's evidence. The next loop iteration still wakes the owner through the controller's synthetic continuation steer.
- The loop planner is a separate cached child (`plannerChildByEvaluator`), spawned on a loop `met` and parented to the **goal owner** — not to the evaluator session. Its completion folds into the owner's transcript, where the router registers it as internal plumbing so neither owner nor evaluator judges the plan (`src/plugin/harness/index.ts · planNextInEvaluatorSession`).

No synthetic wake is injected for a message reply: the message is delivered by prompting the judge child directly with `judgeMessageRequest`.

## What changed, and what is deliberately kept

- Gone: top-level / parentless judge sessions, second-level judges, container sessions, the worker-delegation prompt, and the native-report routing helpers. The primary verdict has no direct `parseVerdict` fallback.
- Kept: `MESSAGE_WAKE_TEXT` and its "call goal_msg_read / goal_msg_send" instruction — this is the **worker-to-worker** messaging wake, not a judge path. The judge child is never given it and cannot act on it.
- Kept: generate-hook tool stripping for judge/planner children as belt-and-braces alongside the deny-all `evaluator` agent. A small model that answers the rubric with a tool call yields no text; removing tools prevents the stall without relying on prose.
- Kept: `childParents` + `wakePending` + `wakeRunning` and the short window — these are judge-specific wake suppression and are required by the parented child.
- Kept: the `observe`-based event-stream read in each `spawnHostChild` caller, rather than a read inside `spawnHostChild` itself.
- Kept: nested-headless worker protection. A nested headless instance is a worker, never a goal owner: it does not arm a goal, does not spawn an evaluator, and abstains from judging. This is what guarantees the judge always runs in the live terminal's session tree; it is not a headless judge mode.

## Invariants

1. Exactly one `session.create` for a judge child in the whole codebase, in `spawnHostChild`. `parentID` is a required `string` parameter there and every call site passes the working or evaluator session id; there is no conditional spread and no parentless branch. TypeScript and a source-guard test both fail if the parent link is removed. No config/env may remove it.
2. The judge child is never a top-level or headless session; it always lives in the worker's session family and is visible in the terminal.
3. The judge child has no tools at any point (deny-all agent plus generate-hook stripping).
4. A message request can never produce a goal verdict; a verdict request can never be delivered as a chat reply.
5. A folded child completion is filtered from the judge digest and its wake is suppressed; the owner's genuine turns and continuation steers are judged.
6. Unreadable judge text never yields a verdict, produces one diagnostic notice, and pauses the goal so the worker is not re-armed against a judge it cannot repair.
