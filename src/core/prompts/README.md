# src/core/prompts/

Prompt text builders. One file per audience: judge, evaluator, planner, mirror/context.

| File | What it is |
| --- | --- |
| `evaluator.ts` | — |
| `index.ts` | — |
| `judge.ts` | Marks every message this plugin writes, so hooks and digests can recognize them. |
| `mirror.ts` | The end-of-record companion to `<goal-note>`: a terminal note (the goal achieved, was judged impossible, or the loop completed) is history, not… |
| `planner.ts` | Bound an evaluator reason before it rides a session steer. |
| `shared.ts` | Escape closing goal-family tags so a quoted directive cannot break out of its wrapper. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
