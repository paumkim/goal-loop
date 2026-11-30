# test/plugin/

Files in `test/plugin`.

| File | What it is |
| --- | --- |
| `cold-replay.test.ts` | The upstream host TUI renders the compaction divider as status === "completed" && message.native?.messages ? |
| `command-separation.test.ts` | Separation guard for the two commands. |
| `loop-admission-contract.test.ts` | Source-level cutover pin for the two `/loop` admission paths. |
| `loop-alias.test.ts` | Functional guard: /loop is the one registered loop command, bound to the loop handler. |
| `loop-queue-cutover.test.ts` | `/loop` now starts the queue-driven loop in packages/loop. |
| `loop-raw-queue-cutover.test.ts` | The raw `/loop` directive now starts the same bounded queue loop as the registered command. |
| `plugin-json.test.ts` | Pins the JSON examples in the user-facing docs (README.md, docs/install.html) to reality: 1. |
| `plugin.test.ts` | A throwaway git repository with a `dev` branch. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
