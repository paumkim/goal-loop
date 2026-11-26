# Judge flow — source of truth

This document is the single authority for how the goal-loop judge (the `evaluator` subagent) is created, prompted, read, and dispatched. If implementation and this document disagree, the implementation is wrong. Historical rationale lives in `SPEC.md` and the changelog; this page describes the current design only.

## One primitive

The judge is **one native OpenCode subagent child session per working session**. There is no separate top-level judge session, no second-level judge, no container session, and no worker-delegation prompt. The child is created once and reused for every generation: verdicts, loop summaries, next-goal planning, arm-time planning, and message replies.

- Created with `parentID = workerSessionID`, so it lives in the worker's session tree.
- Registered on the `evaluator` agent, which is `mode: subagent` with deny-all permissions. It has **no tools**.
- Cached in `evaluatorChildBySession` keyed by the worker session id.
- Its text is read from the child's own event stream (one read path), not from a queued completion report.

## One request, two shapes

The caller prompts that one child with one of two shapes. Both use the same `spawnHostChild` call:

1. **Verdict shape** — `<goal-evaluation>` rubric with the armed condition and the turn digest. The judge answers with the verdict template.
2. **Message shape** — `<goal-message from="...">body</goal-message>` followed by a text-only contract: answer in plain text, call no tools, emit no `Verdict:`/`met` line. The judge answers with the reply text.

There is no `MESSAGE_WAKE_TEXT` tool-calling hint. The judge is never told to call `goal_msg_read` or `goal_msg_send`; it cannot use either.

## One dispatch point

All judge text passes through one classifier, `classifyJudgeText(request, text)`, which returns exactly one of:

| Request | Text | Result |
| --- | --- | --- |
| verdict | has an authoritative verdict field | `verdict` — parse with `verdictFromNativeReport`, then evaluate |
| message | any non-empty text | `reply` — deliver to the sender with `messaging.send` |
| either | empty / unreadable | `unreadable` — fail closed, post one notice, change no goal state |

The classifier never judges a message reply as a verdict and never sends a verdict as a message. A verdict is authoritative only if it carries a real `verdict`/`met` field; a `status`/`result` field from a foreign rubric is rejected.

## Wake handling

A parented child's completion is folded by the host into the owner's inbox, which would otherwise wake the owner and become a second, spurious judged turn. The router keeps **one** in-flight map, `judgeOwnerByChild` (child session id → owner session id), populated when the child is spawned:

- On the child's `session.execution.succeeded`: stamp the owner in a bounded pending map.
- On the owner's `session.execution.started`: if a stamp exists inside the short window, mark that turn as the wake; otherwise clear any stale mark.
- On the owner's `session.execution.succeeded`: if marked, drop it without judging. A continuation steer (loop arm / goal-continuation) is real work and is never dropped.

This replaces the former `childParents` + `wakePending` + `wakeRunning` + window combination with one ownership map and one pending map. No synthetic wake is injected for a message reply: the message is delivered by prompting the judge child directly.

## What is gone

- `MESSAGE_WAKE_TEXT` and its "call goal_msg_read / goal_msg_send" instruction.
- The generate-hook tool stripping for judge children (deny-all on the agent is the single enforcement point).
- `childParents`, `wakePending`, `wakeRunning` as separate structures.
- The echo/foreign-verdict special-case: unreadable judge text is one `unreadable` outcome, not a bespoke recovery path.
- A second/harness-specific event-stream read for the judge; there is one read path in `spawnHostChild`.

## Invariants

1. Exactly one `session.create` for a judge child in the whole codebase, in `spawnHostChild`, with `parentID`.
2. The judge child has no tools at any point.
3. A message request can never produce a goal verdict; a verdict request can never be delivered as a chat reply.
4. A parented child's completion wake is dropped; the owner's genuine turns and continuation steers are judged.
5. Unreadable judge text changes no goal state and produces exactly one notice.
