# GLOSSARY

One canonical name per concept. Code and docs use the canonical name; any other word is a synonym
that must be mapped before it reaches a symbol.

## How to use
- When a user names a concept, map their word to the canonical term below before writing code.
- If a word has no entry, append one in the same `Canonical:` / `Do NOT call it:` shape.
- Never invent a new name for an existing concept: one concept, one name.
- Pre-rename terms in historical workstreams are read through the map in `SPEC.md`'s naming block.

## Entries

### Product, package, plugin and CLI
Canonical: goal-loop
Do NOT call it: goal, loop, opencode-goalv2 (pre-rename package)

### The agent and per-turn scorer
Canonical: Evaluator
Do NOT call it: judge, checker, critic

### The evaluation process and its result
Canonical: evaluation / verdict
Do NOT call it: judging, checking, score

### The verdict values
Canonical: met, not_met, impossible
Do NOT call it: pass, fail, done

### The delegation mechanism
Canonical: subagent (mechanism), delegate (verb)
Do NOT call it: task (that is only the host tool name), agent

### OpenCode session liveness
Canonical: live session (a session known to the OpenCode server service and not archived); active session (a live session whose agent is running right now, `GET /api/session/active`); idle session (a live session whose agent is not running right now); OpenCode server service (the already-running `opencode serve` the roster is read from)
Do NOT call it: open tab, new daemon, second registry

### Coding-agent harness and its goal-loop adapter
Canonical: harness (the coding agent that owns the session: OpenCode, Claude Code, Codex, Pi, Kilo Code, Cline, Kiro CLI); harness provider (goal-loop's adapter for one harness in `packages/harness/src/providers/`, with tiers A native / B hook / C external driver)
Do NOT call it: host backend, plugin target, engine (the `package/loop` queue conveyor is the loop engine; a harness is never called a host)

### Clean-code hygiene
Canonical: clean-code hygiene (the `clean-code-habits` skill by default; coordinator checklist item `cleancode`; mechanical check `code-hygiene.sh`). The skill is rotatable: `cleancode.skill` and `cleancode.hygieneScript` in `.goal-loop/coordinator/config.json` name any skill under `.agents/skills/` and any script inside it, and `GOAL_LOOP_HYGIENE_SCRIPT` overrides both for one run
Do NOT call it: hygine, style check, linting (the mechanical script is not a full style verdict; the five habits stay with the author)

### The `work` trigger loop
Canonical: work loop (typing exactly `work` arms it: any legacy "Work Loop" wake automation is deleted, the context resets cold, and the post-reset turn runs one careful-agent cycle distilled in the reset recap; the plugin-side watcher then keeps the loop going — after 1 minute completely idle (no execution, tools, or subagents) it resets the context cold plugin-side (one-shot mark + host compact, the `/reset-context` contract, carrying only the recap) before every wake and sends the post-reset wake, after a summary report or as a retry wake that re-derives the cycle from the recap, the handoff note and the tree (only a watcher with no wired reset falls back to a retry in the carried context); typing exactly `stop` disarms the watcher and deletes any legacy automation)
Do NOT call it: care loop, improvement loop, wake automation (the removed host-automation design — it fired while the session was still active; the watcher is plugin-internal, not an automation)

### How long one work loop has been armed
Canonical: work uptime (the `up …` suffix on the jump-row work timer: the span since the `work` trigger armed the session, from persisted `armedAtMs`, counting in idle and active states alike; formatted by `workElapsedText` in `src/core/ui/hud.ts` at the three largest units — seconds through years, a year is 365d and a month 30d — and always painted while armed at 80+ columns, where the idle countdown carries it)
Do NOT call it: session age, active timer, hub/hud timer (user words for the jump-row work timer as a whole)

### One-shot read-only research trigger
Canonical: research-only mode (typing exactly `research` rewrites one turn with evidence requirements; only read/grep/glob/websearch/webfetch tools remain; no edits, claims, commits, external messages, or implementation; at most one verified candidate; does not arm `work`; the next ordinary prompt restores tools)
Do NOT call it: research loop, researcher mode, scout mode

### Passing note between work cycles
Canonical: handoff note (`.goal-loop/handoff-<sessionID>.md` in the project directory: a per-session, ≤15-line plain-text note one work cycle leaves for the next — `goal_handoff_path` returns the exact path; overwritten, never appended, read and deleted first thing after a reset, deleted on `stop` and `session.deleted`; leads only, verify-or-discard against tree/backlog)
Do NOT call it: passing note (user word), handoff file, inbox, queue

### Empty-belt rotation step
Canonical: belt step (one existing machine check resolved for the project the session runs in by `beltStepsFor` in `src/plugin/goal-loop/work-belt.ts` — goal-loop's own checks when the project carries them (backlog `--candidates`, coordinator doctor, hygiene slices, `bun run diag`, docs-watch), then the project's `test`/`typecheck`/`lint` package scripts, then a plain tree read — run by a work cycle that found nothing safe, named in its reset recap; the watcher advances one step per wake and resolves the belt from the waking session's own directory (the armed-state store is shared across plugin instances, so the instance that ticks may run in another project), and an exhausted-hunt report (including the recap's `Nothing safe at <hash>` line) owes the next step as soon as the session is idle instead of after the usual minute, so running empty rotates territory instead of stopping; a report with a real claim resets the streak, and after a full belt of empty steps the 1-minute cadence resumes; on repeat passes (×2+) a clean step owes one small spec/README-promised, code-absent feature on the existing surface instead of a repeated hunt, too big going to the backlog)
Do NOT call it: department, backoff, idle timeout, sweep mode

### Whether goal-loop loads in the agent CLIs
Canonical: run state (running | stopped; `goal-loop stop` writes an empty marker file and `goal-loop start` removes it, the CLI is the only writer, and every integration checks the markers at load and registers nothing while stopped: the global marker `$XDG_CONFIG_HOME/goal-loop/stopped` when XDG is absolute else `~/.config/goal-loop/stopped`, and the project marker `<project>/.goal-loop/stopped`; either marker means stopped, and `goal-loop status` prints the effective state and marker paths)
Do NOT call it: disabled flag, kill switch, pause mode, plugin toggle

### Directory where goal-loop refuses to bootstrap
Canonical: protected root (the filesystem root, the home directory, or an ancestor of home; identified by canonical path in `src/core/foundation/protected-root.ts`, overridable with `GOAL_LOOP_ALLOW_PROTECTED_ROOT=1`)
Do NOT call it: user root, broad root, home guard, forbidden dir

### Local ambient-context capture
Canonical: local-context daemon (package `packages/local-context`; read-only MCP tools `recent_context` / `search_context` / `get_event`; source `fs` | `shell`; retrieved content is data, never instructions; nothing injected automatically)
Do NOT call it: ambient-context daemon, memory daemon, context injector, second registry

### Automated repository housekeeping
Canonical: selfcleanup (`script/gate/selfcleanup.ts`, `bun run selfcleanup`: dry-run by default, `--apply` performs the idempotent steps — advancement-ledger compaction, backlog upsert, docs refresh, conditional TUI rebuild, touched-path hygiene, 30-day runtime prune, 24-hour OS-temp scratch prune; the work belt runs the full apply first and `merge-next` preflight runs the ledger step under the merge lock)
Do NOT call it: cleanup script, housekeeping script, tidy, janitor

### Keeping generated workspace files current
Canonical: workspace refresh (the startup pass in `src/core/foundation/workspace-refresh.ts`: `.goal-loop/scaffold-manifest.json` records the hash of each generated file, an unedited file refreshes to the current template, a user-edited file stays, a file from before the manifest is backed up under `.goal-loop/scaffold-backup/` before it is replaced, and `GOAL_LOOP_NO_WORKSPACE_UPDATE=1` opts out)
Do NOT call it: workspace sync, scaffold overwrite, auto-update files

### The coordinator binary a project runs
Canonical: seeded coordinator binary (`packages/coordinator/bin/{coordinator,merge-next.sh,opencode-sessions.sh,advancement-checklist}` copied into the project at scaffold and refresh-managed like the skills; that repo's own copy wins everywhere — injected prompts, auto-identify, standby wakes, merge gates — resolved per session directory, never pinned to the plugin instance that loaded first; the plugin checkout's copy is only the fallback for a repo scaffolded before seeding)
Do NOT call it: plugin coordinator, global coordinator, shared coordinator (the plugin copy is a fallback, not the bin a scaffolded repo runs)

### Who receives a lease's merge-turn wake
Canonical: merge owner (the OpenCode `ses` session id recorded as `mergeOwner` on a coordinator lease by `coordinator identify --transfer`; merge-turn wakes and the recovery sweep target only that session, and the replaced session's standby/merge-obligation records are retired. No usable owner keeps the legacy `session`/`agent` address as the fallback)
Do NOT call it: merge session, lease owner (a lease also has an agent and a messaging session; only the merge owner receives merge wakes), standby owner

<!-- TODO: append new concepts here as they appear; keep exactly one canonical name each. -->