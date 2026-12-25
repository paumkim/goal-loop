# goal-loop

OpenCode v2 plugin for the work loop: `work` trigger, durable idle watcher, cold context resets, agent messaging, session reports and coordinator integration. OpenCode ships its own native `/goal` command; goal-loop does not register it. Bun + TypeScript strict. When docs disagree with code, the tree wins.

## Work-loop semantics (canonical)

- `work` (a prompt that is exactly that word) cold-resets the session with a bounded recap, runs one careful cycle and arms the durable idle watcher.
- After 1 minute of complete idleness the watcher wakes the session: a fresh cold cycle when the last one produced a summary report, a retry wake when it did not. An empty belt rotates one existing machine check per wake.
- `stop` is the TUI control word, intercepted before submit: it clears the draft and calls the stop RPC, which disarms the watcher and deletes legacy "Work Loop" leftovers and this session's handoff note, with no model turn. `research` is a one-turn read-only rewrite. Nested headless workers never arm.
- `/reset-context [recap]` drops the session's context in place (same session ID) with an optional recap capped at 10 lines / 900 chars.
- `/goal` is the host's native command now. The judge-driven goal runtime, evaluator, planner, store and their TUI surfaces were removed; `docs/judge-flow.md` is a retirement record, and workstream history in `SPEC.md` is retired history.

## Commands

- `bun install`
- `bun run check` — full gate (typecheck → shell syntax → tests → dist → compile → tui → docs → invariant → version pins → spec → wiring). The executable chain is `package.json`; the catalog is `script/README.md`. Must pass before landing.
- `bun test test/<folder>/<name>.test.ts` — one suite. `bun run test:quiet` runs the full suite with only failures and the summary.
- `bun run compile` — rebuild `dist/tui.js` after any `src/tui.tsx` change. Never edit `tui.ts` or `dist/`. (`bun run selfcleanup` runs it automatically when TUI sources changed.)
- `bun run selfcleanup` — the manual housekeeping, automated (dry-run report; `--apply` via the script): advancement-ledger compaction, backlog `--apply` upsert, docs refresh, TUI rebuild when changed, error-class hygiene on touched paths, 30-day runtime prune, 12-hour `opencode-tmp` direct-file prune in `/tmp/opencode` after a bounded open-file check, 24-hour OS-temp scratch prune. The work belt runs it first; `merge-next` preflight compacts the ledger under the merge lock.
- Start a new tab with the `tab_new` tool (`{ title, prompt? }`): one in-process host call, no CLI spawn, so it is instant. A user typing `@tab <task>` gets the same live tab without a model turn in their session: the TUI intercepts the prefix before submit (the `newTab` RPC) and the server prompt hook handles it on clients without that intercept; the task is queued in the new tab, which opens unfocused while the user stays in their session. `bun run tabs` stays the human roster/attach: one-screen roster of the open session tabs in this project (count, title, id, busy/idle, child agents). `bun run tabs new <title> [prompt]` creates and starts a new tab (new session); `bun run tabs open <id|title|#N> [prompt]` resumes an older tab with its context. Use these to find or open a tab instead of guessing session IDs.

## Layout

- `README.md` — "Repository map": the concern-to-directory index for the whole tree. `STRUCTURE.md` — the plain-language tour: what each folder is for and where to find things.
- `test/` — every test sits in a folder named after the part it checks (`core`, `runtime`, `plugin`, `tui`, `coordinator`, `docs`, `spec`, `script`, `release`, `rubric`, `agents`); no loose test files at the root.
- `CONTRIBUTING.md` — dev, release and PR rules.
- `specs/README.md` — authority map: which file owns each concern. `SPEC.md` is the live spec; `specs/archive/workstreams.md` is the historical archive. `bun script/diag/spec-anchors.ts index` prints each anchor's line range and first line, so read only the block you need.
- `docs/README.md` — index of site pages, runbooks and audits. `script/README.md` — catalog of `script/gate`, `script/release` and `script/diag` automation.
- `src/index.ts` — re-export entry; the wiring implementation is `src/plugin/setup.ts`.
- `src/plugin/goal-loop/` — the work loop (`work-watcher.ts`, `work-directive.ts`, `work-belt.ts`, `work-model.ts`, `idle-probe.ts`). `src/plugin/commands.ts` only registers and delegates; `src/plugin/commands/reset-context.ts` owns `/reset-context`. `src/core/parse/work.ts` is the trigger parser behind the `src/core/parse.ts` facade.
- `src/core/*` — pure (fs reads only). `src/runtime/*` — stateful: RPC contract/handlers, messaging, session reports, background tracking, compaction notices and ports.
- `src/tui.tsx` → `dist/tui.js`; `src/runtime/rpc.ts` — shared client contract.
- `bin/goal-loop.mjs` — CLI install/channel/update/status.
- Imports use `.ts` extensions; types via `import type`.

## Rules

- Never commit to `dev`/`main`. In coordinator repos: `claim` → worktree `wt/<slug>` → `coordinator land --wait` (submit → merge → status in one command), or the individual `submit` → `merge-next --wait` → `status`. Keep landing in one uninterrupted flow; do not end the turn after submit. Only `merge-next` lands on `dev`, after a trial merge + `bun run check`.
- Confirmed shared code/test semantic risk (`SEMANTIC-RISK`) blocks `merge-next`, even with `--force`; refactor the coupling or resolve affected leases, commit, and re-run. Never use forced scope changes to bypass it.
- Merge-lock safety is automatic: `claim` and `submit` print the live merge recommendation themselves, `submit` queues immediately during a live merge (replaying its full lease record over the merge state restore), and `merge-next --wait` self-enforces the lock. No parallel locks. You do not need to run `merge-status` first.
- `submit` means merge-ready, not merged. Done means `merge-next` succeeded for that lease. The submitting agent owns `merge-next` once its lease is next.
- Quick room check: `coordinator peers` prints a one-screen roster — live count split into active (claimed, being worked) and idle (submitted, queued), plus each agent's session, task scope and activity note. `claim`, `submit` and the plugin stamp the activity note automatically; use `coordinator heartbeat --note "..."` only to replace it with a more specific note.
- `status --json` can briefly hide a just-created lease during another agent's `merge-next`; don't re-claim. Derive SPEC workstream labels from the lease slug, not a guessed numeral.
- Changes under `src/core/` or `src/runtime/` require `SPEC.md` and a changelog update in the same change set: `docs/changelog.html`, or a per-slug note at `.goal-loop/changelog-pending/<slug>.md` that merge-next folds in. SPEC prose is append-only at per-slug anchors. `coordinator merge-next` auto-generates a factual `behavior-change: <slug>` note and ensures the per-slug SPEC anchor on the merged tree (`script/gate/docs-auto.ts` + `docs-watch.ts once`, committed on the scratch branch), so no hand editing is required; agent-authored notes (`.goal-loop/changelog-pending/<slug>.md`, `behavior-change`, SPEC prose) win. When the merged `SPEC.md` exceeds its 2,070-line cap, docs-auto also archives the oldest per-slug blocks to `specs/archive/workstreams.md` automatically — never rotate by hand; `spec-anchors ensure`/`append` do the same locally.
- Smallest change that solves the task; plain control flow over new abstractions; no drive-by edits. Report what changed and the passing test output.
- Performance flow (`CONVENTIONS.md` rule 7): favor the fastest, lightest shape that still meets the requirement — fast loading, rendering and running, no unbounded sync spawn/scan/walk on a per-request, per-tick or startup path, measure before and after, and keep the workspace organized so the speed is not wasted.
- Clean code before writing: in any coordinator claim/edit/review, read the configured clean-code skill (default `.agents/skills/clean-code-habits/SKILL.md`; `cleancode.skill` in `.goal-loop/coordinator/config.json` rotates it) before creating or changing code, apply its habits, and run its hygiene script (default `.agents/skills/clean-code-habits/scripts/code-hygiene.sh`; `cleancode.hygieneScript` or `GOAL_LOOP_HYGIENE_SCRIPT` rotates it) on touched source paths before submit. Keep style cleanups separate from behavior changes; this does not replace `bun run check` or the coordinator merge checks. (`bun run selfcleanup` now runs the hygiene script over touched paths automatically; the manual run above is the fallback for a rotated skill.)
- Judge on fresh evidence only — command output at current HEAD, not prior narration. Commit output must appear in the transcript.
- Probe servers set `GOAL_LOOP_PROBE=1` (read-only storage); verification runs in throwaway checkouts, never live `.goal-loop/`.
- Wake any session by id with `goal_msg_send({ to: X, text: ... })` — the plugin steers the wake into its running turn immediately, even if it is busy. Ack-only messages do not wake. The send result is the delivery receipt: when it says the wake was delivered, do not poll, resend, or expect an ack — recipients never send ack-only replies, and an agent-message turn ends with one short neutral line, never empty tool calls.
- A prompt that is exactly `work` owns a full careful cycle; the `stop` control word ends it. Do not hand-edit watcher state under `.goal-loop/` or plugin storage.

## Automation boundary

Enforced by code, not by memory:
- `bun run check` (called by CI and `merge-next`) gates typecheck, coordinator shell syntax, tests, dist sync, TUI load, docs freshness, SPEC/changelog alignment, release version pins, spec counts and wiring.
- `claim`/`submit` report merge state, `submit` queues during a live merge without waiting, both stamp `activityAt`/`activity`, and the plugin registers the session on claim (`identify`).
- Release pins come from `package.json`: `bun run release:prepare` rewrites them and `check:version` fails on drift.
- Housekeeping is `bun run selfcleanup` (`script/gate/selfcleanup.ts`): ledger compaction, backlog upsert, docs refresh, conditional TUI rebuild, touched-path hygiene, the 30-day runtime prune, the 12-hour `opencode-tmp` prune of direct regular files in `/tmp/opencode` (open files, symlinks, directories and other-user files preserved; unknown open-file checks skip), and the 24-hour OS-temp scratch prune — dry-run unless `--apply`. The work belt's first step runs the full apply; `merge-next` preflight runs only the ledger step, under the merge lock, best-effort. Unsafe-to-guess work stays manual by design: stale-lease release, cache clearing, preserved-work refs, and release pushes/tags.
- Script roles and gate membership are catalogued in `script/README.md`.

Agent intent is still required for: choosing the work, claiming a scope, writing the change, and running `coordinator land --wait` (or `coordinator merge-next --wait --target <slug>` followed by `coordinator status --json --all`). `merge-next --wait` holds the agent in place through agent-ahead and merge-lock waits; no merge-status pre-check and no agent message is needed.

## Where the detail lives

Full protocol: `SPEC.md`, `README.md` ("Repository map"), `specs/README.md` (authority map), `docs/parallel-work.md`, `docs/runtime.html`. Contributor and release rules: `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md`. Config options and env vars: `src/core/foundation/config.ts`. Install/config pages: `docs/install.html`, `docs/config.html`. Retired judge history: `docs/judge-flow.md`.

<!-- goal-loop:maintenance:start -->
## Maintenance scaffold (goal-loop)

Read these before changing behavior:
- `GLOSSARY.md` — canonical names; map the user's word to the canonical term and append new terms.
- `CONVENTIONS.md` — hard rules (no silent renames, new behavior = new file + export, one-way imports; performance flow: fastest, lightest shape that still meets the requirement); automation-first: a step done twice becomes a script, prefer machine checks to hand edits.
- `docs/adr/` — architecture decisions; start with `0001-vertical-slice-boundaries.md`.
- `IDEAS.md` — raw user ideas to triage into the spec or backlog.
- Check command: `bun run check`.
  - A linked worktree may not have the check script: `script/` is often gitignored, so only the
    main checkout carries it. Run the check from the main checkout when a worktree lacks it.
<!-- goal-loop:maintenance:end -->
