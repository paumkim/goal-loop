# src/core/parse/

Command parsers. One file per input grammar (`/goal` body, `/loop` modifiers, booleans).

| File | What it is |
| --- | --- |
| `bool.ts` | Shared boolean classifier (config, env flags and the prompter CLI), not command-specific. |
| `goal.ts` | `/goal` parser only. |
| `loop.ts` | `/loop` parser only. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
