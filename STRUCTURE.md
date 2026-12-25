# Repository structure — the human map

Read this when you ask "where does this live?" or "what is this folder for?" It is written for people, not for tools. For the machine-checked authority map see [specs/README.md](specs/README.md).

## The top level, in one table

| Path | What it is | Open it when… |
| --- | --- | --- |
| `README.md` | The front door: what goal-loop is, install, triggers, tools, config | You are new here |
| `STRUCTURE.md` | This file: a plain-language tour of the tree | You cannot find something |
| `AGENTS.md` | Rules for humans and agents working in this repo | You are about to change code |
| `SPEC.md` | The live behavior spec and the acceptance record | You need to know what "done" means |
| `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md`, `MAINTAINER.md` | Dev, PR, release and maintenance rules | You are preparing a change or a release |
| `GLOSSARY.md`, `CONVENTIONS.md` | Canonical names, and the hard structural rules | You are naming or designing something |
| `DESIGN.md`, `design/` | The design identity card and token sheet | You are touching user-facing UI |
| `package.json`, `tsconfig.json` | Scripts, entry points and TypeScript strict settings | You want the command that runs a gate |
| `index.ts`, `tui.ts`, `rpc.ts` | Thin package entry points at the root, required by OpenCode and by npm `exports` | You are debugging plugin/TUI/RPC loading |
| `install.sh` | Installer for the CLI and the OpenCode plugin entry | You are setting goal-loop up somewhere |

## Source code — `src/`

Each folder owns one concern. A file's folder tells you its job before you open it.

| Folder | What lives there |
| --- | --- |
| `src/plugin/` | OpenCode plugin wiring: the composition root (`setup.ts`), prompt and tool hooks, command registration (`/reset-context` only), host adapters, and the work loop in `goal-loop/` |
| `src/core/` | Pure logic — parsing, config, prompts, coordinator helpers, telemetry, formatting, provider signals, errors, credential crypto/request shaping. Split into `foundation/`, `coordinator/`, `telemetry/`, `ui/`, `errors/`, `provider/`, `parse/`, `prompts/`, `credentials/`; see [src/core/README.md](src/core/README.md) and [src/core/provider/README.md](src/core/provider/README.md) |
| `src/runtime/` | Stateful pieces that outlive one call: the RPC contract and handlers, messaging, session reports, ports, run state, background tracking, event pump and compaction notices |
| `src/tui/` | The TUI plugin: the composer-top stripe, notice fan-out, RPC pumps, the activity reducer and render helpers |

Folders under `src/` carry no generated per-folder `README.md` indexes; the hand-written maps in `src/core/` and `src/core/provider/` are the entry points. Open the nearest README first; open a file second.

A few files stay at the root of `src/` on purpose: `src/index.ts` is the plugin re-export entry and `src/tui.tsx` is the build entry that `script/gate/build.ts` compiles into `dist/tui.js`. Moving either would break the published package, which is why they are exempt from the folder rule. The remaining root files are thin facades that keep published import paths stable.

## Tests — `test/`

Every test sits in a folder named after the part it checks. There are no loose test files at the root of `test/`.

| Folder | What it checks |
| --- | --- |
| `test/agents/` | Agent config and foreground wrapper behavior |
| `test/core/` | Pure helpers: config, formatting, parsing, evidence, names, env surface |
| `test/runtime/` | Stateful pieces: RPC handlers, messaging, reports, ports, run state, background work |
| `test/plugin/` | Plugin wiring, command registration, the work loop, hooks, setup |
| `test/tui/` | Rendered UI, stripe, notices, snapshots, dialogs that remain |
| `test/coordinator/` | Coordinator CLI: leases, worktrees, merges, messaging |
| `test/docs/` | Docs gates: coverage, line references, freshness, site links |
| `test/spec/` | SPEC gates: anchors, counts, role split, wording |
| `test/script/` | Gate and render scripts, dist freshness |
| `test/release/` | E2E, installer, CI, version pins, package integrity |
| `test/rubric/` | Rubric checks for the remaining rendering and coordinator surfaces |

## Everything else

| Path | What it is |
| --- | --- |
| `script/gate/` | Checks run by `bun run check` — build, docs, spec, wiring, version pins |
| `script/release/`, `script/diag/` | End-to-end harness and one-off diagnostics |
| `docs/` | Published site pages, runbooks (`parallel-work.md`, `harness-providers.md`), `adr/` decisions, `audits/`, `assets/`; see [docs/README.md](docs/README.md) |
| `specs/` | Authority map and archived workstream history |
| `packages/coordinator/` | The coordinator binary and its README |
| `packages/harness/` | Multi-harness providers: detection, headless generation, hook dialects, install plans, external driver, Pi extension; see `docs/harness-providers.md` |
| `packages/local-context/` | Local private ambient-context daemon + read-only retrieval tools; see `packages/local-context/README.md` |
| `packages/repo-map/` | Live structural index and whole-file context packer for coding agents; see `packages/repo-map/README.md` |
| `bin/` | Shipped CLI: `goal-loop` |
| `dist/` | Generated TUI bundle — never edit by hand |
| `.agents/` | Skills and agent configuration |
| `worktree/` | One worktree per coordinator lease; not source code |
| `.goal-loop/` | Runtime state and coordinator ledger; not source code |

## "Where do I change…?"

- **What `work` / `stop` / `research` do** — `src/plugin/goal-loop/work-directive.ts`
- **`@api:` provider credentials and the `goal_api_request` tool** — `src/plugin/goal-loop/api-directive.ts`, `src/plugin/goal-loop/api-tool.ts`, `src/runtime/provider-keys.ts`, `src/runtime/provider-api.ts`, `src/core/credentials/`
- **When the work loop wakes** — `src/plugin/goal-loop/work-watcher.ts`, `src/plugin/goal-loop/idle-probe.ts`
- **Which machine check rotates on an empty belt** — `src/plugin/goal-loop/work-belt.ts`
- **`/reset-context`** — `src/plugin/commands/reset-context.ts`
- **The RPC contract or TUI stripe** — `src/runtime/rpc.ts`, `src/tui/app.tsx`, `src/tui/mount.tsx`
- **Options, defaults or env overrides** — `src/core/foundation/config.ts`
- **A docs or SPEC gate that is failing** — `test/docs/`, `test/spec/`
- **Anything about leases or merges** — `packages/coordinator/bin/coordinator`, `test/coordinator/`

## Why it looks this way

An earlier reorganization grouped `scripts/` into `script/`, archived old SPEC workstreams, and split oversized source files into domain folders with thin facades. Since then the goal machinery itself was retired: the goal runtime and controller, evaluator, planner, store, goal agents, judging, goal prompts, goal mirror, goal HUD/status dialog/history, the goal RPC methods and the goal config options are gone. What is left is the work loop, cold resets, messaging, session reports, the coordinator integration and the small TUI stripe. Historical pages keep the old record; current pages describe only what still runs.
