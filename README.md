# 🎯 goal-loop

[![Version](https://img.shields.io/github/v/tag/paumkim/goal-loop?label=version&color=blue)](https://github.com/paumkim/goal-loop/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Tests Passing](https://img.shields.io/badge/tests-passing-brightgreen.svg)](SPEC.md)
[![OpenCode v2](https://img.shields.io/badge/opencode-v2.0.29%2B-purple.svg)](https://opencode.ai)
[![Runtime: Bun](https://img.shields.io/badge/runtime-bun-black.svg)](https://bun.sh)
[![Documentation](https://img.shields.io/badge/docs-online-blue.svg)](https://paumkim.github.io/goal-loop/)

`/goal` loop plugin for OpenCode v2. After each turn an evaluator checks the finish line against fresh command output at the current git HEAD; `evaluator.verifyCommand` must exit 0 before `met`, and work must be committed.

![goal-loop in action](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-status.png)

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

`prompter` (bundled, no second project) picks the highest-severity task from `AUTONOMY.md` (P1 > P2 > P3 > unranked > P4, then file order), runs headless `/goal` in an isolated worktree, verifies, commits, and stops for review. It never merges or pushes. Agents can file tasks themselves with `prompter propose`: pipe a JSON array of `{key, objective, severity, source}` candidates, or use `--harvest` to promote open items from `docs/improvement-backlog.json`. Both are dry-run until `--apply` (default `--limit=12`, `0` for all), and a stable key prevents duplicate filing. A hand-written line can opt into the same ranking by appending `<!-- prompter-intake: key=local:<name> severity=P1 source=human -->` to it.

```sh
prompter init                 # create AUTONOMY.md + config
prompter propose --harvest    # dry-run: open ledger items as ranked backlog lines
prompter propose --harvest --apply   # write 12, deduped by key; --limit=0 for all
prompter tick                 # one unit, then stop for review
prompter review               # see branch + commit
prompter approve <id>         # prove the commit landed, mark done
prompter stop                 # kill switch
```

One task in review at a time; dollar/token/wall-clock caps and kill switches. Details: `src/prompter/`, `SPEC.md`.

## HUD & status

The footer shows `◎ loop · v2/5 ●○○○○ · active · 14m · 2 turns`: iteration/cap, state (`active`/`queued`/`waiting`), elapsed, turns.

![footer indicator](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-running.png)

`/goal` or `/loop` opens the full status modal: verdict reason and evidence, verifier output, iteration history.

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

Terminal update controls:

```sh
goal-loop update [--check]   # apply / report a newer plugin
goal-loop channel main|dev   # stable tag | latest dev commit (unstable)
goal-loop updates off|auto   # disable / enable checks
goal-loop status             # scope, config path, ref, channel, updates
```

Preferences live in the same config as the pin — `plugins[].options.update = { "channel": "main", "mode": "auto" }`. No sidecar file; a pin takes effect after restart. Config rewrites are backed up and atomic.

## How it works

![workflow](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-workflow.png)

1. Claims without fresh output at the current git HEAD are rejected as `not_met`.
2. `evaluator.verifyCommand` runs in bash; exit 0 is required, otherwise the verdict drops to `not_met` and the output tail feeds back to the agent.
3. Work must be committed to `commitBranch` (`dev` by default). In a coordinator repo: commit on `wt/<slug>`, `submit`, then `coordinator merge-next` with the lease `done`. `submit` alone is not completion evidence.
4. `/loop` queues the objective in `packages/loop`, dispatches it as the next worker turn, and closes after `maxLoops` completed goals. The queue file at `.term/loop/queue.jsonl` is the durable history.

![verifier gate](https://raw.githubusercontent.com/paumkim/goal-loop/main/docs/assets/goal-verifier.png)

## Configuration

```json
{
  "plugins": [{
    "package": "github:paumkim/goal-loop#v1.2.0",
    "options": {
      "evaluator": { "model": "opencode-go/deepseek-v4.1-flash", "verifyCommand": "bun run check" },
      "maxLoops": 5,
      "compactOnLoopIteration": true,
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
| `evaluator.model` | session model | Model for the opt-in `consensus: 2` second vote and `/loop` summarize/next-condition steps — the per-turn verdict always runs on the session's own model. `inherit` (aliases `session`/`parent`/`current`/`active`) follows the parent session's current model instead of a pinned one |
| `evaluator.mode` | `auto` | `session` / `independent` / `auto`, for `/loop` summarize/next-condition generation only; the opt-in `consensus: 2` second vote is governed by `consensus` and uses `evaluator.model` — the per-turn verdict is always the worker's native `evaluator` subagent child |
| `evaluator.maxTranscriptChars` | `20000` | Max transcript digest characters for evaluation |
| `evaluator.maxOutputTokens` | `4096` | Max token budget for evaluator verdict |
| `evaluator.timeoutMs` | `120000` | Evaluation call timeout in milliseconds |
| `evaluator.verifyCommand` | `""` | Command that must exit 0 before `met` is accepted (e.g. `bun run check`) |
| `evaluator.verifyTimeoutMs` | `600000` | Wall-clock budget in ms for verification command execution |
| `evaluator.verifyProfile` | `default` | Verification profile: `default` or `broad` |
| `evaluator.verifyConcurrency` | `2` | Max concurrent verification check commands |
| `evaluator.verifyChecks` | `[]` | Profile-aware verification matrix checks |
| `evaluator.consensus` | `1` | Consensus judges required: `1` or `2` (both must rule `met`) |
| `maxTurns` | `0` | Hard turn cap for plain goals (`0` = unlimited; /loop never pauses) |
| `stallTurns` | `0` | Turns without tool use before pausing plain goals (`0` = never) |
| `checkinMinutes` | `30` | Minutes before background check-in; `0` disables nudges |
| `maxIdleCheckins` | `3` | Max check-ins while background subagents/shells run |
| `maxRetries` | `3` | Max retries for transient errors (`0` = unlimited with backoff) |
| `maxConditionChars` | unlimited | Condition length cap (min 0) |
| `systemReminder` | `false` | Put the goal condition in the system prompt |
| `compactOnLoopIteration` | `true` | Request host compaction at each loop iteration boundary |
| `update.channel` | `main` | Plugin update channel: `main` (newest stable tag) or `dev` (latest dev commit, may break) |
| `update.mode` | `auto` | `auto` checks for updates on bare `/loop`; `off` disables checks entirely |
| `maxLoops` | `5` | Iteration cap for `/loop` |
| `maxLoopSummaryTokens` | `400` | Token budget for per-iteration loop summary |
| `learning.enabled` | `true` | Durable outcome journal logging enabled |
| `learning.path` | `.term/goal-loop/learnings.jsonl` | Path for durable learnings journal |
| `requireCommit` | `true` | Require git commit before goal counts as `met` |
| `commitBranch` | `dev` | Target branch for commits |
| `coordinator` | `auto` | Coordinator mode: `auto`, `true`, or `false` |

### Environment Variables

Many settings can be overridden via environment variables (the nested `update` group is option-only):

`OPENCODE_GOAL_MODEL`, `OPENCODE_GOAL_MAX_TURNS`, `OPENCODE_GOAL_CHECKIN_MINUTES`, `OPENCODE_GOAL_COMMIT_BRANCH`, `OPENCODE_GOAL_REQUIRE_COMMIT`, `OPENCODE_GOAL_COORDINATOR`, `OPENCODE_GOAL_COMPACT_ON_LOOP_ITERATION`, `OPENCODE_GOAL_MAX_LOOPS`, `OPENCODE_GOAL_MAX_LOOP_SUMMARY_TOKENS`, `OPENCODE_GOAL_MAX_RETRIES`, `OPENCODE_GOAL_VERIFY_COMMAND`, `OPENCODE_GOAL_VERIFY_TIMEOUT_MS`, `OPENCODE_GOAL_VERIFY_PROFILE`, `OPENCODE_GOAL_VERIFY_CONCURRENCY`, `OPENCODE_GOAL_LEARNING_LOG`, `OPENCODE_GOAL_LEARNING_LOG_PATH`, `OPENCODE_GOAL_MIRROR`, `OPENCODE_GOAL_LOG_FILE`, `OPENCODE_GOAL_PROBE`.

- `OPENCODE_GOAL_PROBE=1`: Read-only storage mode for scratch/probe instances to prevent mutating live records.
- `OPENCODE_GOAL_LOG_FILE=<path>`: Mirror all internal plugin log lines to a JSONL file.
- `OPENCODE_GOAL_MIRROR=0`: Disable owner-only temporary mirror file for TUI recovery.
- `OPENCODE_GOAL_LEARNING_LOG=0`: Disable durable outcome logging.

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
| Plugin, core, runtime, TUI and prompter | `src/`, `bin/`, `dist/` |
| `/goal` vs `/loop` command code | `src/plugin/goal/`, `src/plugin/goal-loop/`; `/loop` bridges to the queue loop in `packages/loop/src/` |
| Agent prompts and coordinator binary | `prompts/`, `packages/coordinator/` |
| Reorganization plan and phase order | `docs/reorganization-plan.md` |

## Documentation

[docs/](docs/) · [site](https://paumkim.github.io/goal-loop/): [install](https://paumkim.github.io/goal-loop/install.html) · [configuration](https://paumkim.github.io/goal-loop/config.html) · [architecture](https://paumkim.github.io/goal-loop/architecture.html) · [runtime](https://paumkim.github.io/goal-loop/runtime.html) · [coordinator](docs/parallel-work.md) · [fresh session checklist](https://paumkim.github.io/goal-loop/runtime.html#freshsession).

## Development

```sh
bun install
bun run check                            # typecheck + tests + freshness + invariant gates
bun run e2e <empty-dir> [provider/model]  # live run with private server
```

## License

MIT — [LICENSE](LICENSE). Derived from [opencode-goal](https://github.com/EL4CTEO/opencode-goal); maintained by paumkim.
