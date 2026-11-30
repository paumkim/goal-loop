# src/prompter/

The autonomous work loop: intake, safety, review, apply, CLI and its state.

| File | What it is |
| --- | --- |
| `apply.ts` | — |
| `backlog.ts` | — |
| `cli.ts` | — |
| `config.ts` | Config resolution and defaults; canonical unions are re-exported from here. |
| `defaults.ts` | Bundled prompt library: resolves from this source file to <package-root>/prompts. |
| `driver.ts` | — |
| `git.ts` | — |
| `goal-rpc.ts` | Mirrors goal-loop's shared RPC contract so prompter needs no source import from that repo — and, crucially, no *runtime* import of… |
| `intake.ts` | Agent-authored work intake: turn evidence into ordinary backlog lines. |
| `objective.ts` | Read workflow prompts from the library. |
| `review.ts` | — |
| `safety.ts` | — |
| `state.ts` | Reduce the append-only journal to the latest record per id. |
| `types.ts` | Shared type unions and records used across every module. |
| `util.ts` | — |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
