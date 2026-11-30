# src/plugin/goal-loop/

The `/loop` command entry and its bridges to the queue adapter and raw directives.

| File | What it is |
| --- | --- |
| `bare.ts` | Bare `/loop` handler: deferred update check / status. |
| `command.ts` | `/loop` command surface. |
| `queue-adapter.ts` | Bridge from the plugin's `/loop` command to the queue-driven loop package. |
| `raw-directive.ts` | Raw `/loop[-N\|=N]` directive handling for the prompt hook. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
