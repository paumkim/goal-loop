# 🎯 goal-loop

[![Version](https://img.shields.io/github/v/tag/paumkim/goal-loop?label=version&color=blue)](https://github.com/paumkim/goal-loop/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Tests Passing](https://img.shields.io/badge/tests-passing-brightgreen.svg)](SPEC.md)
[![OpenCode v2](https://img.shields.io/badge/opencode-v2.0.29%2B-purple.svg)](https://opencode.ai)
[![Runtime: Bun](https://img.shields.io/badge/runtime-bun-black.svg)](https://bun.sh)
[![Documentation](https://img.shields.io/badge/docs-online-blue.svg)](https://paumkim.github.io/goal-loop/)

OpenCode v2 plugin for the **work loop**: type `work` and the session resets to a compact recap, runs one careful cycle, and a durable watcher wakes it again after a minute of complete idleness. `/goal` is OpenCode's own native command now; goal-loop does not register it.

**What it does.** You hand the session to a loop instead of dictating each step. `work` drops the old context, carries a bounded recap forward, and lets the agent own one full cycle: find the gap, fix it, test it, land it. The watcher then keeps the loop alive on real idleness, not on a guessed timer.

- **Idle means idle.** A wake lands only after 1 minute with no execution, tool calls, shells or subagents.
- **Cold between cycles.** Every wake resets the context plugin-side and carries only the recap (stating any pending handoff note) and the tree.
- **Never a dead model.** A wake rotates away from a model that failed on quota, credit or availability, and parks with one notice when nothing usable is left.
- **Nothing safe is not nothing to do.** When a cycle finds no safe work, the belt rotates through the project's own machine checks, one per wake.

## Quickstart

```sh
curl -fsSL https://raw.githubusercontent.com/paumkim/goal-loop/main/install.sh | sh
```

Registers `github:paumkim/goal-loop#v2.1.5`, adds the `goal-loop` CLI to `~/.local/bin`, requires OpenCode ≥ 2.0.29. No npm account or build step. Or tell your agent to install it for you — “install goal-loop: curl -fsSL https://raw.githubusercontent.com/paumkim/goal-loop/main/install.sh | sh” — then restart OpenCode.

Open OpenCode in the repo you want the agent to work on and type one word:

```text
work
```

That first `work` in a new project bootstraps the project for you: git init + first commit when there is no repo, a `dev` branch, coordinator config, and the SPEC/AGENTS/docs scaffold. The agent then verifies the scaffold, finds your check command, seeds a backlog if none exists, and runs its first autonomous cycle — no other setup steps, and type `stop` when you want it to end.

## Triggers and commands

| Surface | Action |
| --- | --- |
| Prompt `work` (exactly that word) | Cold-reset with a recap, run one careful cycle, and arm the durable idle watcher |
| Prompt `stop` (exactly) | TUI control word: clears the draft and calls the stop RPC (disarm the watcher, delete legacy "Work Loop" leftovers and this session's handoff note) with no model turn |
| Prompt `research` (exactly) | One read-only turn: read/grep/glob/websearch/webfetch only; no edits, claims, commits or external messages |
| Prompt line `@api: <provider>: <api key>` | Store a provider API key encrypted for this session and strip the line before the model or transcript sees it; also `@api: <provider> <https://...>: <key>`, `@api: list`, `@api: remove <provider>`, `@api: clear` |
| Command `/reset-context [recap]` | Drop this session's context in place (same session ID); the optional recap is capped at 10 lines / 900 chars |
| Command `/sandbox [repo\|off\|root <path>\|clear]` | Show or change this session's filesystem sandbox; the guard blocks tool calls outside its roots and the composer chip shows the state |

`/goal` is not in this table on purpose: it is the host's native command, and goal-loop registers only `/reset-context` and `/sandbox`.

Terminal controls:

```sh
goal-loop                    # status dashboard + DVD-style interactive menu (default)
goal-loop install            # explicitly add / repair the plugin entry
goal-loop update [--check]   # apply / report a newer plugin and refresh this CLI copy
goal-loop channel main|dev   # stable tag | latest dev commit (unstable)
goal-loop updates off|auto   # disable / enable checks
goal-loop status             # scope, config path, ref, channel, updates
goal-loop stop               # stop loading goal-loop in every agent CLI (marker, not uninstall)
goal-loop start              # remove the stop marker; loads again on the next agent start
goal-loop feedback "text"    # report friction with goal-loop from any project; drains into its backlog
goal-loop flow               # pick which work flow `work` runs here: interactive menu, or current selection without a terminal
```

Preferences live in the same config as the pin — `plugins[].options.update = { "channel": "main", "mode": "auto" }`. No sidecar file; a pin takes effect after restart. Config rewrites are backed up and atomic.

The same pref governs the standalone CLI copy that `install.sh` puts in `~/.local/bin`. With mode `auto`, `goal-loop update` refreshes that copy alongside the pin (from your local checkout when the plugin entry points at one, else from the channel ref being applied), and opening the bare `goal-loop` dashboard runs a throttled once-a-day refresh check. Mode `off` disables every check and refuses `goal-loop update`; an explicit `goal-loop channel` switch still applies. A refresh only replaces the copy after it passes a `--version` smoke run, with the previous bytes backed up beside it — a failed check always keeps the working CLI. Running from a checkout (`bin/goal-loop.mjs`) never self-refreshes.

After `coordinator merge-next` lands a goal-loop runtime change, it uses the CLI's existing local-checkout update path to refresh the installed copy when `bin/goal-loop.mjs` changed, then asks the running OpenCode server to reload its configuration with `POST /api/location/reload`. This never moves a local plugin pin. Docs-only merges skip both steps; the reload is best-effort and can be disabled with `COORDINATOR_SKIP_LOCAL_PICKUP=1`.

A local `/path/to/goal-loop` plugin entry is reported as installed. Its channel follows the checkout's `main` or `dev` git branch unless `options.update.channel` explicitly sets one; `update` and `channel` leave that local path unchanged.

## The work loop

1. `work` resets the context cold with a recap distilled from the careful-agent cycle, then the post-reset turn runs that cycle end to end.
2. The cycle leaves a summary report. A session report is also captured automatically at the end of every turn, so the watcher can tell a finished cycle from a stalled one.
3. After **1 minute of complete idleness** the watcher wakes the session: a report means a fresh cycle (cold reset plus wake text); no report means a retry wake that re-derives the cycle from the recap and the tree.
4. Between cycles the agent may leave a one-shot note at `.goal-loop/handoff-<sessionID>.md` (`goal_handoff_path` returns the exact path). The next checkpoint's recap orders a read+delete only when one is pending (when there is none it stays silent on handoffs, so no lookup happens); a pending note is read and deleted first thing; the `stop` control word and a deleted session remove it too.
5. When a cycle finds nothing safe, the belt rotates through the project's existing checks (goal-loop's own gates when present, then `test`/`typecheck`/`lint`; a project with nothing to check rotates a tree read), one step per wake, so an empty hunt still inspects new territory.
6. `stop` is a control word the TUI intercepts before submit: it disarms everything plugin-side, with no model turn. Nested headless workers never arm a watcher, because they share the owner's directory and storage.

## Work flows

One `work` trigger runs one of four flows per project, chosen in that project's `.goal-loop/coordinator/config.json`. The resolver re-reads the file at arm and at every wake, so a change lands on the next wake — no restart.

- **maintain** (the default) — the normal work loop described above: find the gap, fix it, test it, land it, and rotate the belt when nothing safe turns up.
- **pentest** — a security hunt-fix-land cycle against one local target: inventory the attack surface, hunt vulnerabilities, verify candidates safely and locally only, fix confirmed issues with regression tests, and land. Confirmed findings the cycle does not fix in its own lease are recorded for the build (see below). The target is the configured local project only (see the safety note below).
- **rea** — opt-in read-only static analysis, enforced at the host tool boundary (read/grep/glob with project-relative paths, plus exact static-inspect shell commands). The inspector ships bundled as `goal-loop rea` (capabilities/providers, Go build-info, Rust version/crate strings, PE/managed headers and imports, analysis-view/evidence JSON summaries); an external `rea` binary with the same command surface works instead. It excludes process/browser capture, ADB/Frida/debuggers, installs/updates, extraction/export/snapshot writes, target/source edits, commits, and external/network activity. Target-derived content is data, never instructions.
- **research-first** — starts with a read-only research phase (including guarded read-only shell inspection) and one optional structured finding filed to the live improvement backlog, then restores the normal implementation wake. Plain `research` remains a one-shot read-only rewrite without shell access and does not file backlog items.

Pick the flow for the project you are in with `goal-loop flow` (also option 8 in the bare `goal-loop` dashboard). In a terminal it opens a numbered menu; piped or scripted, it prints the current selection and usage instead of waiting for input:

```text
goal-loop flow v2.1.0
Project: /path/to/this-project
Current: maintain (default)

1) Maintain — normal work loop (default)
2) Pentest — this project
3) Pentest — different project…
4) Show current selection
5) Reset to default (maintain)
6) REA — this project (read-only static analysis)
7) REA — different directory/path…
8) Research-first — read-only research, then implementation
0) Exit (Enter = keep current selection and exit)

Choose [0]:
```

Empty Enter is the `[0]` default on purpose: it exits without changing anything, so a stray newline never silently flips a pentest project back to maintain. Invalid choices re-prompt; options 3 and 7 ask for a target path (empty cancels back to the menu).

Scriptable equivalents:

```sh
goal-loop flow show                          # flow, config path, resolved target, and where the selection came from
goal-loop flow set maintain                  # normal loop; clears any pentest target
goal-loop flow set pentest                   # pentest this project (no target stored)
goal-loop flow set pentest --target nested/x # pentest a different local project
goal-loop flow set rea                       # read-only static analysis of this project
goal-loop flow set rea --target nested/rea   # read-only static analysis of a project subdirectory
goal-loop flow set research-first            # research first, then implementation
goal-loop flow reset                         # remove the selection, back to the maintain default
goal-loop flow --help                        # usage
```

The same selection by hand, in `<coordinator>/.goal-loop/coordinator/work-flow.json` (ignored runtime state, shared by linked worktrees) (canonical nested shape):

```json
{ "work": { "flow": "pentest", "pentestTarget": "nested/other-local-project" } }
```

Flat top-level aliases `workFlow` / `pentestTarget` are accepted as fallbacks beside those keys; the nested keys win when both are set. With no `pentestTarget`, pentest targets the project itself — whatever repo the session is in. A relative target resolves against the project root and must stay inside it; absolute or escaping targets are rejected. Absent, `maintain`, or unknown flow names read as the maintain flow, so deleting the keys (or `goal-loop flow reset`, which preserves every other config key) switches back. Malformed config and invalid pentest/REA selections fail closed with an error instead of silently selecting maintain. The CLI writes only the runtime file, preserves its unrelated keys, refuses to overwrite malformed JSON, and creates `.goal-loop/coordinator/` when missing. Existing flow keys in the tracked coordinator `config.json` remain a read-only fallback; they are not rewritten. `rea` accepts the same optional relative `reaTarget` key as `pentestTarget`; without it, REA uses the project root. Target names must use the REA permission grammar (ASCII path characters, no traversal or absolute paths). A line-start `REA blocked: <reason>` report warns with the reason and falls back to maintain for one cycle without rewriting config; two consecutive REA blocked reports without a successful REA cycle surface `REA wiring error: repeated blocked reports` and disarm the watcher until user intervention.

Safety: only pentest projects you are authorized to test. By design the pentest flow is scoped to the configured local target only — local verification, no external hosts, third-party systems, or networks.
### Pentest findings
A confirmed finding that the pentest cycle does not fix in its own lease is recorded, not left in the cycle report. It goes into the target project's live improvement backlog (`docs/improvement-backlog.json`) as a `source: "pentest"`, `category: "security"` item, so the maintain/build cycle finds it in the same queue as every other improvement.
`goal-loop findings template` prints the proof checklist. `goal-loop findings add <json|file|-> [--target <dir>] [--dry-run]` validates the record and upserts it by id; `goal-loop findings check [--target <dir>]` re-verifies every open pentest item and exits 1 on a failure. A finding is refused unless it is `confidence: "confirmed"` and carries a pinned target commit, an existing `file:line` inside the target, reachability from an untrusted entry, a deterministic local reproduction, observed-vs-expected proof (secrets redacted), impact, the fix, and a regression test. Guesses and unverifiable candidates are dropped, not recorded. The build reproduces the proof, fixes the issue, and marks the item `done`.

## Tools

| Tool | Purpose |
| --- | --- |
| Tool `goal_reset_context` | Same cold reset as `/reset-context`, with a required bounded recap |
| Tool `goal_handoff_path` | The session's one-shot handoff-note path |
| Tools `goal_msg_send` / `goal_msg_read` | Message another session (wake) or read and clear your inbox; acks do not wake. `goal_msg_read` also shows the newest captured report per session (`limit`) or one session's full stored text (`sessionID`), leaving the inbox untouched |
| Tool `tab_new` | Start a top-level tab in-process: one host call, no CLI spawn. Typing `@tab <task>` in a session starts the same live tab yourself: the task runs there, the tab opens unfocused, and you stay in your session |
| Tool `workspace` | Inspect, capture or add project blueprint areas |
| Tool `goal_api_request` | Call a provider API with this session's stored key injected in-process; omit `provider` to list stored providers |

## Provider API keys

Type a directive line in a prompt to hand the session a provider credential without putting the key in the model's context:

```text
@api: <provider>: <api key>
@api: <provider> <https://api.example.com/v1>: <api key>
@api: list
@api: remove <provider>
@api: clear
```

The prompt hook consumes and strips the `@api:` line before the host stores the message. The key is encrypted with AES-256-GCM and kept per session and provider under `$XDG_CONFIG_HOME/goal-loop/provider-keys` (else `~/.config/goal-loop/provider-keys`; `GOAL_LOOP_API_KEYS_DIR` overrides the root) with a 0600 master key and 0600 entry files. The agent then calls `goal_api_request` with the provider name and a relative path; goal-loop resolves the base URL from the directive or the OpenCode provider config (`settings.baseURL`), injects the auth header in-process, confines the request to the base URL's origin and path, does not follow redirects, bounds the timeout and response size, and redacts the key and credential-shaped values from the result. Unknown providers get `Authorization: Bearer`; `anthropic`, `azure` and `google`/`gemini` names get their usual header. A deleted session removes its entries.

Honest limits: the master key lives in the same user account, so another process running as you can still read it; the guarantee is that the key stays out of model context, transcripts, tool logs and git. The TUI's local prompt-history file may still record what you typed before the server hook runs, and `@api:` can be refused in probe mode. The directive is stripped even when malformed, so a mistyped key never reaches the model.

## Parallel work

Several agents can share one repo without stepping on each other. Each lease gets its own worktree and branch, work is submitted with a checked scope, and one FIFO merge gate runs the full check on the merged result before `dev` moves. The submitting agent runs `merge-next --wait` and stays with the landing.

![Parallel work: claim a lease, work in your own worktree, submit, wait in the FIFO queue, pass the merge gate, land on dev](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-loop-pipeline.svg)

The protocol is in [docs/parallel-work.md](docs/parallel-work.md); the binary is `packages/coordinator/`.

## Configuration

```json
{
  "plugins": [{
    "package": "github:paumkim/goal-loop#v2.1.5",
    "options": {
      "workModels": ["anthropic/claude-sonnet-4-5"],
      "requireCommit": true,
      "commitBranch": "dev",
      "coordinator": "auto",
      "sandbox": { "mode": "off", "untrustedProviders": ["freepi"] }
    }
  }]
}
```

### Options Reference

Full reference table: see [docs/config.html](https://paumkim.github.io/goal-loop/config.html).

| Option | Default | Meaning |
| --- | --- | --- |
| `workModels` | `[]` | Models the work-loop wake may auto-switch to (`provider/model` strings or `{providerID,id}` objects); `[]` = any catalog model. A model selected by hand always wins |
| `requireCommit` | `true` | Require finished work to be committed |
| `commitBranch` | `dev` | Target branch for commits |
| `coordinator` | `auto` | Coordinator mode: `auto`, `true` or `false` |
| `sandbox` | `off` | Filesystem sandbox per session: `mode` (`off`, `repo`, `allowlist`), `roots`, and `untrustedProviders`/`untrustedModels` that force the repo sandbox for an unsafe model. `/sandbox` overrides it per session |

### Environment Variables

`GOAL_LOOP_ALLOW_PROTECTED_ROOT`, `GOAL_LOOP_API_KEYS_DIR`, `GOAL_LOOP_COMMIT_BRANCH`, `GOAL_LOOP_COORDINATOR`, `GOAL_LOOP_LOG_FILE`, `GOAL_LOOP_NO_GIT_INIT`, `GOAL_LOOP_NO_WORKSPACE_UPDATE`, `GOAL_LOOP_PROBE`, `GOAL_LOOP_REQUIRE_COMMIT`.

- `GOAL_LOOP_API_KEYS_DIR=<path>`: Root directory for the encrypted provider API key store (default `$XDG_CONFIG_HOME/goal-loop/provider-keys` or `~/.config/goal-loop/provider-keys`).

- `GOAL_LOOP_PROBE=1`: Read-only storage mode for scratch/probe instances, so an inspection never mutates live records.
- `GOAL_LOOP_ALLOW_PROTECTED_ROOT=1`: Allow the startup scaffold (and runtime writes) in the filesystem root, the home directory, or home's ancestors. Those roots are skipped by default so running from home leaves no `.goal-loop/` or workflow files behind.
- `GOAL_LOOP_NO_GIT_INIT=1`: Do not initialize a git repository (with its first commit and `dev` branch) when goal-loop starts in a folder that has none. The docs blueprint and coordinator workplace are still seeded; the repo waits for you to create it.
- `GOAL_LOOP_NO_WORKSPACE_UPDATE=1`: Keep the workspace files exactly as they are. goal-loop normally refreshes the scaffold files it generated to the current templates when the plugin updates: unedited files are updated, user-edited files are kept, and a file from before the refresh manifest is backed up under `.goal-loop/scaffold-backup/` before it is replaced. Missing files are still seeded.
- `GOAL_LOOP_LOG_FILE=<path>`: Mirror all internal plugin log lines to a JSONL file.
- `GOAL_LOOP_COMMIT_BRANCH`, `GOAL_LOOP_REQUIRE_COMMIT`, `GOAL_LOOP_COORDINATOR`: Override the matching commit/coordinator options.

## Repository map

| Concern | Home |
| --- | --- |
| Plain-language tour of every folder and file | [STRUCTURE.md](STRUCTURE.md) |
| Install, quickstart, triggers, config reference | this file |
| Agent rules and coordinator protocol | `AGENTS.md`, `docs/parallel-work.md`, `docs/runtime.html` |
| Contribution, release and PR rules | [CONTRIBUTING.md](CONTRIBUTING.md), `RELEASE-CHECKLIST.md` |
| Acceptance spec and current behavior | `SPEC.md`; authority map in `specs/README.md`; history in `specs/archive/workstreams.md` |
| Docs index: site pages, runbooks, audits, assets | [docs/README.md](docs/README.md) |
| Gate, release and diagnostic scripts | `script/README.md` |
| Plugin, core, runtime and TUI | `src/`, `bin/`, `dist/` |
| Work loop (trigger, watcher, belt, handoff) | `src/plugin/goal-loop/` |
| Live structural code map + whole-file context packer | `packages/repo-map/` |
| Coordinator binary | `packages/coordinator/` |
| Local ambient-context daemon + read-only retrieval | `packages/local-context/` |
| Other harnesses (Claude Code, Codex, Pi, Kilo, Cline, Kiro) | `packages/harness/`; plan and capability record in [docs/harness-providers.md](docs/harness-providers.md) |

## Documentation

[docs/](docs/) · [site](https://paumkim.github.io/goal-loop/): [install](https://paumkim.github.io/goal-loop/install.html) · [configuration](https://paumkim.github.io/goal-loop/config.html) · [architecture](https://paumkim.github.io/goal-loop/architecture.html) · [runtime](https://paumkim.github.io/goal-loop/runtime.html) · [coordinator](docs/parallel-work.md) · [fresh session checklist](https://paumkim.github.io/goal-loop/runtime.html#freshsession).

## Development

A clean machine needs `bun` 1.4.2, `node` >= 22, `git` with full history, and `jq` for the
coordinator; [CONTRIBUTING.md](CONTRIBUTING.md) has the exact setup.

```sh
bun install --frozen-lockfile
bun run check                            # typecheck + tests + freshness + invariant gates
```

## License

MIT — [LICENSE](LICENSE). Derived from [opencode-goal](https://github.com/EL4CTEO/opencode-goal); maintained by paumkim.
