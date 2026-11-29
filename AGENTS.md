# goal-loop

`/goal` loop plugin for OpenCode v2. An evaluator judges the completion condition each turn until met. Bun + TypeScript strict. When docs disagree with code, the tree wins.

## Goal semantics (canonical)

The two commands share one machine; read this once instead of re-deriving the distinction each session. Full contract: `SPEC.md` "Workstream B — `/goal-loop` acceptance criteria" (items 11–14) and `docs/judge-flow.md`.

- `/goal <condition>` arms a single goal. The evaluator judges the condition each turn; the goal ends on `met` / `impossible`, `/goal clear`, or a fatal error.
- `/goal-loop <objective>` arms that same goal with a post-`met` step: each achieved iteration is summarized, a dedicated **`loop-planner`** child proposes the next condition (one checkable line, or exactly `LOOP_COMPLETE`), and that condition arms immediately under the same `/goal` rules. The **evaluator never proposes the next goal** — it only judges. The loop ends on `maxLoops` (default 5), `LOOP_COMPLETE`, `impossible`, no new gap, or clear.

## Commands

- `bun install`
- `bun run check` — full gate (typecheck → shell syntax → tests → dist → compile → tui → docs → invariant → version pins → spec → wiring). The executable chain is `package.json`; the catalog is `script/README.md`. Must pass before landing.
- `bun test test/<name>.test.ts` — one suite.
- `bun run compile` — rebuild `dist/tui.js` after any `src/tui.tsx` change. Never edit `tui.ts` or `dist/`.
- `bun run e2e <empty-dir> [provider/model]` — live server + model, ~10 min.
- `bun run tabs` — one-screen roster of the open session tabs in this project (count, title, id, busy/idle, child agents). `bun run tabs new <title> [prompt]` creates and starts a new tab (new session); `bun run tabs open <id|title|#N> [prompt]` resumes an older tab with its context. Use this to find or open a tab instead of guessing session IDs.

## Layout

- `README.md` — "Repository map": the concern-to-directory index for the whole tree. `STRUCTURE.md` — the plain-language tour: what each folder is for and where to find things.
- `test/` — every test sits in a folder named after the part it checks (`core`, `runtime`, `plugin`, `prompter`, `tui`, `coordinator`, `docs`, `spec`, `script`, `release`, `rubric`); no loose test files at the root.
- `CONTRIBUTING.md` — dev, release and PR rules.
- `specs/README.md` — authority map: which file owns each concern. `SPEC.md` is the live spec; `specs/archive/workstreams.md` is the historical archive.
- `docs/README.md` — index of site pages, runbooks and audits. `script/README.md` — catalog of `script/gate`, `script/render`, `script/release` and `script/diag` automation.
- `src/index.ts` — re-export entry; the wiring implementation is `src/plugin/setup.ts`. `/goal-loop <objective>` arms summarized next iterations until `maxLoops` / `LOOP_COMPLETE` / no-progress.
- `src/plugin/goal/` and `src/plugin/goal-loop/` — one folder per command: edit the command you mean to change. `src/plugin/commands.ts` only registers and delegates; `src/plugin/commands/shared.ts` is the arming kernel both commands call. `src/core/parse/goal.ts` and `src/core/parse/loop.ts` are the two parsers behind the `src/core/parse.ts` facade.
- `src/core/*` — pure (fs reads only). `src/runtime/*` — stateful; `controller.ts` is the state machine.
- `src/tui.tsx` → `dist/tui.js`; `src/rpc.ts` — shared client contract.
- `bin/goal-loop.mjs` — CLI install/channel/update/status. `src/prompter/*` + `bin/prompter.mjs` — autonomous work loop.
- Imports use `.ts` extensions; types via `import type`.

## Rules

- Never commit to `dev`/`main`. In coordinator repos: `claim` → worktree `wt/<slug>` → `submit` → `merge-next`. Only `merge-next` lands on `dev`, after a trial merge + `bun run check`.
- Merge-lock safety is automatic: `claim` and `submit` print the live merge recommendation themselves, `submit` waits out a live merge, and `merge-next --wait` self-enforces the lock. No parallel locks. You do not need to run `merge-status` first.
- `submit` means merge-ready, not merged. Done means `merge-next` succeeded for that lease. The submitting agent owns `merge-next` once its lease is next.
- Quick room check: `coordinator peers` prints a one-screen roster — live count split into active (claimed, being worked) and idle (submitted, queued), plus each agent's session, task scope and activity note. `claim`, `submit` and the plugin stamp the activity note automatically; use `coordinator heartbeat --note "..."` only to replace it with a more specific note.
- `status --json` can briefly hide a just-created lease during another agent's `merge-next`; don't re-claim. Derive SPEC workstream labels from the lease slug, not a guessed numeral.
- Changes under `src/core/` or `src/runtime/` require `SPEC.md` and `docs/changelog.html` in the same change set. SPEC prose is append-only at per-slug anchors.
- Smallest change that solves the task; plain control flow over new abstractions; no drive-by edits. Report what changed and the passing test output.
- Judge on fresh evidence only — command output at current HEAD, not prior narration. Commit output must appear in the transcript.
- Probe servers set `OPENCODE_GOAL_PROBE=1` (read-only storage); verification runs in throwaway checkouts, never live `.term/`.
- Wake any session by id with `goal_msg_send({ to: X, text: ... })` — the plugin steers the wake into its running turn immediately, even if it is busy. Ack-only messages do not wake.
- Vague conditions: first turn writes SPEC.md acceptance + verification, then builds, verifies, commits. Conditions mentioning opencode inject the `<opencode-cli>` guide; never rebuild the installed binary.

## Automation boundary

Enforced by code, not by memory:
- `bun run check` (called by CI and `merge-next`) gates typecheck, coordinator shell syntax, tests, dist sync, TUI load, docs freshness, SPEC/changelog alignment, release version pins, spec counts and wiring.
- `claim`/`submit` report merge state, `submit` waits out a live merge, both stamp `activityAt`/`activity`, the plugin registers the session on claim (`identify`) and parks it on submit (`goal_standby`).
- Release pins come from `package.json`: `bun run release:prepare` rewrites them and `check:version` fails on drift.
- Script roles and gate membership are catalogued in `script/README.md`.

Agent intent is still required for: choosing the goal and its acceptance criteria, claiming a scope, writing the change, and running `coordinator merge-next --wait --target <slug>` on the wake.

## Where the detail lives

Full protocol: `SPEC.md`, `README.md` ("Repository map"), `specs/README.md` (authority map), `docs/parallel-work.md`, `docs/judge-flow.md`. Contributor and release rules: `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md`. Reorganization plan: `docs/reorganization-plan.md`. Config options and env vars: `src/core/config.ts`. Install/config pages: `docs/install.html`, `docs/config.html`.
