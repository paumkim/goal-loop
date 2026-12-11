# Judge flow — source of truth

This document is the single authority for how the goal-loop judge (the `evaluator` subagent) is created, prompted, read, and dispatched. If implementation and this document disagree, the implementation is wrong. Historical rationale lives in `SPEC.md` and the changelog; this page describes the current design only.

## One primitive

The judge is **one native OpenCode subagent child session per working session**. There is no second-level judge, no container session, and no worker-delegation prompt. The judge child is created once and reused for verdicts, arm-time planning, and message replies.

- Created with **`parentID` set to the working session id**. The judge is a real child in that session's family, so it appears in the terminal's subagents view while it runs and stays navigable as a child afterwards. A judge must never be a top-level session: omitting `parentID` produces a standalone session that is invisible in the footer and clutters the top-level session list. There is no config flag, env var or mode that makes the judge headless or parentless.
- Registered on the `evaluator` agent, which is `mode: subagent` with deny-all permissions. It has **no tools**.
- Cached in `evaluatorChildBySession` keyed by the worker session id.
- Its text is read from the child's own event stream, not from a queued completion report. Each `spawnHostChild` caller supplies an `observe` callback that subscribes to that stream; the verdict/message path does so in `spawnEvaluator` and the arm-time plan in `planGoal`. Both share the same child cache and the same `evaluatorChildren` set; `spawnHostChild` serializes generations per owner so one can never consume the other's text deltas or terminal event.

## One request, two shapes

The caller prompts that one child with one of two shapes. Both use the same `spawnHostChild` call:

1. **Verdict shape** — `<goal-evaluation>` rubric with the armed condition and the turn digest. The judge answers with the verdict template.
2. **Message shape** — `<goal-message from="...">body</goal-message>` followed by a text-only contract: answer in plain text, call no tools, emit no `Verdict:`/`met` line. The judge answers with the reply text.

There is no message-wake tool-calling hint. The judge is never told to call `goal_msg_read` or `goal_msg_send`; it cannot use either.

## One dispatch point

All primary judge text — verdict requests and message replies — passes through one classifier, `classifyJudgeText(request, text)`, which returns exactly one of:

| Request | Text | Result |
| --- | --- | --- |
| verdict | has an authoritative verdict field | `verdict` — parse with `verdictFromNativeReport`, then evaluate |
| message | any non-empty text, no verdict field | `reply` — deliver to the sender with `messaging.send` |
| either | empty / unreadable / wrong shape | `unreadable` — fail closed; the caller throws `EvaluatorVerdictError` |

The classifier never judges a message reply as a verdict and never sends a verdict as a message. A verdict is authoritative only if it carries a real `verdict`/`met` field; a `status`/`result` field from a foreign rubric is rejected.

"Fail closed" here is a deliberate state change, not a no-op: `nativeVerdict` throws `EvaluatorVerdictError`, `Evaluator.evaluate` prefixes it once, and `GoalController` pauses the goal with the diagnostic. That pause is one notice and stops the wake→judge→garbage loop. The opt-in `consensus: 2` second vote is the one generation that still parses with `parseVerdict` directly; it is a confirmation vote, not a primary dispatch, and never advances goal state on its own.

## Consensus default

`evaluator.consensus` stays **1**; the independent second vote is opt-in per repo or loop. Decided 2026-12-09, because a `2` default cannot be honest with the default model configuration:

- The second vote needs a resolvable independent model (`evaluator.model`, `GOAL_LOOP_MODEL`, or a top-level `model`). With none configured it fails closed, so a `2` default would reject every `met` verdict and turn finished work into `not_met`.
- With the `inherit` sentinel the second vote runs on the worker's own model, so the extra generation buys no independence.
- The second vote is a generation child and can hit the free-tier gate; a default would make `met` depend on an extra paid call.
- `verifyCommand` is the mechanical corroboration for goals that define one. A goal that wants a second judge opts in with `consensus: 2` and a pinned `evaluator.model`.

The goal runtime has no broad/high-risk classification to scope a conditional default, so the decision is per repo/loop, not per goal. Revisit only if an independent model becomes the default and the second vote stops being a paid extra generation.

## Wake handling

The shared evaluator child is parented to the goal owner. OpenCode folds a parented child's completion into the owner's transcript, but that folded turn is internal plumbing, not a work turn:

- The router (`src/runtime/events.ts`) judges a turn only once its provider stream has been quiet for `STREAM_IDLE_MS`. A terminal `session.execution.succeeded` is not the judge trigger: it can arrive while the final report is still streaming, and judging there would read half-written text.
- Streaming deltas and tool calls are the liveness signal; each one pushes the turn end out by one idle window. When no activity arrives for the window, the router evaluates once, then drains background work.
- Quiet is not finished: the router judges only when the owner's execution is also over. A long tool call or a reasoning gap emits no delta while the execution is still in flight, and a reloaded instance no longer remembers it, so the router checks the terminal-event-fed tracker and the host's busy stamp (discounted only for an end this instance observed). The execution's terminal event re-arms the window, so a busy owner defers the judge without losing the turn end.
- A failed, interrupted or deleted execution drops its pending idle timer: there is no report to judge.
- The judge digest filters child reports with `isPluginReport` / `isInternalChildReport` / `withoutSubagentReports`, so a child's folded completion is never scored as the owner's evidence.

No synthetic wake is injected for a message reply: the message is delivered by prompting the judge child directly with `judgeMessageRequest`.

## What changed, and what is deliberately kept

- Gone: top-level / parentless judge sessions, second-level judges, container sessions, the worker-delegation prompt, and the native-report routing helpers. The primary verdict has no direct `parseVerdict` fallback.
- Kept: the **worker-to-worker** messaging wake, `formatMessageWake` (`src/core/prompts/mirror.ts`), with its reply instruction `goal_msg_send` to the From id — this is not a judge path. The judge child is never given it and cannot act on it.
- Kept: generate-hook tool stripping for judge children as belt-and-braces alongside the deny-all `evaluator` agent. A small model that answers the rubric with a tool call yields no text; removing tools prevents the stall without relying on prose.
- Kept: one judge trigger per turn — the router's stream-idle window (`STREAM_IDLE_MS`) — so a folded child completion cannot become a second verdict.
- Kept: the `observe`-based event-stream read in each `spawnHostChild` caller, rather than a read inside `spawnHostChild` itself.
- Kept: nested-headless worker protection. A nested headless instance is a worker, never a goal owner: it does not arm a goal, does not spawn an evaluator, and abstains from judging. This is what guarantees the judge always runs in the live terminal's session tree; it is not a headless judge mode.

## Invariants

1. Exactly one `session.create` for a judge child in the whole codebase, in `spawnHostChild`. `parentID` is a required `string` parameter there and every call site passes the working or evaluator session id; there is no conditional spread and no parentless branch. TypeScript and a source-guard test both fail if the parent link is removed. No config/env may remove it.
2. The judge child is never a top-level or headless session; it always lives in the worker's session family and is visible in the terminal.
3. The judge child has no tools at any point (deny-all agent plus generate-hook stripping).
4. A message request can never produce a goal verdict; a verdict request can never be delivered as a chat reply.
5. A folded child completion is filtered from the judge digest and cannot trigger a second verdict; the owner's genuine turns and continuation steers are judged when their stream goes quiet.
6. Unreadable judge text never yields a verdict, produces one diagnostic notice, and pauses the goal so the worker is not re-armed against a judge it cannot repair.
7. A judge child that is interrupted or deleted mid-generation is a cancellation, not a verdict. The observer settles the wait with `EvaluationCancelledError`, the controller pauses the goal with a resumable diagnostic, and the goal owner is released from its "checking" state. The wait never re-subscribes on a stopped child, never retries the spawn, and never re-judges the turn later.
