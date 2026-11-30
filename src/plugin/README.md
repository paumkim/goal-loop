# src/plugin/

OpenCode plugin wiring: setup, hooks, command registration, agents.

| File | What it is |
| --- | --- |
| `agents.ts` | Agent registration for the server plugin: the evaluator and the arm-time planner. |
| `commands.ts` | Command registration facade. |
| `hooks.ts` | Tool, message-wake, standby and event-stream wiring for the server plugin. |
| `host-child.ts` | Shared lifecycle for harness-owned subagent children (judge and arm-time planner). |
| `host-hooks.ts` | Host hook registration for the server plugin: compaction, prompt, generate and context. |
| `index.ts` | Public surface of the plugin composition root. |
| `setup.ts` | Composition root for the server plugin: setup() wiring plus the small helpers it owns. |

| Folder | What lives there |
| --- | --- |
| `commands/` | See `commands/README.md`. |
| `goal/` | See `goal/README.md`. |
| `goal-loop/` | See `goal-loop/README.md`. |
| `harness/` | See `harness/README.md`. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
