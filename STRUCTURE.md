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
| `src/agents/` | Everything about goal-loop's agents: evaluator and planner identity/prompts (`evaluator.ts`, `planner.ts`, `prompts/`), host agent registration (`registry.ts`), the host-config reader (`config.ts`) and the opt-in foreground wrappers (`foreground.ts`). One entry point, `registerAgents(ctx)`. |
| `src/core/` | Pure logic — parsing, config, dossiers, prompts, formatting. No stateful loop. Split into `foundation/`, `judging/`, `coordinator/`, `evidence/`, `telemetry/`, `ui/`, `errors/`, `provider/`, `parse/`, `prompts/`; see [src/core/README.md](src/core/README.md). |
| `src/runtime/` | Stateful loop machinery — controller, evaluator, compactor, events, storage |
| `src/tui/` | Terminal UI surfaces, dialogs, HUD card, render helpers |

A few files stay at the root of `src/` on purpose: `src/index.ts` is the plugin re-export entry and `src/tui.tsx` is the build entry that `script/gate/build.ts` compiles into `dist/tui.js`. Moving either would break the published package, which is why they are exempt from the folder rule. The remaining root files are thin facades that keep published import paths stable: `src/harness.ts`, `src/hud-card.tsx`, `src/status-dialog.tsx`, `src/tui-history.tsx`.
Folders under `src/` carry no generated per-folder `README.md` indexes; `src/core/README.md`, `src/agents/README.md`, `src/core/provider/README.md` and `src/runtime/controller/README.md` are the hand-written maps. Open the nearest hand-written README first; open a file second.
## Tests — `test/`

Every test sits in a folder named after the part it checks. There are no loose test files at the root of `test/`.

| Folder | What it checks |
| --- | --- |
| `test/agents/` | Host agent config and the opt-in foreground wrappers |
| `test/core/` | Pure helpers: config, formatting, parsing, names |
| `test/runtime/` | The stateful loop: controller, compactor, messaging, evaluator |
| `test/plugin/` | Plugin wiring, `/goal` vs `/loop`, cold replay |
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
| `docs/` | Published site pages, runbooks (`parallel-work.md`, `judge-flow.md`), `adr/` decisions, `audits/`, `assets/`; see [docs/README.md](docs/README.md) |
| `specs/` | Authority map and archived workstream history |
| `packages/coordinator/` | The coordinator binary and its README |
| `packages/loop/` | The bounded queue-driven loop: engine, queue, CLI and tests |
| `packages/harness/` | Multi-harness providers: detection, headless generation, Stop-hook dialects, install plans, external driver, Pi extension; see `docs/harness-providers.md` |
| `packages/local-context/` | Local private ambient-context daemon + read-only retrieval tools; see `local-context/README.md` |
| `packages/repo-map/` | Live structural index and whole-file context packer for coding agents; see `packages/repo-map/README.md` |
| `bin/` | Shipped CLIs: `goal-loop`, `loop` (`packages/loop/bin/loop.mjs`) |
| `dist/` | Generated TUI bundle — never edit by hand |
| `worktree/` | One worktree per coordinator lease; not source code |
| `.goal-loop/` | Runtime state and coordinator ledger; not source code |

## "Where do I change…?"

- **What `/goal` accepts** — `src/core/parse/goal.ts`, `src/plugin/goal/`
- **What `/loop` does after a win** — `packages/loop/src/engine.ts` (the plugin only bridges to it in `src/plugin/goal-loop/queue-adapter.ts`)
- **When context compaction happens** — `src/runtime/compactor.ts`
- **How a verdict is judged** — `src/agents/evaluator.ts`, `src/agents/prompts/evaluator.ts`, `src/runtime/evaluator.ts`
- **Whether `task`/`shell` run in the foreground** — `src/agents/config.ts`, `src/agents/foreground.ts`
- **A docs or SPEC gate that is failing** — `test/docs/`, `test/spec/`
- **Anything about leases or merges** — `packages/coordinator/bin/coordinator`, `test/coordinator/`

## Why it looks this way

An earlier reorganization grouped `scripts/` into `script/`, archived old SPEC workstreams, and split oversized source files into domain folders with thin facades. This pass finished the visible part: the loose test files at the root of `test/` moved into named topic folders, and this map was added. Paths that are hard-coded by build scripts or gates (`src/tui.tsx`, the root entry points, root docs) were deliberately left in place because moving them would break the published package or the checks.
