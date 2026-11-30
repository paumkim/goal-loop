# test/plugin/
Files in `test/plugin`.
| File | What it is |
| --- | --- |
| `cold-replay.test.ts` | Cold replay of the upstream host compaction divider. |
| `command-separation.test.ts` | `/goal` and `/loop` stay separate: folder ownership and the no-cross-import rule. |
| `goal-trigger-layer-cleanup.test.ts` | One dispatch owner for the harness arming layer. |
| `hooks.test.ts` | Context-hook stripping: end-of-record notes, evaluator self-echo, terminal goal inert, host/subagent reports. |
| `judge.test.ts` | Generate-hook trim, judge convergence, evaluator agent, provider classification, evidence contract. |
| `loop-admission-contract.test.ts` | Source-level cutover pin for the two `/loop` admission paths. |
| `loop-alias.test.ts` | `/loop` is the one registered loop command, bound to the loop handler. |
| `loop-queue-cutover.test.ts` | `/loop` starts the queue-driven loop in `packages/loop`. |
| `loop-raw-queue-cutover.test.ts` | The raw `/loop` directive starts the same bounded queue loop as the registered command. |
| `messaging.test.ts` | Agent-to-agent messaging: inbox, wake delivery, drain and restart replay. |
| `planner.test.ts` | Judge/planner child wake and the raw-goal-after-planner path. |
| `plugin-json.test.ts` | Pins the JSON examples in the user-facing docs to reality. |
| `reset.test.ts` | `/reset-context`, `goal_reset_context` handoff, restore teardown. |
| `setup.test.ts` | Bootstrap/scaffold and the session-move commit rule. |
| `system-prompt.test.ts` | Judge system-prefix gate and the standing coordinator activation rule. |
| `wake.test.ts` | Injected wakes vs a paused goal, harness child reports, nested headless workers. |
| `helpers.ts` | Shared fixtures and helpers for the split plugin suites. |