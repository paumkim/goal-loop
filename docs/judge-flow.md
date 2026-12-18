# Judge flow — retired

> **Historical record.** The evaluator-driven goal loop is retired: the judge child, its planner, the verdict dispatch, the consensus vote and the goal runtime that drove them were deleted. OpenCode's native `/goal` command is the host's own. This page is kept as the retirement record; current behavior lives in [runtime.html](runtime.html).

## What was retired

The old authority described one native OpenCode subagent child per working session, prompted in either a verdict shape or a message shape, with one classifier deciding which was which. A `met` / `not_met` / `impossible` verdict drove the goal controller, and an opt-in second vote (`evaluator.consensus: 2`) could confirm a `met`. None of that exists now: there is no judge child, no verdict dispatch, no goal controller and no `evaluator.consensus` option.

The consensus-default decision (keep the second vote opt-in, decided 2026-12-09) is preserved as history in `docs/improvement-backlog.json` under `judge-independence-default`. It is no longer a live configuration question.

## What survives

Agent-to-agent messaging and the merge-turn wake are separate features that never belonged to the judge, and they survive:

- `formatMessageWake` renders a queued message as a wake block (`src/core/prompts/messaging.ts`).
- `deliverMessageWake` steers that wake into the recipient's running turn, and a merge-turn wake is passed through verbatim instead of being re-wrapped (`src/plugin/hooks/messaging.ts · deliverMessageWake`, `src/core/coordinator/coordinator-wait.ts · isMergeTurnWakeText`).
- `goal_msg_send` / `goal_msg_read` are the tools; an ack is stored without waking. The bounded session-report digest appended to `goal_msg_read` comes from `src/runtime/session-reports.ts`.

## Invariants that still hold

1. An ack never wakes: only a real message steers the recipient.
2. A merge-turn wake is delivered verbatim, so the gate directive the coordinator wrote is what the agent reads.
3. A wake that cannot be delivered is reported, not silently dropped; the mailbox keeps the message for `goal_msg_read`.
