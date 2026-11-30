# Repository structure — the human map

Read this when you ask "where does this live?" or "what is this folder for?" It is written for people, not for tools. For the machine-checked authority map see [specs/README.md](specs/README.md).

## The top level, in one table

| Path | What it is | Open it when… |
| --- | --- | --- |
| `README.md` | The front door: what goal-loop is, install, commands, config | You are new here |
| `STRUCTURE.md` | This file: a plain-language tour of the tree | You cannot find something |
| `AGENTS.md` | Rules for humans and agents working in this repo | You are about to change code |
| `SPEC.md` | The live behavior spec and the acceptance record | You need to know what "done" means |
| `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md`, `MAINTAINER.md` | Dev, PR, release and maintenance rules | You are preparing a change or a release |
| `package.json` | Scripts and package entry points | You want the command that runs a gate |
| `index.ts`, `tui.ts`, `rpc.ts` | Thin package entry points at the root, required by OpenCode and by npm `exports` | You are debugging plugin/TUI/RPC loading |
| `install.sh`, `opencode.json.example` | Installer and a sample config | You are setting goal-loop up somewhere |

## Source code — `src/`

Each folder owns one concern. A file's folder tells you its job before you open it.

| Folder | What lives there |
| --- | --- |
| `src/plugin/` | OpenCode plugin wiring: hooks, commands, `/goal`, `/loop`, harness |
| `src/core/` | Pure logic — parsing, config, dossiers, prompts, formatting. No stateful loop. Split into `foundation/`, `judging/`, `coordinator/`, `evidence/`, `telemetry/`, `ui/`, `errors/`, `provider/`, `parse/`, `prompts/`; see [src/core/README.md](src/core/README.md). |
| `src/runtime/` | Stateful loop machinery — controller, evaluator, compactor, events, storage |
| `src/prompter/` | The autonomous work loop that files, runs and verifies tasks |
| `src/tui/` | Terminal UI surfaces, dialogs, HUD card, render helpers |

A few files stay at the root of `src/` on purpose: `src/index.ts` is the plugin re-export entry and `src/tui.tsx` is the build entry that `script/gate/build.ts` compiles into `dist/tui.js`. Moving either would break the published package, which is why they are exempt from the folder rule. The remaining root files are thin facades that keep published import paths stable: `src/harness.ts`, `src/hud-card.tsx`, `src/status-dialog.tsx`, `src/tui-history.tsx`.
Every folder under `src/` has a `README.md` that lists its files and what each one is for. Open the folder's README first; open a file second.
### Where the extracted modules live now
| Old path | New home |
| --- | --- |
| `src/hooks.ts` | `src/plugin/host-hooks.ts` |
| `src/host-child.ts` | `src/plugin/host-child.ts` |
| `src/rpc.ts` | `src/runtime/rpc.ts` |
| `src/rpc-handlers.ts` | `src/runtime/rpc-handlers.ts` |
| `src/session-reports.ts` | `src/runtime/session-reports.ts` |
| `src/tui-actions.ts` | `src/tui/actions.ts` |
| `src/tui-constants.ts` | `src/tui/constants.ts` |
| `src/tui-error.ts` | `src/tui/error.ts` |
| `src/tui-keymap.ts` | `src/tui/keymap.ts` |
| `src/affordance.tsx` | `src/tui/affordance.tsx` |
| `src/hud/index.ts` | `src/core/ui/hud.ts` |

## Tests — `test/`

Every test sits in a folder named after the part it checks. There are no loose test files at the root of `test/`.

| Folder | What it checks |
| --- | --- |
| `test/core/` | Pure helpers: config, formatting, parsing, names |
| `test/runtime/` | The stateful loop: controller, compactor, messaging, evaluator |
| `test/plugin/` | Plugin wiring, `/goal` vs `/loop`, cold replay |
| `test/prompter/` | Autonomous work loop and its CLI |
| `test/tui/` | Rendered UI, dialogs, HUD, snapshots |
| `test/coordinator/` | Coordinator CLI: leases, worktrees, merges, messaging |
| `test/docs/` | Docs gates: coverage, line references, freshness |
| `test/spec/` | SPEC gates: anchors, counts, role split, wording |
| `test/script/` | Gate and render scripts, dist freshness |
| `test/release/` | E2E, installer, CI, version pins, package integrity |
| `test/rubric/` | Evaluator-judge rubric checks |

## Everything else

| Path | What it is |
| --- | --- |
| `script/gate/` | Checks run by `bun run check` — build, docs, spec, wiring, version pins |
| `script/render/`, `script/release/`, `script/diag/` | Preview renders, end-to-end harness, one-off diagnostics |
| `docs/` | Published site pages, runbooks (`parallel-work.md`, `judge-flow.md`), `audits/`, `assets/`; see [docs/README.md](docs/README.md) |
| `prompts/` | The prompt library the agents read, grouped by purpose |
| `specs/` | Authority map and archived workstream history |
| `packages/coordinator/` | The coordinator binary and its README |
| `packages/loop/` | The bounded queue-driven loop: engine, queue, CLI and tests |
| `bin/` | Shipped CLIs: `goal-loop`, `prompter`, `loop` (`packages/loop/bin/loop.mjs`) |
| `dist/` | Generated TUI bundle — never edit by hand |
| `worktree/` | One worktree per coordinator lease; not source code |
| `.term/` | Runtime state and coordinator ledger; not source code |

## "Where do I change…?"

- **What `/goal` accepts** — `src/core/parse/goal.ts`, `src/plugin/goal/`
- **What `/loop` does after a win** — `packages/loop/src/engine.ts` (the plugin only bridges to it in `src/plugin/goal-loop/queue-adapter.ts`)
- **When context compaction happens** — `src/runtime/compactor.ts`
- **How a verdict is judged** — `src/core/judging/evaluator-agent.ts`, `src/runtime/evaluator.ts`
- **A docs or SPEC gate that is failing** — `test/docs/`, `test/spec/`
- **Anything about leases or merges** — `packages/coordinator/bin/coordinator`, `test/coordinator/`

## Why it looks this way

An earlier reorganization grouped `scripts/` into `script/`, archived old SPEC workstreams, and split oversized source files into domain folders with thin facades. This pass finished the visible part: the loose test files at the root of `test/` moved into named topic folders, and this map was added. Paths that are hard-coded by build scripts or gates (`src/tui.tsx`, the root entry points, root docs) were deliberately left in place because moving them would break the published package or the checks.
