# 🎯 goal-loop

[![Version](https://img.shields.io/github/v/tag/paumkim/goal-loop?label=version&color=blue)](https://github.com/paumkim/goal-loop/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Tests Passing](https://img.shields.io/badge/tests-passing-brightgreen.svg)](SPEC.md)
[![OpenCode v2](https://img.shields.io/badge/opencode-v2.0.29%2B-purple.svg)](https://opencode.ai)
[![Runtime: Bun](https://img.shields.io/badge/runtime-bun-black.svg)](https://bun.sh)
[![Documentation](https://img.shields.io/badge/docs-online-blue.svg)](https://paumkim.github.io/goal-loop/)

`/goal` loop plugin for OpenCode v2. After each turn an evaluator checks the finish line against fresh command output at the current git HEAD; `evaluator.verifyCommand` must exit 0 before `met`, and work must be committed.

![The goal loop: you set a finish line, the worker runs a turn, the evaluator judges it, and a not-met verdict steers the exact gap back until fresh evidence proves the condition met](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-loop-flow.svg)

**What it does.** You give the agent a finish line instead of a task list. It works, shows its evidence, and an evaluator decides whether the condition really holds at the current commit. If not, the exact gap becomes the next turn's instruction. It stops when the work is proven, not when the agent sounds confident.

- **Evidence, not claims.** The verdict is judged from this turn's visible tool output at the current commit; narration and "should pass" are not evidence.
- **Verifier, not vibes.** `evaluator.verifyCommand` must exit 0 before `met` is accepted, and the output tail feeds back to the agent when it fails.
- **Committed, or it did not happen.** Finished work counts only once it is committed on the required branch. In a coordinator repo, the lease must also be merged and done.
- **Keeps going.** Rate limits and transient failures retry with backoff instead of pausing. A goal ends on a met or impossible verdict, an interrupt, a fatal provider error, an opt-in cap, exhausted retries, or clear; `/loop` is additionally bounded by `maxLoops`.

## Quickstart

```sh
curl -fsSL https://raw.githubusercontent.com/paumkim/goal-loop/main/install.sh | sh
```

Registers `github:paumkim/goal-loop#v1.2.0`, adds the `goal-loop` CLI to `~/.local/bin`, requires OpenCode ≥ 2.0.29. No npm account or build step.

Restart OpenCode and give the agent a verifiable finish line:

```text
/goal bun test passes with 0 failures and no test file is modified
```

`/loop <objective>` starts a bounded, queue-driven loop in `packages/loop`: the worker pulls queued goals, marks each done with a summary, and the loop closes at `maxLoops` (default 5). There is no judge that proposes the next goal, so the loop cannot snowball on a verdict.

## HUD & status

The footer shows `◎ goal active · 14m · 2 turns evaluated`: state (`active`/`paused`/`waiting`), elapsed, and evaluated turns.

![footer indicator](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-running.png)

`/goal` opens the full status modal: condition, status, verdict reason and evidence, and verifier output. Bare `/loop` opens it too when update checks are off (`update.mode: off`); with checks on, `/loop` starts an update check instead (see Commands).

![status modal](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-status.png)

## Commands

| Command | Action |
| --- | --- |
| `/goal <condition>` | Set the goal and start working |
| `/goal` | Status: condition, time, turns, spend, last reason |
| `/goal clear` | Clear the goal (`stop`/`off`/`reset`/`none`/`cancel` also work) |
| `/loop <objective>` | Start a bounded queue-driven loop toward the objective |
| `/loop` | Check GitHub for an update and repin the plugin; with `update.mode: off`, show loop status |
| `/loop clear` | Clear the goal (same aliases as `/goal clear`) |
| `loop start "<objective>" --parent <ses_id>` | Same loop from the CLI, optionally with `--max-loops N` |
| `/loop-<N> <objective>` | Raw directive: cap this run at `N` iterations (1–1000); `/loop=3` also works |

Terminal controls:

```sh
goal-loop update [--check]   # apply / report a newer plugin
goal-loop channel main|dev   # stable tag | latest dev commit (unstable)
goal-loop updates off|auto   # disable / enable checks
goal-loop status             # scope, config path, ref, channel, updates
goal-loop stop               # stop loading goal-loop in every agent CLI (marker, not uninstall)
goal-loop start              # remove the stop marker; loads again on the next agent start
goal-loop feedback "text"    # report friction with goal-loop from any project; drains into its backlog
```

Preferences live in the same config as the pin — `plugins[].options.update = { "channel": "main", "mode": "auto" }`. No sidecar file; a pin takes effect after restart. Config rewrites are backed up and atomic.

## How it works

1. Claims without fresh output at the current git HEAD are rejected as `not_met`.
2. `evaluator.verifyCommand` runs (a bash string, or an argv array with no shell); exit 0 is required, otherwise the verdict drops to `not_met` and the output tail feeds back to the agent.
3. Work must be committed to `commitBranch` (`dev` by default). In a coordinator repo: commit on `wt/<slug>`, `submit`, then `coordinator merge-next` with the lease `done`. `submit` alone is not completion evidence.
4. `/loop` queues the objective in `packages/loop`, dispatches it as the next worker turn, and closes after `maxLoops` completed goals. The queue file at `.goal-loop/loop/queue.jsonl` is the durable history.

![verifier gate](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-verifier.png)

## Hands-off mode

Type `work` to hand the session to the work cycle: it resets the context to a compact recap, runs one careful cycle (backlog, specs, tests, tree), and the plugin wakes it again after a full minute of complete idleness. When nothing safe is found, a belt of the project's own machine checks rotates one check per wake instead of idling. Type `stop` to disarm. A wake rotates away from a dead model on quota, credit or availability errors, and parks with one notice if nothing usable is left.

## Parallel work

Several agents can share one repo without stepping on each other. Each lease gets its own worktree and branch, work is submitted with a checked scope, and one FIFO merge gate runs the full check on the merged result before `dev` moves. The submitting agent runs `merge-next --wait` and stays with the landing.

![Parallel work: claim a lease, work in your own worktree, submit, wait in the FIFO queue, pass the merge gate, land on dev](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-loop-pipeline.svg)

The protocol is in [docs/parallel-work.md](docs/parallel-work.md); the binary is `packages/coordinator/`.

## Configuration

```json
{
  "plugins": [{
    "package": "github:paumkim/goal-loop#v1.2.0",
    "options": {
      "evaluator": { "model": "opencode-go/deepseek-v4.1-flash", "verifyCommand": "bun run check" },
      "maxLoops": 5,
      "requireCommit": true,
      "commitBranch": "dev"
    }
  }]
}
```

### Options Reference

Full reference table: see [docs/config.html](https://paumkim.github.io/goal-loop/config.html).

| Option | Default | Meaning |
| --- | --- | --- |
| `model` | — | Fallback model for `evaluator.model` |
| `evaluator.model` | session model | Model for the opt-in `consensus: 2` second vote — the per-turn verdict always runs on the session's own model via the native `evaluator` subagent child. `inherit` (aliases `session`/`parent`/`current`/`active`) follows the parent session's current model instead of a pinned one |
| `evaluator.mode` | `auto` | `session` / `independent` / `auto`; the per-turn verdict is always the worker's native `evaluator` subagent child, and the opt-in `consensus: 2` second vote is governed by `consensus` and uses `evaluator.model` |
| `evaluator.maxTranscriptChars` | `20000` | Max transcript digest characters for evaluation |
| `evaluator.maxOutputTokens` | `4096` | Max token budget for evaluator verdict |
| `evaluator.timeoutMs` | `0` | Per-generation wall-clock ceiling for judge generations; `0` (default) waits on the judge child's terminal event like a native agent session — only your interrupt ends the wait |
| `evaluator.verifyCommand` | `""` | Command that must exit 0 before `met` is accepted: a string (e.g. `bun run check`) runs via bash, an argv array (e.g. `["bun", "run", "check"]`) runs directly with no shell |
| `evaluator.verifyTimeoutMs` | `900000` | Silence window in ms for verification runs: killed only after this long with no output, so a long progressing run is never cut off; `0` disables |
| `evaluator.verifyProfile` | `default` | Verification profile: `default` or `broad` |
| `evaluator.verifyConcurrency` | `2` | Max concurrent verification check commands |
| `evaluator.verifyChecks` | `[]` | Profile-aware verification matrix checks |
| `evaluator.consensus` | `1` | Consensus judges required: `1` or `2` (both must rule `met`) |
| `maxTurns` | `0` | Hard turn cap (`0` = unlimited) |
| `stallTurns` | `0` | Turns without tool use before pausing plain goals (`0` = never) |
| `checkinMinutes` | `30` | Minutes before background check-in; `0` disables nudges |
| `maxIdleCheckins` | `3` | Max check-ins while background subagents/shells run |
| `maxRetries` | `3` | Max retries for transient errors (`0` = unlimited with backoff) |
| `maxConditionChars` | unlimited | Condition length cap (min 0) |
| `systemReminder` | `false` | Put the goal condition in the system prompt |
| `update.channel` | `main` | Plugin update channel: `main` (newest stable tag) or `dev` (latest dev commit, may break) |
| `update.mode` | `auto` | `auto` checks for updates on bare `/loop`; `off` disables checks entirely |
| `maxLoops` | `5` | Hard cap on completed goals in the `/loop` queue loop (default 5) |
| `workModels` | `[]` | Models the work-loop wake may auto-switch to (`provider/model` strings or `{providerID,id}` objects); `[]` = any catalog model. A model selected by hand always wins |
| `learning.enabled` | `true` | Durable outcome journal logging enabled |
| `learning.path` | `.goal-loop/learnings.jsonl` | Path for durable learnings journal |
| `requireCommit` | `true` | Require git commit before goal counts as `met` |
| `commitBranch` | `dev` | Target branch for commits |
| `coordinator` | `auto` | Coordinator mode: `auto`, `true`, or `false` |

### Environment Variables

Many settings can be overridden via environment variables (the nested `update` group is option-only):

`GOAL_LOOP_MODEL`, `GOAL_LOOP_MAX_TURNS`, `GOAL_LOOP_CHECKIN_MINUTES`, `GOAL_LOOP_COMMIT_BRANCH`, `GOAL_LOOP_REQUIRE_COMMIT`, `GOAL_LOOP_COORDINATOR`, `GOAL_LOOP_MAX_LOOPS`, `GOAL_LOOP_MAX_RETRIES`, `GOAL_LOOP_VERIFY_COMMAND`, `GOAL_LOOP_VERIFY_TIMEOUT_MS`, `GOAL_LOOP_VERIFY_PROFILE`, `GOAL_LOOP_VERIFY_CONCURRENCY`, `GOAL_LOOP_LEARNING_LOG`, `GOAL_LOOP_LEARNING_LOG_PATH`, `GOAL_LOOP_MIRROR`, `GOAL_LOOP_LOG_FILE`, `GOAL_LOOP_PROBE`, `GOAL_LOOP_ALLOW_PROTECTED_ROOT`, `GOAL_LOOP_NO_GIT_INIT`, `GOAL_LOOP_NO_WORKSPACE_UPDATE`.

- `GOAL_LOOP_PROBE=1`: Read-only storage mode for scratch/probe instances to prevent mutating live records.
- `GOAL_LOOP_ALLOW_PROTECTED_ROOT=1`: Allow the startup scaffold (and runtime writes) in the filesystem root, the home directory, or home's ancestors. Those roots are skipped by default so running from home leaves no `.goal-loop/` or workflow files behind.
- `GOAL_LOOP_NO_GIT_INIT=1`: Do not initialize a git repository (with its first commit and `dev` branch) when goal-loop starts in a folder that has none. The docs blueprint and coordinator workplace are still seeded; the repo waits for you to create it.
- `GOAL_LOOP_NO_WORKSPACE_UPDATE=1`: Keep the workspace files exactly as they are. goal-loop normally refreshes the scaffold files it generated (docs, skills, the AGENTS.md maintenance block) to the current templates when the plugin updates: unedited files are updated, user-edited files are kept, and a file from before the refresh manifest is backed up under `.goal-loop/scaffold-backup/` before it is replaced. This variable disables that refresh; missing files are still seeded.
- `GOAL_LOOP_LOG_FILE=<path>`: Mirror all internal plugin log lines to a JSONL file.
- `GOAL_LOOP_MIRROR=0`: Disable owner-only temporary mirror file for TUI recovery.
- `GOAL_LOOP_LEARNING_LOG=0`: Disable durable outcome logging.

## Repository map

| Concern | Home |
| --- | --- |
| Plain-language tour of every folder and file | [STRUCTURE.md](STRUCTURE.md) |
| Install, quickstart, commands, config reference | this file |
| Agent rules and coordinator protocol | `AGENTS.md`, `docs/parallel-work.md`, `docs/judge-flow.md` |
| Contribution, release and PR rules | [CONTRIBUTING.md](CONTRIBUTING.md), `RELEASE-CHECKLIST.md` |
| Acceptance spec and current behavior | `SPEC.md`; authority map in `specs/README.md`; history in `specs/archive/workstreams.md` |
| Docs index: site pages, runbooks, audits, assets | [docs/README.md](docs/README.md) |
| Gate, render, release and diagnostic scripts | `script/README.md` |
| Plugin, core, runtime and TUI | `src/`, `bin/`, `dist/` |
| Live structural code map + whole-file context packer | `packages/repo-map/` |
| `/goal` vs `/loop` command code | `src/plugin/goal/`, `src/plugin/goal-loop/`; `/loop` bridges to the queue loop in `packages/loop/src/` |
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
bun run e2e <empty-dir> [provider/model]  # live run with private server
```

## License

MIT — [LICENSE](LICENSE). Derived from [opencode-goal](https://github.com/EL4CTEO/opencode-goal); maintained by paumkim.
