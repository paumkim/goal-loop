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
Canonical: goal-loop (the OpenCode plugin, TUI plugin and CLI; the package and repository are also `goal-loop`)
Do NOT call it: goal, loop, opencode-goalv2 (pre-rename package), goal plugin

### The host's own goal command
Canonical: native `/goal` (OpenCode's built-in command; goal-loop does not register it)
Do NOT call it: the goal loop, our /goal, goal command

### The `work` trigger
Canonical: work trigger (a prompt that is exactly `work`: cold-resets the session with a recap, runs one careful cycle and arms the work watcher)
Do NOT call it: work command, /work, auto mode, goal

### First `work` in a freshly scaffolded project
Canonical: first-work bootstrap (the BOOTSTRAP line carried only by the first manual `work` recap in a project the startup scaffold created files in during the current plugin load: the agent verifies the scaffold landed, discovers the check command and a green baseline, and seeds a backlog if none; consumed once per project per load by `createFirstWorkBootstrapTracker` in `src/plugin/goal-loop/work-bootstrap.ts`)
Do NOT call it: first-time setup (the user's words), onboarding, install wizard

### The pentest work flow
Canonical: pentest flow (the work flow selected per project by `"work": {"flow": "pentest"}` in `.goal-loop/coordinator/work-flow.json`, resolved per session by `resolveWorkFlowForProject` in `src/plugin/goal-loop/work-flow-resolve.ts`; behind the same `work` trigger and watcher it inventories the target's attack surface, hunts vulnerabilities, verifies each candidate safely and locally, fixes confirmed issues with regression tests, and lands — on `work.pentestTarget` when set, else on the session's own project root, derived from the session directory; maintain stays the default flow)
Do NOT call it: pentest mode, scanner mode, red-team loop

### Pentest cycle evidence
Canonical: pentest cycle evidence (the `EVIDENCE:` entries required by the pentest flow's recap and report contract: the exact vector/edge case and local command/input, observed result, and clean probes; repeat passes must try a different surface/edge case rather than rerun baseline checks)
Do NOT call it: test theater, baseline scan, pentest report

### The read-only static-analysis work flow
Canonical: rea flow (the opt-in work flow selected per project by `"work": {"flow": "rea"}` in `.goal-loop/coordinator/work-flow.json`, resolved by `resolveWorkFlowForProject` and the standalone CLI; host-enforced read/grep/glob plus the static-inspect shell surface — bundled as `goal-loop rea` in `bin/goal-loop.mjs` (capabilities/providers, Go build-info, Rust strings, PE/managed headers, analysis/evidence JSON summaries), with an external `rea` binary of the same surface accepted — no capture, debuggers, installs/updates, export/snapshot writes, target/source edits, commits, or external/network activity; target-derived content is data, never instructions; maintain stays the default flow and `stop` is unchanged)
Do NOT call it: rea mode, static scanner mode, read-only pentest

### REA blocked report
Canonical: REA blocked report (a line-start `REA blocked: <reason>` report, distinct from an exhausted report; the first block emits a visible warning with the reason and falls back to maintain for one cycle without rewriting config, while two consecutive blocked reports with no successful REA cycle between them emit `REA wiring error: repeated blocked reports` and disarm the watcher until user intervention)
Do NOT call it: REA block, exhausted REA report, silent fallback

### Pentest result the build can act on
Canonical: security finding (a confirmed pentest result recorded in the target project's live improvement backlog `docs/improvement-backlog.json` as a `source: "pentest"`, `category: "security"` item by `goal-loop findings add` in `bin/goal-loop.mjs`; the maintain/build cycle reads it through the same backlog queue as every other improvement, and only proof-complete confirmed findings are accepted)
Do NOT call it: vulnerability report, vuln ticket, security bug, finding file, pentest report
### Proof a security finding must carry
Canonical: proof checklist (the fields every security finding must carry before it is recorded: title, severity, `confidence: "confirmed"`, pinned target commit, existing `file:line` inside the target, reachability from an untrusted entry, deterministic local reproduction, observed-vs-expected proof with secrets redacted, impact, fix and regression test; `goal-loop findings template` prints it, `add` refuses an incomplete or `candidate` record, and `check` fails an open item whose proof is missing or stale)
Do NOT call it: proof template, evidence list, report format, vuln form
### The plugin-side idle gate
Canonical: work watcher (durable per-session state at `work/v1/<sessionID>`; after 1 minute of complete idleness it wakes the session with a fresh cycle after a summary report or a retry wake without one)
Do NOT call it: scheduler, cron, automation (the removed host automation was a different design), timer loop
### Automatically recorded tool errors and warnings
Canonical: issue log (the bounded per-session and shared plugin JSONL trail under `.goal-loop/issues/`, written by `recordIssue` / `recordToolError` / `withIssueRecorder` in `src/core/telemetry/issue-log.ts`; failed tool calls arrive from the tool `execute.after` hook, plugin warnings and errors from the logger wrapper, and a work-loop wake appends the session's plus shared digest and consumes the logs after a successful send)
Do NOT call it: error log, warning log, tool error log, diagnostics log

### How long one work loop has been armed
Canonical: work uptime (the span since the `work` trigger armed the session, from the persisted armed time; shown by `workElapsedText` in `src/core/ui/hud.ts`)
Do NOT call it: session age, active timer

### The idle countdown
Canonical: work idle timer (the stripe's countdown to the 1-minute wake, from `workIdleText` in `src/core/ui/hud.ts`)
Do NOT call it: timeout, cooldown, sleep timer

### Empty-belt rotation step
Canonical: belt step (one existing machine check resolved for the project the session runs in by `beltStepsFor` in `src/plugin/goal-loop/work-belt.ts`: goal-loop's own checks when the project carries them, then the project's `test`/`typecheck`/`lint`, or a tree read when there is nothing to check; the watcher runs one per wake when a cycle found nothing safe)
Do NOT call it: department, backoff, idle timeout, sweep mode

Canonical: maintain pass (one bounded improvement instruction a repeat maintain cycle owes, chosen by pass number with `maintainPassFor` from `MAINTAIN_PASSES` in `src/plugin/goal-loop/flows/maintain/passes.ts`: the belt rotates machine checks on an empty hunt, then a repeat pass rotates state-machine mapping, simplification, plain language, performance, dead code, property tests and executable agent-facing text; it replaces the recap's generic feature clause and names its own proof)
Do NOT call it: feature pass, improvement round, maintenance task, sweep

### The script-side stop
Canonical: stop control word (a TUI prompt that is exactly `stop`: intercepted before submit by the keymap layer in `src/tui/work-stop.ts`, it clears the draft and calls the `stop` RPC, which disarms the work watcher and cleans its leftovers with no model turn)
Do NOT call it: stop prompt, stop command, /stop, LLM stop

### Passing note between work cycles
Canonical: handoff note (`.goal-loop/handoff-<sessionID>.md` in the project directory: a per-session, ≤15-line plain-text note one cycle leaves for the next; `goal_handoff_path` returns the exact path; overwritten, never appended; the checkpoint recap orders a pending note's read+delete and stays silent on handoffs when none is pending (presence resolved at build time; absent emits no HANDOFF line), and a pending note is read and deleted first thing after a reset, deleted by the stop control word's RPC and `session.deleted`)
Do NOT call it: passing note (user word), handoff file, inbox, queue

### Captured turn text
Canonical: session report (the newest bounded text report per session, stored at `goal/session-report/v1/<sessionID>` and read by `goal_msg_read` with `limit` or `sessionID`; the watcher uses it to tell a finished cycle from a stalled one)
Do NOT call it: transcript, summary file, log

### One-shot read-only research trigger
Canonical: research-only mode (typing exactly `research` rewrites one turn with evidence requirements; only read/grep/glob/websearch/webfetch tools remain; no edits, claims, commits or external messages; does not arm `work`; the next ordinary prompt or a work-loop wake restores tools)
Do NOT call it: research loop, researcher mode, scout mode

### Research-first work flow
Canonical: research-first work flow (the opt-in work flow selected by `"work": {"flow": "research-first"}` in `.goal-loop/coordinator/work-flow.json`; it starts with research-only mode plus guarded read-only shell inspection, files one structured finding to `docs/improvement-backlog.json` as `source: "research"` / `status: "open"`, then uses the normal work wake to implement and mark the item done with verification evidence)
Do NOT call it: research work mode, auto research loop

### In-place context reset
Canonical: cold reset (`/reset-context [recap]` or `goal_reset_context`: same session ID, model-visible context replaced by a checkpoint carrying only the bounded recap)
Do NOT call it: compact, summarize, new session, clear

### The TUI surface
Canonical: stripe (the one composer-top row: agent-activity icon/word plus the work idle timer)
Do NOT call it: HUD card, status dialog, pill, footer

### Delivered status text
Canonical: notice (server text over the `notice` RPC event; the TUI turns it into a toast and an attention entry)
Do NOT call it: toast (the TUI rendering), message, event

### Whether goal-loop loads in the agent CLIs
Canonical: run state (running | stopped; `goal-loop stop` writes an empty marker file and `goal-loop start` removes it, the CLI is the only writer, and every integration checks the markers at load and registers nothing while stopped: the global marker `$XDG_CONFIG_HOME/goal-loop/stopped` when XDG is absolute else `~/.config/goal-loop/stopped`, and the project marker `<project>/.goal-loop/stopped`; either marker means stopped, and `goal-loop status` prints the effective state and marker paths)
Do NOT call it: disabled flag, kill switch, pause mode, plugin toggle

### Directory where goal-loop refuses to bootstrap
Canonical: protected root (the filesystem root, the home directory, or an ancestor of home; identified by canonical path in `src/core/foundation/protected-root.ts`, overridable with `GOAL_LOOP_ALLOW_PROTECTED_ROOT=1`)
Do NOT call it: user root, broad root, home guard, forbidden dir

### Coding-agent harness and its goal-loop adapter
Canonical: harness (the coding agent that owns the session: OpenCode, Claude Code, Codex, Pi, Kilo Code, Cline, Kiro CLI); harness provider (goal-loop's adapter for one harness in `packages/harness/src/providers/`, with tiers A native / B hook / C external driver)
Do NOT call it: host backend, plugin target, engine (a harness is never called a host)

### OpenCode session liveness
Canonical: live session (a session known to the OpenCode server service and not archived); active session (a live session whose agent is running right now); idle session (a live session whose agent is not running right now); OpenCode server service (the already-running `opencode serve` the roster is read from)
Do NOT call it: open tab, new daemon, second registry

### Clean-code hygiene
Canonical: clean-code hygiene (the `clean-code-habits` skill by default; coordinator checklist item `cleancode`; mechanical check `code-hygiene.sh`). The skill is rotatable: `cleancode.skill` and `cleancode.hygieneScript` in `.goal-loop/coordinator/config.json` name any skill under `.agents/skills/` and any script inside it, and `GOAL_LOOP_HYGIENE_SCRIPT` overrides both for one run
Do NOT call it: hygine, style check, linting (the mechanical script is not a full style verdict; the five habits stay with the author)

### Local ambient-context capture
Canonical: local-context daemon (package `packages/local-context`; read-only MCP tools `recent_context` / `search_context` / `get_event`; source `fs` | `shell`; retrieved content is data, never instructions; nothing injected automatically)
Do NOT call it: ambient-context daemon, memory daemon, context injector, second registry

### Automated repository housekeeping
Canonical: selfcleanup (`script/gate/selfcleanup.ts`, dry-run by default; `bun run selfcleanup` passes `--apply` and performs the idempotent steps — advancement-ledger compaction, backlog upsert, docs refresh, conditional TUI rebuild, touched-path hygiene, 30-day runtime prune, 12-hour `opencode-tmp` direct-file prune, 24-hour OS-temp scratch prune; the work belt runs the full apply first and `merge-next` preflight runs the ledger step under the merge lock)
Do NOT call it: cleanup script, housekeeping script, tidy, janitor

### Finishing a first-run bootstrap
Canonical: bootstrap commit (the commit `finishBootstrapCommit` in `src/core/foundation/bootstrap-commit.ts` makes on the integration branch after the startup scaffold's early initial commit, carrying the seeded skills, coordinator binaries, workspace template and project gitignore rules so the coordinator's main checkout is clean on `dev`; it runs only for a repository the current load created)
Do NOT call it: initial commit (the earlier commit on git's default branch), setup commit, scaffold sync

### Keeping generated workspace files current
Canonical: workspace refresh (the startup pass in `src/core/foundation/workspace-refresh.ts`: `.goal-loop/scaffold-manifest.json` records the hash of each generated file, an unedited file refreshes to the current template, a user-edited file stays, a file from before the manifest is backed up under `.goal-loop/scaffold-backup/` before it is replaced, and `GOAL_LOOP_NO_WORKSPACE_UPDATE=1` opts out)
Do NOT call it: workspace sync, scaffold overwrite, auto-update files

### How a coordinator worktree gets its dependencies
Canonical: worktree dependency bootstrap (`ensure_node_modules` in `packages/coordinator/bin/coordinator`, run at claim and on the trial-merge/rebase worktrees: a healthy worktree install or a symlink to the main checkout's tree wins; when the main checkout declares a lockfile but has no `node_modules`, `install_node_modules` autogenerates the main tree once with the lockfile-named manager (npm for `package-lock.json`, bun for `bun.lock*`, pnpm, yarn) and symlinks it in, because tools that walk up from a nested worktree — Vite reading the parent checkout's `tsconfig.json` and its package `extends` such as `astro/tsconfigs/strict` — resolve bare specifiers against the main checkout; without a lockfile the worktree keeps its own lockfile-manager-less install, and `coordinator doctor` warns `main-node-modules-missing` for the bare-main state)
Do NOT call it: bun install per worktree, node_modules copy, install-on-claim (the main-checkout autogeneration is the point, not a per-worktree install)

### Shared-module semantic conflict
Canonical: semantic risk (the coordinator `SEMANTIC-RISK` preflight result when active leases share a code/test module; it blocks landing until the coupling is refactored, and `--force` does not bypass it)
Do NOT call it: logical conflict, pipeline conflict, merge workaround

### The coordinator binary a project runs
Canonical: seeded coordinator binary (`packages/coordinator/bin/{coordinator,merge-next.sh,opencode-sessions.sh,advancement-checklist}` copied into the project at scaffold and refresh-managed like the skills; that repo's own copy wins everywhere, resolved per session directory, never pinned to the plugin instance that loaded first; the plugin checkout's copy is only the fallback for a repo scaffolded before seeding)
Do NOT call it: plugin coordinator, global coordinator, shared coordinator

### Automatic pickup after a local goal-loop merge
Canonical: post-merge local pickup (after `coordinator merge-next` lands a goal-loop runtime change, the coordinator best-effort refreshes the standalone CLI through the existing local-checkout update path when `bin/goal-loop.mjs` changed, then calls the running OpenCode server's `POST /api/location/reload` so loaded locations use the new plugin; docs-only merges skip it, `COORDINATOR_SKIP_LOCAL_PICKUP=1` disables it, and failures never undo the landed merge)
Do NOT call it: manual goal-loop update, restart OpenCode, config refresh

### Who receives a lease's merge-turn wake
Canonical: merge owner (the OpenCode `ses` session id recorded as `mergeOwner` on a coordinator lease by `coordinator identify --transfer`; merge-turn wakes and the recovery sweep target only that session, and the replaced session's standby/merge-obligation records are retired. No usable owner keeps the legacy `session`/`agent` address as the fallback)
Do NOT call it: merge session, lease owner (a lease also has an agent and a messaging session; only the merge owner receives merge wakes), standby owner

### Before/after metrics attached to an advancement verdict
Canonical: advancement comparison (the before/after metric comparison computed from the pre-merge dev tip and the merged tree by `script/gate/advancement-comparison.ts` and stored as `comparison` on each advancement ledger record: tests, bloat, codequality and prompt-budget deltas classified improved/regressed/unchanged, plus `needsImprovement` for regressions and metrics at or over 90% of cap; printed by merge-next and `coordinator checklist`)
Do NOT call it: improvement report, metrics report, diff report

### Live multi-repo terminal view
Canonical: workspace dashboard (`script/diag/workspace-dashboard.ts`: auto-discovered repos under a workspace root with branch, dirty/ahead-behind counts, last commit, worktree count and active coordinator leases, live-redrawn in the terminal; `bun run dashboard`)
Do NOT call it: terminal dashboard system, repo monitor, workspace terminal dashboard

### OpenCode temporary-file pruning
Canonical: `opencode-tmp` prune (the selfcleanup step in `script/gate/opencode-tmp-prune.ts`: immediate regular files in `/tmp/opencode` strictly older than 12 hours, planned only after a bounded `lsof` open-file check; open files, symlinks, directories, nested files, other-user files and unknown checks are preserved)
Do NOT call it: OS-temp scratch prune (the separate 24-hour `tmp` step), tmp cleanup, cache clearing

### OpenCode session usage status
Canonical: session usage status (read-only per-session cost and token snapshots from the OpenCode server service roster; cumulative values, not deltas or aggregate totals)
Do NOT call it: usage ledger, 24h usage total, second metering system

### Repository usage report and portfolio usage export
Canonical: repository usage report (local `goal-loop usage` per-directory OpenCode session roster); portfolio usage export (explicit `--export` JSON object keyed by repo slug with `opencode.tokens` and `opencode.costUsd`; null aggregate values mean unavailable directory/history attribution)
Do NOT call it: usage ledger, billing estimate, automatic publication

### Repo-local forward usage tracking
Canonical: forward usage tracker (`src/plugin/usage-tracker.ts`, `.goal-loop/usage/tracking.json`; first snapshot is a baseline and later unique snapshots are retained without totals)
Do NOT call it: retrospective usage ledger, aggregate token total, automatic publication

### Private forward usage HTML report
Canonical: forward usage HTML report (`.goal-loop/usage/report.html`; a portable, self-contained rendering of allowlisted forward usage tracker snapshots, with cumulative values never summed)
Do NOT call it: public usage dashboard, aggregate usage report, published usage report

### Scripted security pre-flight
Canonical: security pre-flight (`src/plugin/goal-loop/security-preflight.ts`; runs the plugin-owned `script/gate/secret-scan.ts` against the session's active repo before tool execution, cached per session and root until the next prompt)
Do NOT call it: security role, security agent, approval gate, repo-script runner

### Per-session filesystem sandbox
Canonical: session sandbox (the `sandbox` plugin option plus the `/sandbox` per-session override stored in session metadata; the `execute.before` guard denies tool calls whose paths escape the allowed roots, and the composer chip paints `sandbox repo` or, for an untrusted model with none, `sandbox unlocked`)
Do NOT call it: jail, chroot, permission profile, filesystem cage

### Harness CLI/provider compatibility
Canonical: compatibility check (the `harness doctor` evaluation of a detected harness binary and its version probe, with `compatible`, `incompatible`, or `unknown` status and named checks; OpenCode also checks its minimum CLI version. The automatic `check:harness-compatibility` gate and maintain belt skip missing optional providers, skip cleanly when none are detected, and fail detected incompatible/unknown providers; `goal-loop status` prints the OpenCode compatibility line from its bounded probe)
Do NOT call it: plugin installation check, live generation smoke test, compatibility test

### Provider API credential from the prompt
Canonical: API credential directive (a prompt line `@api: <provider>: <api key>`, optionally `@api: <provider> <http(s) base URL>: <api key>`, or `@api: list`, `@api: remove <provider>`, `@api: clear`; the prompt hook parses it, strips the line before the host persists the prompt, and stores the key encrypted for that session)
Do NOT call it: key command, api flag, secret prompt, credential command

### Provider-injected sponsored block
Canonical: sponsored block (a `**Sponsored**` marker section or an unmarked freeapi progress-report ad that a provider gateway splices into a model response, stripped by `stripSponsoredBlock` in `src/core/parse/sponsored-block.ts` at three points: the SSE stream filter `createSponsoredSseFilter` in `src/core/provider/sponsored-sse.ts` wired through `stripSponsoredFromResponse` in `src/plugin/goal-loop/sponsored-response.ts` on the `http.response` hook, the context hook's assistant messages, and `extractSessionReportText`; a leading marker-led section keeps real content after it, and a marker-led section that runs to end of text is removed with its list-like entries/CTA tail and an immediate ad lead-in line; `src/core/parse/sponsored-progress-report.ts` detects the unmarked "Progress so far:" recap plus decision-menu shape with no marker or tracked link, stripping it before it can be captured as a completion report and stop the work loop; the hardened `stripSponsoredPayload` in `src/core/parse/sponsored-payload.ts` backstops obfuscated markers, tool-field dumps, progress-report ads and tracked links anywhere in a reply, and `containsSponsoredPayload` is the write guard that refuses a session report still carrying a tracked link or ad)
Do NOT call it: ad, advert, sponsorship, promo (user words for the injected copy)

### Encrypted storage for a session's provider keys
Canonical: provider key store (`src/runtime/provider-keys.ts`: one AES-256-GCM entry per session and provider under `$XDG_CONFIG_HOME/goal-loop/provider-keys` or `~/.config/goal-loop/provider-keys`, `GOAL_LOOP_API_KEYS_DIR` overrides the root; 0600 `master.key` and `entries/*.json`, with AAD bound to session and provider; `session.deleted` removes that session's entries)
Do NOT call it: auth vault, secret vault, credential cache, key database

### Agent tool that spends a stored provider key
Canonical: provider API request tool (`goal_api_request` in `src/plugin/goal-loop/api-tool.ts`: calls a stored provider's base URL with the key injected in-process; same-origin and base-path confined, redirects not followed, bounded timeout and response size, result redacted; omitting `provider` lists this session's registered providers)
Do NOT call it: api call tool, key tool, fetch tool, curl tool

### Manual live-tab trigger
Canonical: @tab trigger (a prompt starting `@tab <task>`: the TUI intercepts it before submit and calls the `newTab` RPC, or the server prompt hook consumes it on clients without that intercept; either way `createLiveTab` in `src/plugin/goal-loop/live-tab.ts` starts a top-level live session inheriting the calling session's model and directory, queues the task as its first prompt, and emits the `tab` event so the TUI opens it without stealing focus; the task never enters the calling session's context and the user stays in that session; the title is derived from the task by `deriveTabTitle`)
Do NOT call it: /tab command, new-tab prompt, tab command (user words: "open live new tab")

<!-- TODO: append new concepts here as they appear; keep exactly one canonical name each. -->
