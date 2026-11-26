# Judge flow — source of truth

This document is the single authority for how the goal-loop judge (the `evaluator` subagent) is created, prompted, read, and dispatched. If implementation and this document disagree, the implementation is wrong. Historical rationale lives in `SPEC.md` and the changelog; this page describes the current design only.

## One primitive

The judge is **one native OpenCode subagent child session per working session**. There is no separate top-level judge session, no second-level judge, no container session, and no worker-delegation prompt. The child is created once and reused for every generation: verdicts, loop summaries, next-goal planning, arm-time planning, and message replies.

- Created with `parentID = workerSessionID`, so it lives in the worker's session tree.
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

A parented child's completion is folded by the host into the owner's inbox, which would otherwise wake the owner and become a second, spurious judged turn. The router (`src/runtime/events.ts`) suppresses it with three small structures:

- `childParents` (child id → worker id), populated from `session.created`.
- `wakePending` (owner id → stamp), set on an evaluator child's `session.execution.succeeded`.
- `wakeRunning` (owner ids), set on the owner's next `session.execution.started` when a stamp is inside the short window and no continuation steer is active; that turn's `succeeded` is then dropped without judging. A continuation steer (loop arm / goal-continuation) is real work and is never dropped. A fresh execution with no pending stamp clears any stale `wakeRunning` mark.

No synthetic wake is injected for a message reply: the message is delivered by prompting the judge child directly with `judgeMessageRequest`.

## What changed, and what is deliberately kept

- Gone: top-level judge sessions, second-level judges, container sessions, the worker-delegation prompt, and the native-report routing helpers. The primary verdict has no direct `parseVerdict` fallback.
- Kept: `MESSAGE_WAKE_TEXT` and its "call goal_msg_read / goal_msg_send" instruction — this is the **worker-to-worker** messaging wake, not a judge path. The judge child is never given it and cannot act on it.
- Kept: generate-hook tool stripping for judge/planner children as belt-and-braces alongside the deny-all `evaluator` agent. A small model that answers the rubric with a tool call yields no text; removing tools prevents the stall without relying on prose.
- Kept: `childParents` + `wakePending` + `wakeRunning` and the short window — these are judge-specific wake suppression, and a single ownership map would be a refactor with no behavior change.
- Kept: the `observe`-based event-stream read in each `spawnHostChild` caller, rather than a read inside `spawnHostChild` itself.

## Invariants

1. Exactly one `session.create` for a judge child in the whole codebase, in `spawnHostChild`, with `parentID`.
2. The judge child has no tools at any point (deny-all agent plus generate-hook stripping).
3. A message request can never produce a goal verdict; a verdict request can never be delivered as a chat reply.
4. A parented child's completion wake is dropped; the owner's genuine turns and continuation steers are judged.
5. Unreadable judge text never yields a verdict, produces one diagnostic notice, and pauses the goal so the worker is not re-armed against a judge it cannot repair.
