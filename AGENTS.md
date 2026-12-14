# goal-loop

`/goal` loop plugin for OpenCode v2. An evaluator judges the completion condition each turn until met. Bun + TypeScript strict. When docs disagree with code, the tree wins.

## Goal semantics (canonical)

`/goal` and `/loop` take different paths: `/goal` arms the evaluator-driven goal, while `/loop` starts the bounded queue loop in `packages/loop`. The judge contract for `/goal` is `docs/judge-flow.md`. Workstream B items 11–14 in `SPEC.md` are retired history, not current `/loop` behavior.

- `/goal <condition>` arms a single goal. The evaluator judges the condition each turn; the goal ends on `met` / `impossible`, `/goal clear`, or a fatal error.
- `/loop <objective>` starts a bounded queue loop in `packages/loop` through `startQueueLoop` (`src/plugin/goal-loop/queue-adapter.ts`): it resets `.goal-loop/loop/queue.jsonl`, queues the objective as goal 1 and dispatches it with `delivery: "queue"`. The worker marks each completed goal done with a short summary. There is no evaluator-proposed next condition; the loop closes at a hard `maxLoops` cap (default 5) or on clear. Both admission paths — the registered command and the raw `/loop[-N|=N]` prompt hook — take this path; neither arms a per-iteration goal.

## Commands

- `bun install`
- `bun run check` — full gate (typecheck → shell syntax → tests → dist → compile → tui → docs → invariant → version pins → spec → wiring). The executable chain is `package.json`; the catalog is `script/README.md`. Must pass before landing.
- `bun test test/<folder>/<name>.test.ts` — one suite. `bun run test:quiet` runs the full suite with only failures and the summary.
- `bun run compile` — rebuild `dist/tui.js` after any `src/tui.tsx` change. Never edit `tui.ts` or `dist/`. (`bun run selfcleanup` runs it automatically when TUI sources changed.)
- `bun run selfcleanup` — the manual housekeeping, automated (dry-run report; `--apply` via the script): advancement-ledger compaction, backlog `--apply` upsert, docs refresh, TUI rebuild when changed, error-class hygiene on touched paths, 30-day runtime prune, 24-hour OS-temp scratch prune. The work belt runs it first; `merge-next` preflight compacts the ledger under the merge lock.
- `bun run e2e <empty-dir> [provider/model]` — live server + model, ~10 min.
- Start a new tab with the `tab_new` tool (`{ title, prompt? }`): one in-process host call, no CLI spawn, so it is instant. `bun run tabs` stays the human roster/attach: one-screen roster of the open session tabs in this project (count, title, id, busy/idle, child agents). `bun run tabs new <title> [prompt]` creates and starts a new tab (new session); `bun run tabs open <id|title|#N> [prompt]` resumes an older tab with its context. Use these to find or open a tab instead of guessing session IDs.

## Layout

- `README.md` — "Repository map": the concern-to-directory index for the whole tree. `STRUCTURE.md` — the plain-language tour: what each folder is for and where to find things.
- `test/` — every test sits in a folder named after the part it checks (`core`, `runtime`, `plugin`, `tui`, `coordinator`, `docs`, `spec`, `script`, `release`, `rubric`); no loose test files at the root.
- `CONTRIBUTING.md` — dev, release and PR rules.
- `specs/README.md` — authority map: which file owns each concern. `SPEC.md` is the live spec; `specs/archive/workstreams.md` is the historical archive. `bun script/diag/spec-anchors.ts index` prints each anchor's line range and first line, so read only the block you need.
- `docs/README.md` — index of site pages, runbooks and audits. `script/README.md` — catalog of `script/gate`, `script/render`, `script/release` and `script/diag` automation.
- `src/index.ts` — re-export entry; the wiring implementation is `src/plugin/setup.ts`. `/loop <objective>` starts the queue loop in `packages/loop` through `src/plugin/goal-loop/queue-adapter.ts`.
- `src/plugin/goal/` and `src/plugin/goal-loop/` — one folder per command: edit the command you mean to change. `src/plugin/commands.ts` only registers and delegates; `src/plugin/commands/shared.ts` is the `/goal` arming kernel; `/loop` starts the queue loop instead. `src/core/parse/goal.ts` and `src/core/parse/loop.ts` are the two parsers behind the `src/core/parse.ts` facade.
- `src/core/*` — pure (fs reads only). `src/runtime/*` — stateful; `controller.ts` is the state machine.
- `src/tui.tsx` → `dist/tui.js`; `src/runtime/rpc.ts` — shared client contract.
- `bin/goal-loop.mjs` — CLI install/channel/update/status.
- Imports use `.ts` extensions; types via `import type`.

## Rules

- Never commit to `dev`/`main`. In coordinator repos: `claim` → worktree `wt/<slug>` → `coordinator land --wait` (submit → merge → status in one command), or the individual `submit` → `merge-next --wait` → `status`. Keep landing in one uninterrupted flow; do not end the turn after submit. Only `merge-next` lands on `dev`, after a trial merge + `bun run check`.
- Merge-lock safety is automatic: `claim` and `submit` print the live merge recommendation themselves, `submit` queues immediately during a live merge (replaying its full lease record over the merge state restore), and `merge-next --wait` self-enforces the lock. No parallel locks. You do not need to run `merge-status` first.
- `submit` means merge-ready, not merged. Done means `merge-next` succeeded for that lease. The submitting agent owns `merge-next` once its lease is next.
- Quick room check: `coordinator peers` prints a one-screen roster — live count split into active (claimed, being worked) and idle (submitted, queued), plus each agent's session, task scope and activity note. `claim`, `submit` and the plugin stamp the activity note automatically; use `coordinator heartbeat --note "..."` only to replace it with a more specific note.
- `status --json` can briefly hide a just-created lease during another agent's `merge-next`; don't re-claim. Derive SPEC workstream labels from the lease slug, not a guessed numeral.
- Changes under `src/core/` or `src/runtime/` require `SPEC.md` and a changelog update in the same change set: `docs/changelog.html`, or a per-slug note at `.goal-loop/changelog-pending/<slug>.md` that merge-next folds in. SPEC prose is append-only at per-slug anchors. `coordinator merge-next` auto-generates a factual `behavior-change: <slug>` note and ensures the per-slug SPEC anchor on the merged tree (`script/gate/docs-auto.ts` + `docs-watch.ts once`, committed on the scratch branch), so no hand editing is required; agent-authored notes (`.goal-loop/changelog-pending/<slug>.md`, `behavior-change`, SPEC prose) win. When the merged `SPEC.md` exceeds its 2,070-line cap, docs-auto also archives the oldest per-slug blocks to `specs/archive/workstreams.md` automatically — never rotate by hand; `spec-anchors ensure`/`append` do the same locally.
- Smallest change that solves the task; plain control flow over new abstractions; no drive-by edits. Report what changed and the passing test output.
- Clean code before writing: in any coordinator claim/edit/review, read the configured clean-code skill (default `.agents/skills/clean-code-habits/SKILL.md`; `cleancode.skill` in `.goal-loop/coordinator/config.json` rotates it) before creating or changing code, apply its habits, and run its hygiene script (default `.agents/skills/clean-code-habits/scripts/code-hygiene.sh`; `cleancode.hygieneScript` or `GOAL_LOOP_HYGIENE_SCRIPT` rotates it) on touched source paths before submit. Keep style cleanups separate from behavior changes; this does not replace `bun run check` or the coordinator merge checks. (`bun run selfcleanup` now runs the hygiene script over touched paths automatically; the manual run above is the fallback for a rotated skill.)
- Judge on fresh evidence only — command output at current HEAD, not prior narration. Commit output must appear in the transcript.
- Probe servers set `GOAL_LOOP_PROBE=1` (read-only storage); verification runs in throwaway checkouts, never live `.goal-loop/`.
- Wake any session by id with `goal_msg_send({ to: X, text: ... })` — the plugin steers the wake into its running turn immediately, even if it is busy. Ack-only messages do not wake.
- Vague conditions: first turn writes SPEC.md acceptance + verification, then builds, verifies, commits. Conditions mentioning opencode inject the `<opencode-cli>` guide; never rebuild the installed binary.

## Automation boundary

Enforced by code, not by memory:
- `bun run check` (called by CI and `merge-next`) gates typecheck, coordinator shell syntax, tests, dist sync, TUI load, docs freshness, SPEC/changelog alignment, release version pins, spec counts and wiring.
- `claim`/`submit` report merge state, `submit` queues during a live merge without waiting, both stamp `activityAt`/`activity`, and the plugin registers the session on claim (`identify`).
- Release pins come from `package.json`: `bun run release:prepare` rewrites them and `check:version` fails on drift.
- Housekeeping is `bun run selfcleanup` (`script/gate/selfcleanup.ts`): ledger compaction, backlog upsert, docs refresh, conditional TUI rebuild, touched-path hygiene, the 30-day runtime prune and the 24-hour OS-temp scratch prune — dry-run unless `--apply`. The work belt's first step runs the full apply; `merge-next` preflight runs only the ledger step, under the merge lock, best-effort. Unsafe-to-guess work stays manual by design: stale-lease release, cache clearing, preserved-work refs, and release pushes/tags.
- Script roles and gate membership are catalogued in `script/README.md`.

Agent intent is still required for: choosing the goal and its acceptance criteria, claiming a scope, writing the change, and running `coordinator land --wait` (or `coordinator merge-next --wait --target <slug>` followed by `coordinator status --json --all`). `merge-next --wait` holds the agent in place through agent-ahead and merge-lock waits; no `goal_standby`, no merge-status pre-check, and no agent message is needed.

## Where the detail lives

Full protocol: `SPEC.md`, `README.md` ("Repository map"), `specs/README.md` (authority map), `docs/parallel-work.md`, `docs/judge-flow.md`. Contributor and release rules: `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md`. Config options and env vars: `src/core/foundation/config.ts`. Install/config pages: `docs/install.html`, `docs/config.html`.

<!-- goal-loop:maintenance:start -->
## Maintenance scaffold (goal-loop)

Read these before changing behavior:
- `GLOSSARY.md` — canonical names; map the user's word to the canonical term and append new terms.
- `CONVENTIONS.md` — hard rules (no silent renames, new behavior = new file + export, one-way imports); automation-first: a step done twice becomes a script, prefer machine checks to hand edits.
- `docs/adr/` — architecture decisions; start with `0001-vertical-slice-boundaries.md`.
- Check command: `bun run check`.
<!-- goal-loop:maintenance:end -->
