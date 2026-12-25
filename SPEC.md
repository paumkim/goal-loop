# SPEC — current behavior of goal-loop
<!-- naming:start -->
**Canonical names.** The product, the package, the plugin and the CLI are `goal-loop`: `package.json` `name`
`goal-loop`, CLI `bin/goal-loop.mjs`, server plugin id `goal-loop`, TUI plugin id `goal-loop.tui`. The host is
OpenCode, which ships its own native `/goal` command, and the GitHub repository is `paumkim/goal-loop`, so the
install specifier is `github:paumkim/goal-loop#v<version>`.

**Pre-rename names are historical.** Every workstream before LXXVIII names the identity as it then was; that
text is kept verbatim and read through this map: `bin/opencode-goal.mjs` → `bin/goal-loop.mjs`; server plugin id
`opencode-goal` → `goal-loop`; TUI plugin id `opencode-goal.tui` → `goal-loop.tui`; mirror directory
`opencode-goal-mirror` → `goal-loop-mirror`; package `opencode-goalv2` → `goal-loop`; repository slug
`github:paumkim/opencode-goalv2` → `github:paumkim/goal-loop`.

**The pre-rename compatibility surface is gone.** The `opencode-goal` bin alias, the `opencode-goalv2`
package name (`PLUGIN_PACKAGE`), install/status/uninstall handling of the pre-rename GitHub slug, and the
`OPENCODE_GOAL_*` environment prefix are removed; environment configuration uses `GOAL_LOOP_*`. A config
still carrying an old specifier must be edited to `github:paumkim/goal-loop#v<version>` before `install`,
and an old environment variable is no longer read. `test/core/name-fields.test.ts` pins this declaration.

**Work-loop vocabulary (current).** The prompt that is exactly `work` is the work trigger; it owns one careful cycle and arms the work watcher. The watcher wakes the session after complete idleness; `stop` disarms it plugin-side over the `stop` RPC as the TUI control word, with no model turn. A `belt step` is one existing machine check from the project's own belt, run on an empty hunt. A `handoff note` is the one-shot per-session file the next cycle reads and deletes. A `session report` is the bounded turn text captured at turn end. The TUI is a composer-top `stripe`. `subagent` is the delegation mechanism, `delegate` the verb, `task` only the host tool name. `evaluator`, `judge`, `verdict`, `planner` and `consensus` are retired goal-era names: they appear only in historical workstreams and archived records.
<!-- naming:end -->

Status: current. goal-loop is an OpenCode v2 plugin for the work loop. A prompt that is exactly
`work` cold-resets the session with a bounded recap (the `goal_reset_context` contract: at most 10 lines /
900 chars) and runs one careful-agent cycle; it also arms a durable idle watcher. After 1 minute of complete
idleness (no execution, tool calls, shells or subagents) the watcher wakes the session: when the cycle produced a
summary report it resets cold again and sends the wake text, and when it produced none it sends a retry wake that
re-derives the cycle from the recap, the handoff note and the tree. On an empty belt the watcher rotates one
existing machine check per wake. Exactly `stop` in the TUI is a control word intercepted before submit: it clears the draft and calls the
`stop` RPC, which disarms the watcher and deletes legacy "Work Loop" leftovers and this session's
handoff note, with no model turn. `research` switches one turn to read-only tools. Nested headless workers
never arm.

The TUI is one composer-top stripe: the agent-activity icon and word, plus the work-loop idle timer
(and armed uptime), painted in the host's `session.composer.top` slot. Notices arrive as toasts and
attention entries, and a `tab` event opens that session's tab. There is no goal HUD card, status dialog
or history view.

Tools: `goal_reset_context`, `goal_handoff_path`, `goal_msg_send`, `goal_msg_read`,
`tab_new`, and the `workspace` tool. RPC: the `work` and `stop` methods on the
`GoalRpc` contract (id `goal`), plus the `notice` and `tab` events. Config survivors: `workModels`, `requireCommit`, `commitBranch`, `coordinator`.

Historical, not current: the retired goal HUD's breath wave (`◦ ○ ◎ ○`), waiting ring (`◯`), five fixed rows context menu (`copy condition`, `copy evaluator reason`, `copy dossier`, `save dossier file`, `clear goal`) and terminal pill (`● goal achieved · 12m · 4 turns`) no longer render; the stripe replaces them.

This file is the acceptance spec for the plugin as it ships today. The how and why live in README.md and
`docs/`; this file only states what must hold, so regressions are visible.

## Acceptance criteria

1. The plugin registers `/reset-context [recap]` and no `/goal` command: `/goal` is OpenCode's own native
   command (`src/plugin/commands.ts`, `src/plugin/commands/reset-context.ts`). The exact prompt `work`
   cold-resets the session with a bounded recap and runs one careful-agent cycle; `stop` is the TUI control
   word and `research` switches one turn to the read-only tool set
   (`src/plugin/goal-loop/work-directive.ts`, `src/plugin/host-hooks.ts`).
2. A work cycle wakes only after 1 minute of complete idleness. A turn that produced a session report
   wakes with a cold reset and fresh wake text; a turn that produced none wakes with a retry that
   re-derives the cycle from the recap and the tree, and an empty hunt rotates one existing machine check
   from the project's belt per wake (`src/plugin/goal-loop/work-watcher.ts`, `src/plugin/goal-loop/work-belt.ts`).
3. Finished work must be committed before it counts as done, inside a git repository, on branch `dev`
   by default; coordinator repositories use the `wt/<slug>` + submit flow. Outside a git repository the rule
   is off; `requireCommit: false` turns it off everywhere (`src/core/coordinator/git.ts`, `src/core/prompts/policy.ts`).
4. The startup scaffold is the plugin's git-mutating path: in a folder with no repository it initializes one
   by default, creates the initial commit (excluding `node_modules` and local env files), and creates the
   `dev` branch when needed. `GOAL_LOOP_NO_GIT_INIT=1` opts out and keeps the runtime-only scaffold; existing
   repositories and folders inside one are never re-initialized or committed. The commit rule reads `.git`,
   `HEAD`, `refs/heads/*` and `packed-refs` and directs the agent. Read-only git plumbing (`status`, `diff`,
   `cat-file`, `merge-base`, `verify-commit`) only feeds the change-risk notice and the TUI's evidence checks.
5. Work arms survive a restart: the durable `work/v1/<session>` record is hydrated at startup, and a
   corrupt record is reported once per session and shields only its own session from the deletion sweep
   (`src/plugin/goal-loop/work-record.ts`, `src/plugin/goal-loop/work-watcher.ts`).
6. Docs in `README.md`, `docs/*.html`, `AGENTS.md` and this file match the code. Every option, default, env
   var, NoticeKind and status value named there exists in `src/core/foundation/config.ts`, `src/core/foundation/types.ts` or
   `src/core/parse.ts`. `bun run check` passes.
7. The TUI is one composer-top stripe: the agent-activity icon and word plus the work-loop idle timer
   (and armed uptime) painted in the host's `session.composer.top` slot with `context.theme` tokens
   (no hardcoded RGBA, no custom borders). Notices arrive as host toasts and attention entries, and a
   `tab` event opens that session's tab; there is no goal HUD card, status dialog or history view
   (`src/tui.tsx`).

## Workstream A — detail dialog acceptance criteria

8. The `/goal` detail dialog keeps the host chrome (`ui.dialog.show`, xlarge, centered, Esc/ctrl+c
   dismissal owned by the host) and the header convention: bold title left, `esc` right, the 3-cell
   side padding (`paddingLeft={3} paddingRight={3}` on the host's `ClampedColumn`, `src/tui.tsx`), gap 1,
   bottom pad 1. The body is composed from theme tokens only (`text.base`,
   `text.muted`, `text.faint`, `text.feedback.*`); no hardcoded RGBA, no custom borders, no absolute
   positioning (`src/tui.tsx`).
9. The body renders from the live `GoalSnapshot` (not only the status notice text): status line
   (state · elapsed · turns), the condition wrapped, the evaluator/reason line when present, spend,
    A scrollable
   `scrollbox` (word wrap, visible scrollbar, `stickyScroll={false}`) handles long content; page keys,
   home/end and the scrollbar all work; the dialog never forks host behavior.
10. The footer keeps the goal's terminal acknowledgment (`● goal achieved · …`), deriving from the same
    snapshot fields as the normal indicator.

## Workstream B — `/loop` acceptance criteria

> Superseded by the queue-driven loop in `packages/loop`: `/loop <objective>` now calls
> `startQueueLoop` (`src/plugin/goal-loop/queue-adapter.ts`), which resets `.goal-loop/loop/queue.jsonl`,
> queues the objective as goal 1 and dispatches it with `delivery: "queue"`. The loop closes at a hard
> `maxLoops` cap and has no evaluator-proposed next condition, so the snowball verdict loop is gone.
> The raw `/loop[-N|=N]` prompt hook takes the same path; it no longer calls `arm()` either.
> Items 11–18 are preserved verbatim in `specs/archive/workstreams.md`; no judge-driven code remains.
> The CLI equivalent is `loop start "<objective>" --parent <ses_id> [--max-loops N]`.

## Out of scope

- New features beyond the behavior specified here. Any behavior change updates this file in the same commit.
- Per-iteration met toasts are info-level by default; if they prove noisy in the smoke run, suppress
  after N iterations in a follow-up (not silently changed).

## Verification

- First-arm HUD stays visible (`hud-stays-visible`, 2026-11-24): the transient snapshot from
  `controller.showPlanning` is live in the TUI cache but has no server record, so a re-pull in the
  planning window resolves `null` or a stale terminal record from a previous goal. `tui.tsx · put()`
  read that as the placeholder's live→terminal completion, armed the "loop complete" acknowledgment,
  released the HUD and dropped the pill before `arm()` landed. `core/types.ts` now owns the
  `planning-<sessionID>` id contract (shared with `controller.showPlanning`), `core/entries.ts`
  exports the pure `shouldKeepPlanningPlaceholder` guard, and `put()` keeps the live placeholder in
  cache until an authoritative live snapshot replaces it. A re-pull's reply is composed before it is
  delivered: one issued while the planner had no record can carry `null` or the previous goal's
  terminal snapshot and land *after* the arm event, when the cache no longer identifies the
  placeholder. `isStalePlanningPull` suppresses pull-sourced null/terminal answers for
  `PLANNING_PULL_GRACE_MS` (35s) after the placeholder was seen; `changed` events — including a user's
  `cleared` — are never suppressed, and a real completion re-converges on the next stale tick.
  A genuine live→terminal transition is untouched; the 45s acknowledgment still governs real
  completions. `test/entries.test.ts` pins the null / stale-terminal / real-arm / wrong-session /
  late-pull / grace-expiry cases; focused suites and full check green.

- Backtick-fence dedup (`dossier-fence-helper`, 2026-11-23): `inlineCode` and `fenceBlock` in
  `src/core/evidence/dossier.ts` each scanned the text for the longest backtick run to size their fence. Extracted
  one `longestBacktickRun(text, min)` helper (floor 0 for inline code, 2 for blocks) and kept the two
  wrappers' exact outputs. Extended `test/dossier.test.ts` with the no-backtick inline case and the
  short-run block case; no test block added, marker unchanged. Focused dossier suite and full check green.

- Review guard coverage (`review-guard-tests`, 2026-11-23): the review sweep owns the decision that a
  task really landed yet had zero tests. Added review-sweep tests with a real temp git repo pinning
  every refusal path (not-in-review, kill switch, missing/nonexistent commit, commit not on the base branch with
  the exact merge command, opt-in verify command failure) plus the approve/reject success records and the
  best-effort cleanup no-op. Also tightened `test/learning-log.test.ts` from a `summary || lesson` truthiness
  check to separate assertions on both fields. No production behavior changed; focused suites green, marker
  re-counted 2345 -> 2354, full check green.

- Journal crash-safety coverage (`journal-tests`, 2026-11-23): the journal reducer (`reduceJournal`
  via `loadState`) and the outcome recorder (`recordOutcome`) had no tests despite owning the append-only
  journal's torn-tail recovery and the `finishedAt` lifecycle. Added journal-state tests (missing file,
  last-record-wins, torn tail, malformed/schema-invalid lines, `byStatus`) and journal-apply tests
  (no finish time for `running`/`interrupted` before and after persistence, ISO finish time for terminal
  records, zero-valued optional fields preserved, empty strings omitted). Also replaced two truthy-only
  verification assertions in `test/verify.test.ts` with the exact `scopeDecision` and `nextAction` strings the
  controller emits. No production behavior changed; focused suites green, marker re-counted 2339 -> 2345,
  full check green.

- Dead echo wrapper removal (`dead-condition-echo-wrapper`, 2026-11-23): `conditionEchoMatches` in
  `src/core/judging/evaluator-agent.ts` was a two-line wrapper (`echoedCondition(body)` then `echoMatches`). A repo-wide
  sweep found only its definition, two exclusive tests and historical SPEC-workstreams notes — the production
  stale-condition guard calls `echoMatches` directly with an already-parsed echo, so the wrapper had no runtime
  consumer, config/dynamic entry point or docs listing. Removed it, exported the underlying `echoMatches` (already
  live in the verdict path) and re-pointed both exclusive tests to it as `echoedCondition(body)` + `echoMatches`,
  preserving the exact echo/paraphrase assertions and the cold/warm memo oracle instead of deleting coverage.
  Focused `core`/`commit-rule` suites green; full `bun run check` green after artifact regeneration, marker
  re-counted, no shipped file added or removed.
- Dead repro script removal (`dead-repro-loop-cap`, 2026-11-23): `script/repro-loop-cap.tsx` was a 161-line
  headless renderer that mounted the pill, HUD card and `/goal` dialog at loop caps 5, 50, 99, 100 and 1000.
  A repo-wide symbol/config/docs sweep found only its own header, a stale mention in `script/render/width-flag.ts`,
  a follow-up note in this file and a historical workstream entry — no `package.json` script, no test
  invocation, no import, no docs or dynamic entry point; `script/` is not in the published `files` list.
  Deleted it, refreshed the stale width-flag comment, and re-pointed its dialog-caption assertion to the
  underlying `barCaption(3, cap, 2)` in `test/history.test.ts` (the same `v3 of at most <cap>` string at all
  five caps) instead of dropping the coverage; the pill and pip-visual caps were already pinned on
  `pillModel` / `renderPips`. Focused `history`/`render-scripts` suites green; full `bun run check` green after
  artifact regeneration, marker re-counted, no shipped file added or removed.
- Dead export removal (`dead-subagent-prompt-prefix`, 2026-11-23): `SUBAGENT_PROMPT_PREFIX` in
  `src/core/judging/evaluator-agent.ts` had exactly five repo-wide hits — definition, one test import, one assertion
  that the constant equals its own literal, and two historical `SPEC-workstreams.md` notes. The only production
  consumer was dropped in the earlier `spawnEvaluator` rewrite (workstream at `SPEC-workstreams.md:9095`),
  leaving the export orphaned. Removed the constant, its import and the tautological assertion. No behavior,
  gate or generated file change; the evaluator agent test still pins every real contract. Focused
  `plugin`/`core`/`evaluator` suites green, full check green, marker unchanged (no `test()` block removed).
  Follow-ups recorded at the time (all now removed): `types.ts · NO_COMMIT` (zero production consumers but
  19 test fixture call sites), `prompts.ts · note()` / `TERMINAL_NOTE_TAG` (dispatch retired per workstream
  LXX, larger grammar-test scope). `outcome-telemetry.ts · summarizeLearningText`,
  `script/repro-loop-cap.tsx` and `evaluator-agent.ts · conditionEchoMatches` were later follow-ups and
  are also removed.

- Dead export removal (`dead-note-formatter-and-no-commit`, 2026-11-23): `note()` and `TERMINAL_NOTE_TAG` in
  `src/core/prompts.ts` had no production importer — note dispatch was retired in workstream LXX and the context
  hook matches the `<goal-note` / `<goal-note final>` literals directly — and `NO_COMMIT` in `src/core/foundation/types.ts`
  had zero production importers, only 19 prompt-assertion fixture call sites in `test/core.test.ts`. Removed all
  three exports; the grammar-history comment moved onto `isGoalNoteMessage`, `test/notes.test.ts` now builds
  local literal fixtures so every matcher case keeps its exact bytes, and `test/core.test.ts` defines its own
  `NO_COMMIT` fixture beside the existing `COMMIT` one. Dropped only the three tautological tests of the deleted
  formatter; marker re-counted 2342 -> 2339. No runtime behavior, gate or shipped file changed. Focused
  `notes`/`core` suites and full check green.

- Dead wrapper removal (`dead-summarize-learning-text`, 2026-11-23): `summarizeLearningText` in
  `src/core/telemetry/outcome-telemetry.ts` was a three-line convenience wrapper over
  `summarizeOutcomeTelemetry(parseLearningEntries(text))`. Repo-wide grep found only its definition, a test
  import and one end-to-end call; no production consumer, no docs listing, no dynamic or config entry point.
  Removed the export and re-pointed the end-to-end test to the exact underlying composition, preserving the
  same assertions and test count. `parseLearningEntries` and `summarizeOutcomeTelemetry` keep their own
  extensive independent coverage, so no gate was weakened. No behavior change; focused outcome-telemetry suite
  and full check green, marker unchanged.

- Max-retries doc truth (`maxretries-doc-truth`, 2026-11-23): `docs/runtime.html` alone still called
  `maxRetries` "retained for compatibility, no longer gates anything". The controller gates on it in two
  places (evaluator failures and transient execution failures), the config comment, `docs/config.html`,
  `README.md`, SPEC item 93 and two controller tests all describe it as active. The row now states the real
  cap semantics and cites both source files; the tied A-27 resolution is annotated as superseded. A stale
  SPEC reference to a nonexistent README section ("Running the loop safely") now points to the real headings.
  Documentation only, no behavior change, marker unchanged, focused controller/config suites and full check green.
- Compaction notice wording (`compaction-notice-wording`, 2026-11-23): the one host-unwilling warning read
  "compaction did not land; loop is running hot; consider /compact manually" — lowercase, semicolon
  fragments, and "running hot" implying escalation while the contract is a trickle. The message now states
  the real behavior in full sentences, and lives in one exported `COMPACT_MISS_NOTICE` constant that the four
  exact-text acceptance pins import instead of restating. No logic change; both doc quotes updated.
- Lease-first judge enforcement (`lease-first-judge-enforcement`, 2026-11-23): the coordinator judge rubric only
  flagged a direct commit on the target branch, so an agent that edited files there without claiming a lease could
  still collect a `met` verdict before it ever committed. A `Lease-first rule (coordinator)` now rides both judge
  prompt builders: a normal agent must show a `coordinator claim` plus a `wt/<slug>` branch ahead of its first
  edit, and direct-checkout edits without a prior claim are `not_met` with the work required to be redone inside a
  claimed worktree. Only the `coordinator` agent is exempt; direct-git repos never receive the rule. Focused
  `core`/`commit-rule`/`plugin` suites 250 pass / 0 fail; full `bun run check` green after artifact regeneration,
  marker re-counted, no shipped file added or removed.
- Coordinator claim on every activation (`coordinator-claim-always-on`, 2026-11-23): the claim-before-edit flow
  previously reached an agent only through the `/goal` kickoff directive and the config-gated system reminder —
  both require an armed goal. An agent active in a coordinator repo with no goal (or with the reminder off) could
  therefore edit on dev directly without ever seeing the lease/worktree rule. The context hook now injects the
  one shared `coordinatorFlow` on every worker model request in a coordinator repo, independent of goal state or
  config; judge and planner children are excluded because they never edit files. The system reminder no longer
  repeats the same block when a live goal turns it on. Focused `plugin`/`core`/`commit-rule` suites 249 pass /
  0 fail, with regressions pinning first-and-later activation, child exclusion, and the non-git no-op; full
  `bun run check` green after artifact regeneration, marker re-counted, no shipped file added or removed.
- Craft gap clearance (`craft-gap-clearance`, 2026-11-23): the README test badge still read 2228 against a
  2316-test marker; a user-facing loop-arm refusal exposed internal `Jaccard >= 0.6` thresholds; `shorten`
  in the driver duplicated `short` from `util.ts`; `isRecord` had three copies and
  `iterationList` five. All now use one shared home each. No behavior change: the 240-cell log truncation,
  the plain-object guard, and the `v1, v2` table cells are byte-identical; the refusal keeps its `no new gap`
  prefix. Stale SPEC claims about an "evidence-based" ended event and a 0.6 drop factor are annotated in
  place rather than rewritten. Focused core/loop suites and full check green, marker unchanged.
- Compaction landing docs (`compaction-landing-doc-truth`, 2026-11-23): `docs/runtime.html` described landing as
  "evidence-based" and introduced the arm-time path with an orphaned "Or a >= 10% drop" fragment, contradicting
  the shipped controller: `onCompactionLanded()` records an ended event unconditionally, and only the arm-time
  settle uses the 0.9 `BOUNDARY_DROP_FACTOR`. Rewritten as two explicit paths with the same "never silent" claim.
  Documentation content only, no behavior change, marker unchanged, focused compaction tests and full check green.
- HUD counter finite guard (`hud-counter-finite-guard`, 2026-11-23): a corrupt/non-finite legacy `turns`
  or `stall` counter painted `NaN`/`Infinity` in the pill and stall remedy. Both now route through the
  shared finite-or-zero clamp; the verdict trail stays authoritative and finite inputs are unchanged.
  Reproduced before/after; focused `tui-hud` suite 182 pass / 0 fail from `test/`; full check green,
  marker re-counted, no shipped file added or removed.
- `bun run check` — tsc, unit tests, compile (order: tsc first).
- Manual: `opencode plugin add github:paumkim/goal-loop#v<version>` (the current tag is pinned in README; specifier updated at the BA rename; the `@el4cteo/opencode-goal` form predates it), then `/goal bun test passes` in a scratch repo and
  watch the prompt footer indicator and `/goal` status output.
- Workstream A/B manual: tmux TUI smoke — `/loop <trivial objective>`, watch v1 achieve, the info
  toast, summary generation, v2 armed and worked, dialog shows iteration history, `/loop clear`
  stops it, restart restores loop state, caps pause correctly. Screenshot notes: see "Smoke notes" below.

## Smoke notes

Filled in after the manual smoke run (worktrees/wt-goal-loop), 2026-11-14.

Environment: headless PTY (term-driver) driving the real opencode v2.3.0 TUI against a scratch
repo, with the worktree plugin loaded from the user's global config (temporarily repointed,
restored afterwards). Model: 9router-go/TokenHarbor-Free; Antigravity-Free (the configured
default) was returning {bad_gateway ... "all combo models failed: no valid entries"} for the
entire smoke window, so the smoke used the user's 9router-go TokenHarbor-Free instead. Budget
and behaviour of the goal/loop machinery do not depend on the model.

Verified live:
- /loop arms v1 and, on met, arms vN+1 (v2 through v5 observed across runs).
- maxLoops cap fires: "Loop complete after 5 iterations" (WIDGET, DRAFT, SMOKE-DONE, DESIGN).
- LOOP_COMPLETE ends the loop cleanly: "Loop complete after 2 iterations" (REPRO) and after 1
  (COUNTER), with a final achieved toast. Generated goals were concrete, verifiable, and each
  inherited the loop objective.
- Restore on restart: SIGTERM, relaunch with -s, the loop resumes with turns/stall/checkins
  reset and loopIteration/loopHistory intact; completed sessions restore unchanged.
- /goal opens the detail dialog with the full loop state (iteration, objective, per-iteration
  history with verdicts and summaries), fallback text when no live record exists; esc closes;
  header and hint stay pinned with long content; long history scrolls inside the body.
- prompt.footer paints "◎ loop · vN · <state> · <elapsed> · <turns>" for a live loop.
- Coordinator flow runs from inside a loop (claim -> worktree -> submit -> merge-next -> dev),
  observed for REPRO (wt/repro-txt-ok), WATCH (wt/watch-txt-ok), Z3 and COUNTER loops.
- Per-iteration toasts (one info toast per met verdict) read fine live; not noisy at 2-7
  iterations. Kept: one info toast per iteration, one achieved toast at loop end.
- The detail dialog: host chrome (bold title left, esc right, 3-cell side padding, theme tokens,
  sticky scrollbox off, contentOptions.minHeight=0, clamped column) — verified with content
  taller than the viewport: header and hint pinned, scrollbox scrolls, no clipping.

Bugs found and fixed during the smoke:
- TUI plugin crashed at setup and never mounted ("TUI plugin error ... No renderer found";
  reported by /plugins). useTerminalDimensions() was called at setup scope, before the
  renderer exists; the host only exposes it inside rendered components. Fixed by moving the
  clamp into a small component rendered by the dialog (commit c7f643d), plus try/catch around
  all reactive closures and event handlers so one bad evaluation can never latch the host's
  plugin error boundary and silence the whole plugin. Verified: plugin mounts, footer paints,
  dialog opens, notices flow.
- /goal opened the detail dialog only when the TUI route matched the notice's sessionID;
  otherwise it silently did nothing. Now always opens for the notice's session.

Known issue (not introduced here, not fixable inside the plugin): the prompt.footer indicator
stops re-painting after the first loop arm — the ANSI stream shows only the frames from before
the first arm ("loop · v1 · active", "loop · v1 · checking"), while notice events keep arriving
and the /goal dialog (which re-fetches via RPC get) always shows live state. Plugin handlers
for the changed event are trivial and fire correctly on arm (the dialog proves the state path);
the staleness reproduces across hosts builds and sessions, including pre-change builds. Treat
prompt.footer as best-effort and the dialog/palette as the source of truth. Not addressed here;
the fix, if any, lives in the host event bridge.

Not verified: Antigravity-Free (provider outage). Docs lease: taken (no other holder); README
and docs/*.html updated for the new command only.
## Workstream C — dev rebuild and cleanup acceptance criteria

Interpretation of "next merged to dev rebuild the binary and clean up": after wt/loop-failure-modes
landed on dev (d86c03b), rebuild the shipped TUI bundle, verify the package layout, and consolidate the
repo state left by the merge.

16. `dist/tui.js` and `dist/tui.d.ts` are rebuilt from the current `src/tui.tsx` via `bun run compile`;
    after the rebuild and this commit, `git status --short` on this branch reports only tracked files that
    are meant to ship. If the rebuild is byte-identical, nothing is committed for dist/.
17. `npm pack --dry-run` (or `bun pm pack` equivalent) lists exactly the files `package.json` declares in
    `files` (index.ts, tui.ts, rpc.ts, src/, dist/, packages/coordinator/) and reports a reasonable tarball
    size; no build debris (e.g. logs, caches, .goal-loop/) leaks in.
18. The coordinator lease bookkeeping (`.goal-loop/coordinator/state.json`) carries the merge-next entry for
    goal-loop-failure-modes and is committed to dev, so the coordination bus on dev is not left dirty.
19. No stale state remains in the repo: `git worktree list` shows only the dev checkout, `git branch` shows
    only `dev` and `main`, and `worktree/` contains no `wt-*` directories.
20. `bun run check` passes on dev (tsc, tests, compile) with this branch merged.

Verification: `bun run compile` (byte-diff of dist/), `npm pack --dry-run`, `git worktree list`,
`git branch -a`, `git status --short`, `bun run check`, then coordinator submit + merge-next.

## Workstream D — CI and release hygiene acceptance criteria

Interpretation of "keep improving the current directory functionalities" for this iteration: the repo had no
continuous integration and its docs changelog/stamps had drifted behind `dev`. This workstream adds a CI gate,
folds the TUI load check into `bun run check`, and regenerates the docs metadata.

21. `.github/workflows/check.yml` exists and runs on push to `dev`/`main` and on pull requests:
    `bun install --frozen-lockfile`, `bun run check`, and an `npm pack --dry-run` smoke test. The workflow
    uses `oven-sh/setup-bun@v2` and has no secrets or network dependencies beyond package registries.
22. `bun run check` includes `check:tui` (`bun script/gate/tui-load-check.ts ./tui.ts`, loads `tui.ts` the way
    the OpenCode host does; fails if the default export is not a TUI plugin). `AGENTS.md`, `README.md` and
    this file state the composition; superseded by Workstream E, which appends `docs:check`.
23. `npm pack --dry-run` still lists exactly the `files` declared in `package.json` (32 files, ~65 kB as of 2026-11-15,
    i.e. including `src/runtime/rpc-handlers.ts`) with no `.github/`, `worktree/`, `.goal-loop/` or log debris in the tarball.

Verification: `bun install --frozen-lockfile`, `bun run check` (expect `ok: loaded TUI plugin "goal-loop.tui"`),
`npm pack --dry-run`, `git status --short`, then coordinator submit.

24. The commit policy never hands the agent a repo-relative coordinator bin: when
    `resolveCoordinatorBin` finds no absolute binary, `coordinatorFlow` injects an explicit
    "binary missing" instruction (work on `wt/<slug>`, report, manual merge) instead of the old
    `packages/coordinator/bin/coordinator` fallback, in both the auto-detected (json markers,
    no bin anywhere) and the forced `coordinator: true` paths (`src/core/coordinator/git.ts`,
    `src/core/prompts.ts`, `src/core/foundation/types.ts`).
25. The loop summary cap uses the documented formula in both places:
    `max(200, tokens) * 4` (`src/runtime/evaluator.ts` `cap()` now matches
    `src/runtime/controller.ts` and README/config docs; was `max(200, tokens * 4)`).
26. `packages/coordinator/bin/coordinator`: comma-separated `--paths` are whitespace-trimmed
    before overlap checks (`"src, docs"` now overlaps `docs`), the dead `_newp` read and the
    unreachable second empty-slug guard are gone, and an overlap failure prints one error naming
    the conflicting lease (not two).
27. `bun run check` passes and includes 15 new unit tests: `test/evaluator.test.ts`
    (session/independent evaluation, independent→session fallback, REPAIR retry, unreadable-verdict
    EvaluationError, pre-aborted signal unwinds `isEvaluating`, summary cap formula, nextGoal
    trim/cap) and `test/store.test.ts` (`loadLive` directory
    filtering, malformed records skipped, empty restore). 200 tests total, all green.
28. Docs line references point at the real definitions at the time of writing (`docs/config.html`: `prompts.ts`
    `coordinatorFlow` `:65`, `commitStatusSuffix` `:83`, `rubric` `:312`, `facts` `:337`,
    `git.ts:146`; `docs/index.html`: steer refs `src/runtime/controller/evaluation.ts:197`, `src/core/prompts/planner.ts:219`). References were
    re-synced against HEAD twice on 2026-11-16 (`docs/config.html`, `docs/architecture.html`,
    `docs/index.html`, `docs/core.html`, `docs/runtime.html`, `docs/install.html`): first for the
    line-ref sync pass, then after the loop re-arm guard landed `tokensOf`/`isNearDuplicate` near
    `CONTINUE_RETRY_MS` and the gate in the loop-advance path and shifted every later anchor (controller
    +16, after the loop-advance insertion +29 in total; prompts +6/+5/+2). The 2026-11-15 values
    (64/82/263/288, controller.ts line 461 at the time) are superseded and recorded in git history. The 2026-11-18 sync moved the steer anchor one line down (the `stripReasoningControl` import added at the top of prompts.ts shifted every later line by one); the same-day Workstream LXVI fix moved it one more (1121 to 1122), and Workstream LXVII's controller edits moved it to 1134. Note the caveat, discovered the hard way: `docs:check` verifies only page
    stamps and the changelog against git history; it does NOT verify that a `file.ts:LINE` reference
    points at the claimed symbol, so line refs can drift silently and must be re-checked by hand when
    source moves. The README coordinator section documents the `.gitignore` auto-append and the
    missing-binary behavior, and `docs/changelog.html` + page stamps are regenerated.

Verification (all run in the worktree): `bun install --frozen-lockfile`, `bun run check`
(expect 200 pass, `ok: loaded TUI plugin`), `npm pack --dry-run`, `bash -n
packages/coordinator/bin/coordinator`, overlap trim exercised end-to-end against a throwaway repo
(`claim --paths docs` against a lease with `"src, docs"` fails with a single error; a
non-overlapping claim succeeds), then coordinator submit.

## Workstream E — docs freshness gate acceptance criteria

Interpretation of the armed condition: docs stamps and the changelog had no automated guard, so they
drifted silently (iteration 1 committed stamps that already trailed the commit containing them). This
workstream adds a read-only gate.

29. `bun script/gate/docs-watch.ts check` (`bun run docs:check`) exits 0 when every `docs/*.html` page's
    `<span class="stamp">` equals the date of the newest non-merge commit touching that page, excluding
    mechanical `docs: refresh` commits, and `docs/changelog.html`'s table equals the regenerated rows
    (same exclusions). Otherwise it exits 1 and lists every stale page/table with the expected date.
    The check is read-only (never writes) and never requires network or repos beyond git itself.
30. `bun run check` is `tsc --noEmit && bun test && bun run compile && bun run check:tui && bun run docs:check`;
    CI (`.github/workflows/check.yml`) enforces it unchanged. `AGENTS.md`, `README.md` document the
    gate and the restamp workflow (`once`, then commit as `docs: refresh stamps and changelog`).
31. `test/docs-watch.test.ts` proves the gate end-to-end against a throwaway git repository: fresh state
    passes, a docs commit without a restamp fails with the stale page listed, `docs-watch.ts once` +
    refresh commit makes it pass again; `bash -n`-equivalent guarantees keep the script typed (it is TS run by bun).

Verification: `bun run docs:check` (pass on dev after the refresh commit), `bun test test/docs-watch.test.ts`,
`bun run check` green, docs regenerated, coordinator submit.

## Workstream F — tool-call counting regression acceptance criteria

Interpretation of "the loop is pausing": two loop iterations completed real work (hundreds of tool calls),
yet both loop history entries recorded `toolCalls: 0`, so the two-strike not-progress guard paused the
loop with "two consecutive iterations without tool use" after iteration 2 was met. Root cause: after a
plugin reload (e.g. triggered by a merge changing the plugin's watched files), `restore()` rebuilt the
goals map but never the per-session runtime, so `onToolCalled`/`onExecutionStarted` silently dropped every
tool event until the first `session.execution.succeeded` lazily created one.

32. `onToolCalled` and `onExecutionStarted` lazy-create the per-session runtime whenever a goal exists for
    the session (`this.runtime(sessionID)`), so tool events before the first execution-end are always
    counted; `restore()` creates one up front for every restored live record. Tool events for sessions
    with no goal still no-op.
33. Regression test `test/loop.test.ts` "a restored loop counts tool calls before the first execution-end":
    arms a loop, disposes, restores from the same storage, runs an execution with 5 tool calls, and asserts
    the loop history entry records `toolCalls: 5`. All 205 tests pass.

Verification: `bun test` (205 pass), `bun run check`, coordinator submit + merge-next.

## Workstream G — merge-next gates on the merged result

Interpretation of the armed condition: `merge-next` ran `bun run check` on dev's pre-merge HEAD, so a
branch whose merge is the fix for the very staleness the gate detects (e.g. a docs freshness refresh)
was blocked by the state it repairs — a deadlock that forced a manual unblock (2026-11-15).

34. `packages/coordinator/bin/coordinator merge-next` trial-merges the candidate `wt/<slug>` branch into
    `dev` on a throwaway `merge-check-<slug>-<epoch>-<pid>` branch (created from `dev` and checked out), runs
    `bun run check` on that merged result, and only then moves `dev` onto it via `merge --ff-only`.
    A failing merged result aborts with `dev` untouched (no merge commit, no lease marked done).
    Scratch branches from interrupted runs are pruned best-effort on every run.
35. The main checkout must be clean for the merge, with the coordinator's own
    `.goal-loop/coordinator/state.json` exempt (claim/submit leave it dirty by design).
    A tracked, non-exempt modification aborts the merge before any branch is created. The exempt dirt
    is stashed to `.goal-loop/coordinator/.state-stash.*` for the duration of the trial merge and restored
    afterwards (or by the exit trap on failure), so a wt branch that records only `.goal-loop/coordinator/state.json`
    lease bookkeeping merges cleanly through the gate, and the submitted lease record survives any
    outcome of the merge (restored before the lease is flipped `done`, or by the trap on failure).
36. `test/coordinator.test.ts` proves the paths in a throwaway git repo: a merge that is the fix
    for the gate succeeds and lands (lease `done`); a merged result that fails the check aborts with
    `dev` and the lease untouched; a normal green merge lands; a dirty (non-exempt) main checkout is
    refused; a branch recording only `.goal-loop/coordinator/state.json` bookkeeping merges cleanly and the
    submitted lease record survives (success path flips it `done`; the failing path keeps it
    `submitted`), with no `.state-stash.*` files left behind. Scratch branches are cleaned up on failure.
37. `AGENTS.md`, `docs/install.html` and this file document the merged-result gate and the cleanliness
    exemption; `bun run check` stays green (205+ tests, docs freshness passes).

Verification: `bun test test/coordinator.test.ts` (5 tests), `bun run check` green, coordinator
submit + merge-next (this branch merges through the new gate), then commit state.json to dev.

## Workstream H — RPC read-through for restored goals acceptance criteria

Interpretation of the armed condition: after a plugin reload the goal RPC answered with `goal: null`
(and `list` with `goals: []`) even though an active record existed in plugin storage. `restore()` only
runs at plugin setup and only for the instance's own directory, so a reloaded or differently-scoped
instance served the RPC from an empty in-memory map.

38. `GoalStore.load(sessionID)` reads one record (undefined when missing/malformed; a malformed value is reported once per session through onError, a missing one never). `GoalController`
    factors its restore body into `adoptRestored` (used by the bulk `restore()` only), which adopts one
    live record from storage with the same reset semantics (fresh `startedAt`/`turns`/`stall`/`retries`/
    `checkins`, fresh baseline, in-memory record created). Adoption normalizes in memory only — since
    Workstream HH it performs no durable write. For RPC reads the controller serves a read-only peek
    instead: `peekSnapshot(sessionID)` serves the in-memory record when present, otherwise reads
    storage fresh (terminal records included) and returns null for missing or foreign-directory records;
    `peekList()` merges stored live records with in-memory ones (the in-memory copy wins per sessionID).
    The peek never adopts and never writes.
39. The RPC handlers answer from the peek: `goal.get` spends then `peekSnapshot`, `goal.list` calls
    `peekList` — no adoption, no storage write. A live goal is never reported as missing while a live
    record exists in plugin storage or in memory; see Workstream HH.
40. Tests prove it: `test/store.test.ts` "GoalStore.load" (missing/malformed/valid),
    `test/loop.test.ts` "RPC read-through after a reload" (peekSnapshot serves a stored live record
    with an empty map without adopting it; terminal records serve as stored truth; missing/foreign
    records yield null; peekList serves stored live records and omits terminal ones; `restore()` keeps
    its bulk-adopt semantics). All 214 tests pass.

Verification: `bun run check` green (214 pass, `docs freshness check passed`), coordinator submit +
merge-next, then commit state.json to dev.

## Workstream I — `/api/rpc/goal/get` never returns a 500 acceptance criteria

Interpretation of the armed condition: the TUI received an HTTP 500 from `POST /api/rpc/goal/get`
(2026-11-15T06:29:51) for a session whose record existed but had just been resumed. The RPC handlers
assemble `snapshot(sessionID, spend)` from inputs that could transiently disagree (missing sessionID,
storage failures, mid-restore state); any throw escaped the plugin as an unhandled error.

41. The RPC handlers are built by `createRpcHandlers` (`src/runtime/rpc-handlers.ts`) for the five
    `GoalRpc` methods: `get`, `list`, `status`, `work` and `clear`. Malformed or missing input keeps
    the benign fallback (`get` → `{ goal: null }`, `work` → `{ work: null }`, `status` → `{}`,
    `clear` → `{ cleared: false }`), but a failed read (`get` peek, `list`, `work` status) rejects
    after warning: null/[] are proved-absent answers clients act on, so failure must not fake them.
42. Malformed or missing inputs never throw: `undefined`, `null`, `{}`, empty/non-string `sessionID`
    all return `{ goal: null }` at the handler layer. Two layers reject before the handler ever runs,
    both verified live on 2026-11-15: the RPC schema (`sessionInput`, `additionalProperties: false`)
    answers `rpc.invalid_input` (`Missing key at ["sessionID"]`, `Expected string`, `Expected object`,
    `Expected never` for extra props) and a non-JSON body answers `InvalidRequestError` — all
    structured 400s, never a 500. `test/rpc-handlers.test.ts` proves the handler layer plus
    double-failure paths (spend throws AND peekSnapshot throws; peekList explodes;
    status explodes; clear explodes) and the `GoalRpc` output shape. `src/index.ts` registers
    exactly these handlers.
43. `bun run check` stays green (228 tests) and dev is green after merge.

Verification: `bun test test/rpc-handlers.test.ts` (9 tests), `bun run check`, coordinator submit +
merge-next, then commit state.json to dev. Note: plugin RPC calls are directory-scoped — the
`/api/rpc/<rpcID>/<method>` endpoint requires the `location[directory]=<abs path>` query parameter
(deepObject style), e.g.

    curl -g -u opencode:$OPENCODE_PASSWORD -H 'Content-Type: application/json' \
      -X POST 'http://127.0.0.1:<port>/api/rpc/goal/get?location[directory]=/home/pauk/Projects/opencode-v2-goal/opencode-goalv2' \
      -d '{"input":{"sessionID":"x"}}'

or `opencode api --server http://127.0.0.1:<port> POST /api/rpc/goal/get
--param 'location[directory]=/home/pauk/Projects/opencode-v2-goal/opencode-goalv2'
-d '{"input":{"sessionID":"x"}}'`. Without the parameter the server answers a structured
`rpc.unavailable` (HTTP 400, not a 500), which is not a handler failure. With it, the benign
fallback `{"output":{"goal":null}}` is observed instead of a 500 (verified live on 2026-11-15,
`goal/list` likewise returns `{"output":{"goals":[...]}}`).

## Workstream J — loop hardening: verifier, bookkeeping, probe isolation, spec honesty, re-arm hygiene

Interpretation of the armed condition: six systemic weaknesses of the `/loop` machinery, each with a
guard, tests, and documentation. Follow-ups bigger than one iteration are listed at the end, not smuggled in.

<!-- counts are computed at gate time by script/gate/spec-check.ts; no stored marker (see item 48) -->
44. Verifier, not transcriber: `evaluator.verifyCommand` (env `OPENCODE_GOAL_VERIFY_COMMAND`; whitespace-only
    disables; default `""`) and `evaluator.verifyTimeoutMs` (env `OPENCODE_GOAL_VERIFY_TIMEOUT_MS`; default
    600000, min 1000). When set, a `met` verdict is held at the verification gate in the controller
    (`verifyMet`, `src/runtime/controller.ts`): the plugin itself runs the command
    (`VerifierPort`, `src/runtime/ports.ts`; implemented in `src/index.ts` `createVerifier` as `bash -c`,
    `cwd` = the goal's directory, combined output tail-capped at 16 kB, deadline `verifyTimeoutMs`) and accepts
    `met` only on exit 0. Non-zero exit, spawn error, or timeout downgrades the verdict to `not_met` with the
    last ~12 lines of output in the reason; a warning notice fires; the normal not_met path dispatches a
    continuation carrying that tail. A missing verifier port is fail-closed (downgraded, never met). The gate
    runs on `met` only — not_met/impossible paths are untouched — and a looped goal cannot advance on a
    failed verification. With the default empty command, behavior is byte-compatible with before.
45. Evidence the evaluator accepts is defined and documented: fresh command output at the current HEAD after
    the last change — never prior summaries, the agent's narration, or a previous verdict. The rubric
    (`src/core/prompts.ts` `RULES`) states this; README, `docs/config.html`, `docs/runtime.html` and AGENTS.md
    document it. The prompt-level evaluator still cannot run commands; the harness gate is what makes
    `met` verifiable end-to-end.
46. Bookkeeping policy, one, documented: `packages/coordinator/bin/coordinator merge-next` unions the live
    `.goal-loop/coordinator/state.json` with the committed copy (live leases win per key; a committed-only key
    is carried only when its record is terminal `done` or its branch still has unmerged commits, so a dead
    lease never resurrects; `mergeLock` reset to null) and auto-commits the result on `dev` as
    `chore(coordinator): record <slug> lease done after merge`. The union guarantees an entry landed on `dev`
    by a wt bookkeeping branch is never reverted by the merge's own lease flip. The chore commit is part of
    the merge flow (the only sanctioned path to `dev`), not a direct dev commit by an agent; a failed commit
    leaves the dirt exempt and the next merge-next retries. AGENTS.md documents the policy; `test/coordinator.test.ts`
    proves: the lease flip is committed on `dev`, the main worktree is clean for `state.json`, and the union
    keeps `old-record` while adding the merge's lease (regression test added for the clobbering case).
47. Probe isolation: `OPENCODE_GOAL_PROBE=1` puts plugin storage in read-only mode (`GoalStore` drops
    saves/removes, reads pass through), so a probe opencode server or a second `restore()` cannot mutate the
    live goal records. Probe mode is logged at setup. Documented in AGENTS.md, README.md, `docs/config.html`,
    `docs/install.html` and `docs/runtime.html`; `test/store.test.ts` proves dropped writes, unchanged reads.
    Verify commands still execute in the probe's cwd — probes must target a throwaway checkout.
48. Spec honesty gate: `script/gate/spec-check.ts` (`bun run check:spec`, wired into `bun run check` after
    `docs:check`) COMPUTES the counts at gate time from `npm pack --dry-run --json` (tarball file count) and
    `bun test` (pass count), exiting 1 on a red suite, a failed probe or an unparseable summary. There is no
    stored `<!-- spec-check files=N tests=N -->` marker any more: a stored count forced every shipped-file or
    test change to edit SPEC.md too, and parallel leases raced on that one line. The gate is read-only, counts
    only (sizes excluded as npm-version noise), and nothing needs a hand-bump or a merge-time re-count. CI
    inherits the gate. `--write` is accepted as a no-op for older pipelines.
49. Re-arm hygiene: the armed `/loop` iteration's directive (`loopContinuation`,
    `src/core/prompts.ts`) requires re-reading `git log --oneline -5`, `git status --short`,
    `git branch --show-current` (plus `coordinator status --json` / `git worktree list` in coordinator repos)
    and the current check output *before* any work — the armed summary is labeled stale until then.
    Zero-progress is harness-verified: `iterationToolCalls` comes from the plugin's own tool events
    (`onToolCalled`), never from model self-report; consecutive zero-tool iterations are recorded
    (`loopNotProgress`) and never pause an armed loop. Regression test: a loop whose evaluator claims heavy work with zero harness tool
    calls keeps arming (zero-tool iterations never pause an armed loop; corrected 2026-11-18, Workstream XXXIX), and both loop-history entries record `toolCalls: 0`.
50. Audit trail: SPEC (this workstream), AGENTS.md (evidence requirements, probe isolation, bookkeeping
    policy, spec gate, re-arm hygiene), README.md ("Catches False Agent Claims" + "Options Reference" and
    "Environment Variables" tables),
    `docs/runtime.html` (verification gate and fresh-session promotion checklist), `docs/config.html`,
    `docs/install.html`, `docs/core.html`. `bun run docs:check` stays green.
51. `bun run check` passes: tsc, `bun test` (244 tests at the time of writing), compile, `check:tui`,
    `docs:check`, `check:spec`.

Verification (all run in the worktree): `bun test` (verify/loop/store/coordinator/loop-prompt suites),
`bun run check` end-to-end green including `spec-check`, `bash -n packages/coordinator/bin/coordinator`,
coordinator submit + merge-next (this branch's own merge exercises the new auto-commit path on dev),
then commit the state.json bookkeeping via the merge itself.

Out of scope / follow-ups (bigger than one iteration; not this loop's job):
- An argv-based verifier for goal-declared and env verify commands (configured `verifyChecks` shipped: a string-array `command` runs directly with no shell, evidence records its JSON form; legacy `evaluator.verifyCommand` config now also accepts an argv array, and env `GOAL_LOOP_VERIFY_COMMAND` and goal-declared `verify:` `cmd` values accept a JSON string-array argv the same way — bracket-led text is argv only as a valid JSON string array, other shell text stays a `bash -c` string verbatim).
- spec-check enforcing tarball size bands (shipped: the pack probe also checks the tarball `size` against a loose 350,000–1,400,000 byte band in `script/gate/spec-check.ts`, measured 683,486 bytes when shipped; outside the band is a gate failure), and SPEC counts beyond the marker (per-workstream historical claims).
- A host-side fix for prompt.footer staleness after the first loop arm (already a known host issue).
- Wiring verifyCommand into the live dev repo's own `opencode.json` (policy choice, not a code change).

## Workstream K — the goal history, re-imagined in the detail dialog

Interpretation of "keep improving the terminal tui display of this current plugin how it shows the goal
histories be creative": the `/goal` detail dialog rendered the loop history as flat `vN · met · turns ·
summary` rows — a wall of near-identical text with no sense of progress, no per-iteration timing, and the
per-turn evaluator verdict trail (`GoalSnapshot.history`) was not rendered at all. This workstream rebuilds
the history section as a visual iteration rail with a progress bar, per-iteration timing and tool counts, a
"now" row for the running iteration, and an evaluator verdict trail, rendered entirely from existing
snapshot fields (no RPC, schema, storage or controller changes).

Note (2026-12-10): this workstream's iteration rail — and the rail-dependent items of Workstreams L–O (52–54, 56, 61, 64, 65, 67–73: bar, "now" row, footer pips/cap, pace, verdict mix, ended-ago suffixes, paused diagnostics, final tally, §52's older-iterations fold row and its `x older` chord) — is superseded and removed with the loop state machine (`loopHistory` and helpers `renderBar`/`renderPips`/`paceEstimate`/`pauseDiagnostics`/`iterationDurations`/`iterationVerdictMix` are gone from `src/`); read 52–73 as history. The survivors named here (§55's trail, §59–60's history block, §66's streak) were removed too with the goal HUD: `HistoryBlock` and the dialog's ledger view are gone, and `test/tui/tui-render-dialog-body.test.tsx` pins their deletion; the TUI keeps only the composer stripe (activity icon + word, work idle timer) in `src/tui/mount.tsx`.

52. The loop history renders as an iteration rail (`src/tui-history.tsx`, pure helpers in
    `src/core/telemetry/history.ts`): for each `loopHistory` entry a `✓` glyph (feedback.info) on a vertical `│`
    rail, then `vN · met · <turns> turns · <toolCalls> tools · <duration>` — duration is `endedAt` minus the
    previous entry's `endedAt` (or `setAt` for v1), via `formatDuration` — and the entry's `summary` wrapped
    on a `│`-prefixed line in `text.faint`, indented under the rail. The rail row and the final tally row
    word-wrap instead of clipping, so the trailing segments (verdict mix, `ended …`, `% of wall`) stay
    visible at the 80-column floor. Theme tokens only; no borders, no
    hardcoded RGBA, no absolute positioning. Progressive disclosure caps the rail at the last 4 completed
    iterations: older ones fold behind one faint clickable row (`… N older iteration(s) — click to show`,
    underlined on hover in the shared copy-target grammar, indices remapped so durations/verdict-mix/wall
    shares stay exact); clicking it expands the full rail and flips the row to `show recent only`. At 4 or
    fewer completed iterations the fold row never renders.
53. A progress bar sits above the rail: `█` filled (feedback.info.base) vs `░` empty (text.faint),
    fixed 18 cells, filled = round(completed / loopMaxLoops × 18), clamped to [0, 18]; caption
    `v<current> of at most <max> · <done> complete`. When `loopMaxLoops` is absent the bar renders
    all-empty with caption `v<current> · <done> complete` and never divides by zero.
54. A "now" row closes the rail for the running iteration: `◎ v<current> · <state> · <turns> turns ·
    <elapsed>` (elapsed extrapolated live by the dialog as today) in feedback.info when active /
    text.warning when paused. Rendered as the rail's last row; when the history is empty (a loop that
    has not completed v1 yet) it stands alone — just the bar, objective and now row render, no rail rows.
55. The evaluator verdict trail renders below the rail from `GoalSnapshot.history`: up to the last 20
    verdicts (the retention cap `MAX_VERDICT_HISTORY_ENTRIES`, applied in Workstream XXXVI; the render window
    constant in `trailWindow` is 24 and never binds), one glyph each — `✓` met (feedback.info.base), `✗` not_met (text.faint), `⊘` impossible
    (text.warning.base) — oldest first, then a `text.muted` caption `<shown> of <total> verdicts`.
    Renders nothing (section omitted) when `history` is empty. Long trails never wrap mid-glyph:
    trail + caption truncate from the left, keeping the newest verdicts.
56. The prompt footer loop indicator shows the cap when known: `◎ loop · v<N>/<max> · …` (was
    `◎ loop · v<N> · …`); unchanged when `loopMaxLoops` is absent.
57. The `/goal` status dialog keeps the host chrome, header convention, scrollbox and footer hint exactly
    as Workstream A/7-10 describe; only the loop section inside the body is re-laid-out (status line,
    condition, evaluator/reason, spend and the non-looped path are unchanged).
58. `script/render/render-history.tsx` renders the history components headlessly via `@opentui/solid`'s
    `testRender` (fixed width/height, sample loop with 2 completed iterations and a running v3, sample
    verdict trail) and prints the captured char frame; it is a verification tool, not shipped (script/
    is not in `files`). Visual check: the rail, bar, now row and trail are all legible in the captured frame.

Verification: `bun test` (new `test/history.test.ts` covers `renderBar` clamping/zero-max/rounding,
`verdictGlyph`, `iterationDurations` with v1 anchored at `setAt`, `trailWindow` left-truncation; existing
suites untouched and green), `bun run check` (tsc, tests, compile, check:tui, docs:check, check:spec),
`bun --preload @opentui/solid/preload script/render/render-history.tsx` output captured in the commit message evidence (the preload maps solid-js’s server build to the client build, exactly how the host loads the plugin), coordinator submit.

## Workstream L — non-looped history block and footer pips

Interpretation of iteration 2's condition: Workstream K gave looped goals a rich history section but
left non-looped goals with nothing but the condition and spend, and the footer's `vN/M` caption gave no
sense of how far through the cap the loop was. This workstream extends the same visual language to
non-looped goals and adds iteration pips to the loop footer.

59. Non-looped goals render a compact history block in the `/goal` detail dialog (after spend, and in
    place of the loop section): a `history` row — the last verdict glyph (bold; info for met, faint for
    not_met, warning for impossible) followed by `last <verdict> (turn N) · <turns> evaluated turns ·
    <met> met · <not_met> not_met[ · <impossible> impossible] · <elapsed>` — and below it the shared
    verdict trail row. When no verdict has been returned yet, the row degrades to
    `no verdicts yet · <elapsed> elapsed` and the trail row is omitted (`src/tui-history.tsx`
    `HistoryBlock`).
60. The verdict trail is extracted as a shared component (`VerdictTrail`) used by both the loop section
    and the non-looped block; rendering and windowing behavior are unchanged (24 newest, oldest first,
    `<shown> of <total> verdicts` caption, omitted when empty).
61. The prompt footer loop indicator gains iteration progress pips when `loopMaxLoops` is a finite
    number in [1, 8]: `●` per completed iteration (from `loopHistory.length`) + `○` for the remainder,
    appended after the `vN/M` segment: `◎ loop · v3/5 ●●○○○ · active · 12m · 3 turns`. Rendered in the
    footer's existing single color; omitted for missing, zero, negative, NaN or >8 caps. Looped dialog
    content is unchanged.
62. Pure helpers `verdictCounts`, `lastVerdict`, `renderPips` live in `src/core/telemetry/history.ts` and are unit
    tested (`test/history.test.ts`): tallies, empty/newest-last semantics, pip rendering and clamping.
63. `script/render/render-history.tsx` renders three headless frames by default — looped (full), non-looped
    with verdicts, fresh non-looped (no verdicts yet); `--empty` keeps the empty-loop frame. All frames
    legible: last-verdict glyph, counts, elapsed, trail, and the fresh-state fallback line.

Verification: `bun test` (history suite 26 tests), `bun --preload @opentui/solid/preload script/render/render-history.tsx`
(frames printed and eyeballed), `bun run check` green, coordinator submit + merge-next.

## Workstream M — pace, per-iteration verdict mix, verdict streaks

Interpretation of iteration 3 of the armed objective ("keep improving the terminal tui display of
this current plugin how it shows the goal histories be creative"): the history views showed what
happened but not the rhythm of it. This workstream adds temporal texture from data the snapshot
already carries — verdict timestamps (`VerdictEntry.at`) and per-iteration `endedAt` windows — without
touching RPC, storage, schema or the controller.

64. The loop section gains a `pace` row (faint) under the block bar, rendered only while the goal is
    live: at least one iteration completed, `loopMaxLoops` is set, and the status is not terminal
    (never on achieved/impossible/cleared/failed, never for a fresh loop, never for an unknown cap):
    `~<avg>/iteration · ~<remaining> left at this pace`, avg = mean of `iterationDurations`,
    remaining = avg × (loopMaxLoops − completed).
65. Each rail row gains the iteration's verdict mix, derived by matching `VerdictEntry.at` into the
    iteration's `(previous endedAt | setAt, endedAt]` window: `<met>✓ <not_met>✗[ <impossible>⊘]`
    appended to the row's timing segment (faint). Iterations with zero verdicts in their window render
    no mix segment.
66. The non-looped history block gains a streak suffix when the trail ends with ≥ 2 consecutive
    identical verdicts: `· <N>× <verdict> in a row` (verdict shown with underscores replaced by
    spaces), colored with the last-verdict color. Absent otherwise.
67. New pure helpers in `src/core/telemetry/history.ts`: `paceEstimate`, `iterationVerdictMix`,
    `verdictStreak` — unit-tested (`test/history.test.ts`): windows (first iteration anchored at
    setAt, mixed boundary verdicts), zero-verdict iterations, pace rounding and omission rules,
    streak counting and kind detection.
68. `script/render/render-history.tsx` prints the same three frames; the looped frame now shows the `pace`
    row and the per-iteration mix, and the non-looped frame shows the streak suffix. Verified
    headlessly before submit.

Verification: `bun test` (new helper tests), `bun --preload @opentui/solid/preload script/render/render-history.tsx`
(frames show pace row, mix segments and streak suffix), `bun run check` green, coordinator submit +
merge-next.

## Workstream N — relative ended-ago timestamps, paused diagnostics

Interpretation of this iteration's condition: the rail shows how long each iteration took but not
when it finished, and a paused loop's now row says `paused` without the diagnostics that explain
why. Both come from data the snapshot already carries (`LoopEntry.endedAt`; `stall`, `retries`).

69. Each iteration rail row gains a relative `ended <ago>` suffix (faint, appended after the verdict
    mix): `just now` under a minute, `<N>m ago` under an hour, `<H>h <M>m ago` under a day,
    `<D>d <H>h ago` beyond; future timestamps clamp to `just now`; non-finite inputs yield `just now`.
    The reference clock is a reactive `nowMs()` getter prop (the dialog's minute-resolution signal),
    falling back to Date.now().
70. The now row, when the goal is paused, appends stall/retries diagnostics from the snapshot:
    `· stall <N> · retries <N>` (values floor-clamped to >= 0, NaN degrades to 0). Non-paused rows
    are unchanged. The `paused` word keeps its warning color.
71. New pure helpers `relativeTime` and `pauseDiagnostics` in `src/core/telemetry/history.ts`, unit-tested
    (`test/history.test.ts`): minute/hour/day formatting, clamping, NaN handling, diagnostic
    clamping.
72. `script/render/render-history.tsx` prints four frames by default — looped, looped-paused (the now row
    must show `stall <N> · retries <N>`), non-looped, non-looped-fresh; `--empty` keeps the empty-loop
    frame. The looped frame's rail rows show `ended <ago>` suffixes.

Verification: `bun test` (new helper tests), `bun --preload @opentui/solid/preload script/render/render-history.tsx`
(frames show ended-ago suffixes and the paused diagnostics), `bun run check` green, coordinator submit +
merge-next.

## Workstream O — final tally row for finished loops, streak on the looped now row

Interpretation of this iteration: the dialog shows the running and completed iterations but nothing
about what the whole loop added up to once it finishes, and the trailing-verdict streak surfaced only
on the non-looped block. Both are closing summaries, from snapshot fields already on the record.

73. When a looped goal is finished — terminal status (`achieved`, `impossible`, `cleared`, `failed`)
    or `loopHistory.length >= loopMaxLoops` (known cap) — the loop section renders a final `final` row
    after the now row: glyph colored by outcome (✓ info achieved, ⊘ warning impossible, ✗ faint
    otherwise) and `<N> iteration{s} · <turns> turns · <tools> tools · <wall> wall` where wall is the
    span from `setAt` to the last entry's `endedAt` (`<1m` floor; never negative). Not rendered while
    the loop is live and below the cap.
74. The looped now row gains the trailing-streak suffix (same rule as the non-looped block, `<N>×
    <verdict> in a row`, verdict underscores replaced by spaces) appended after the elapsed segment
    when the trail ends with ≥ 2 identical verdicts.
75. New pure helper `loopTotals(entries, setAt): { iterations, turns, tools, spanMs }` in
    `src/core/telemetry/history.ts`, unit-tested (aggregates, zero completed iterations span 0, last-endedAt
    anchor).
76. `script/render/render-history.tsx` prints five frames by default — looped, looped-paused, looped-complete
    (the `final` row must show the tally), non-looped, non-looped-fresh; `--empty` keeps the
    empty-loop frame.

Verification: `bun test` (new helper tests), `bun --preload @opentui/solid/preload script/render/render-history.tsx`
(frames show the final tally and streak suffix), `bun run check` green, coordinator submit + merge-next.

## Workstream P — dialog scrollbox design repair

Interpretation of the bug report ("the goal's display dialog design current is a bit rough. edges
the scrolling has design inconsistency flaw", with a screenshot of the paused loop dialog): the body
scrollbox passed `scrollbarOptions={{ visible: true }}`, which the host fans out to BOTH axes — the
vertical thumb was always painted (fine while scrolling is needed) and a full-width horizontal track
was always painted at the bottom edge even though no horizontal scroll ever occurs. Body text wrapped
flush against the scrollbar with zero gutter. The dialog body was also locked inside the plugin's
setup closure, unverifiable headlessly.

77. The `/goal` dialog body is a standalone presentational component `StatusDialogBody`
    (`src/status-dialog.tsx`): the state line, the wrapped condition/evaluator/reason rows, spend, and
    the history sections, plus a 3-cell internal right gutter (`paddingRight={3}` on the body column,
    `src/status-dialog.tsx`). `src/tui.tsx` keeps host orchestration only (host chrome, keymap, RPC, prompt-footer,
    toasts) and renders it inside the host's `ui.dialog.show` xlarge centered dialog — the Workstream
    A chrome (backdrop, Esc/ctrl+c dismissal, header convention, sizing) is unchanged.
78. The body scrollbox no longer forces both scrollbars visible. `scrollbarOptions={{ visible: true }}`
    was replaced by default auto-visibility on both axes (the host's `recalculateVisibility`: a bar
    paints only when content exceeds that axis) and explicit `scrollX={false}` (no horizontal
    scrolling is ever required — body content is wrapped by construction and nowrap rows are far
    shorter than the viewport). Consequences: the permanent full-width horizontal track at the dialog's
    bottom edge is gone, the vertical scrollbar appears only when the body overflows, and body text
    wraps with at least a 3-cell gutter before the bar.
79. Verification: `script/render/render-dialog.tsx` mounts the full dialog chrome (clamped column + header +
    scrollbox + body + hint) headlessly and prints the captured frame. Before the change it reproduced
    both defects (horizontal track across the bottom; text flush against the vertical scrollbar);
    after it, the track is gone, the vertical bar appears only on overflow (`--height=22`) and stays
    hidden when all content fits (default `--height=46`), and the body wraps short of the scrollbar
    column. `--buggy` reproduces the original configuration for side-by-side comparison.

Verification: `bun --preload @opentui/solid/preload script/render/render-dialog.tsx` (both default and
`--height=22` and `--buggy` frames eyeballed), `bun run check` green, coordinator submit + merge-next.

## Workstream Q — last-verdict now row, absolute ended timestamps

Interpretation of this iteration's condition: the rail said *how long ago* each iteration finished
but not *when*, and the running iteration's now row gave no hint of the evaluator's latest word on
the current iteration.

80. Each rail row appends an absolute local wall-clock time beside the relative suffix:
    `· ended <ago> at HH:MM` (local time, 24h, zero-padded; non-finite input yields `--:--`).
81. The looped now row appends the current iteration's last verdict: a bold colored glyph (same
    colorFor mapping as the rest of the dialog) after the elapsed segment, preceded by a faint
    `· last`, followed by `<N> turn(s) since` (0 → `this turn`). "Current iteration" = verdicts in
    `(last loopHistory endedAt | setAt, ∞)`; turns-since is `goal.turns − verdict.turn` clamped to ≥ 0
    (both are the per-iteration counters). Rendered only when the current iteration has ≥ 1 verdict;
    otherwise the now row is unchanged. The base text now wraps (`word`) instead of overflowing the
    rail's width, so the verdict suffix stays pinned after wrapping text.
82. New pure helpers `localTime`, `currentIterationVerdict`, `turnsSinceVerdict` in
    `src/core/telemetry/history.ts`, unit-tested (`test/history.test.ts`). `currentIterationVerdict` reads the newest verdict
    directly instead of scanning backwards through a loop that always breaks after one iteration; empty history,
    window edges and the non-finite `endedAt` fallback are unchanged.
83. `script/render/render-history.tsx` frames (looped, paused, complete) show `at HH:MM` on rail rows and
    the `· last <glyph> … since` segment on the now row; the paused and complete frames verify both.

Verification: `bun test` (new helper tests), `bun --preload @opentui/solid/preload script/render/render-history.tsx`
(frames show the HH:MM suffix and the last-verdict segment on all three loop frames), `bun run check`
green, coordinator submit + merge-next.

## Workstream R — iteration wall-time share, loop position in the dialog header

Interpretation of this iteration: the rail shows each iteration's duration but not where the wall
clock actually went, and the dialog header says `◎ /goal · loop` without showing which iteration is
live. Two glance-level additions from snapshot data; no RPC/schema/storage changes.

84. Each rail row appends a faint wall-time share after the ended suffix: `· NN% of wall`, where
    NN = round(iterationDuration / total completed iteration durations × 100). Sums to ~100 across
    rows (rounding drift is accepted); an iteration whose duration is 0 shares 0. Rendered only for
    loops with at least one completed iteration (shares are of completed wall time; the running
    iteration is excluded).
85. The dialog header shows the loop position when a loop is armed: `◎ /goal · loop · v<N>/<M>`
    (or `v<N>` when `loopMaxLoops` is unknown), replacing the bare `◎ /goal · loop`. Non-looped goals
    keep `◎ /goal`. Purely cosmetic; host chrome unchanged (Esc handling, sizing, header convention).
86. New pure helper `durationShares(durations): number[]` in `src/core/telemetry/history.ts`, unit-tested
    (even/uneven splits, zero-sum input yields all zeros, single iteration yields 100).
87. `script/render/render-history.tsx` frames (looped, paused, complete) show `· NN% of wall` on rail rows;
    the frame width defaults to 112 (the dialog's realistic inner width; 96 clips the fullest rail
    row). The header position is presentational and verified by tsc + the load check (the dialog opens
    with the same chrome).

Verification: `bun test` (new helper tests), `bun --preload @opentui/solid/preload script/render/render-history.tsx`
(frames show the wall-share suffix), `bun run check` green, coordinator submit + merge-next.

## Workstream S — mouse-clickable `esc` in the dialog header

Interpretation of the request: the header's `esc` label painted itself as a close affordance but
ignored the mouse; pressing Esc works. The label is now a click target that closes the dialog through
the host's programmatic path.

88. The `/goal` dialog header's `esc` label is wrapped in a 1-cell-padded box with `onMouseUp`
    (the same click convention as the prompt-footer indicator) that calls `context.ui.dialog.clear()`
    — the host's "close the active dialog" primitive, which is the programmatic equivalent of the Esc
    key: modal mode ends, the backdrop drops, and the dialog's onClose runs. The plugin also resets
    its own dialog-open flag and scroll ref in the same handler, idempotently, so the scroll keymap
    layer disarms whether or not the host fires onClose for a programmatically cleared dialog.
    Keyboard Esc behavior is unchanged.
89. Verification: `bun run check` green; mouse behavior itself is host-owned and verified in a live
    TUI (TUI mouse reporting routes through the host to the opentui renderable tree).

Verification: `bun run check` green, coordinator submit + merge-next.

## Workstream T — self-governing context management (smart compactor)

Interpretation of the directive "context managements self govern system. there are time the /loop is
paused. i don't like that no no pausing." for the context half: a loop that keeps running must also keep a
workable context without the user ever intervening. The plugin already had a threshold compactor; this
workstream adds boundary compaction so every loop iteration arms from a fresh context, and on restore of a
live goal after a restart.

90. `AutoCompactor.compactAtBoundary(sessionID)` compacts at a loop-iteration boundary regardless of the
    `compactAtTokens` threshold, so the next version arms with a fresh context. Same guards as
    `maybeCompact` (in-flight dedupe, 120s request cooldown, stale-inflight sweep extracted as a shared
    `sweepStale()`); contexts with an estimated size below `BOUNDARY_MIN_TOKENS` (10k tokens, estimate =
    last assistant `input + cache.read + cache.write`) are skipped with a log line; an undefined estimate
    (no assistant token usage) compacts with a "context size unknown" notice. The method is wired into the
    controller via the optional `ControllerDeps.compactAtBoundary` port (omitted by tests/probes) and called
    (a) in `loopAdvance` after the arm commit/notify/note and before the armed `continueWith` synthetic
    steer — compaction is queued BEFORE the armed iteration runs; awaiting only waits for the host's
    acceptance of the `session.compact` request, not the summary; and (b) in `restore()` for every adopted
    ACTIVE record, so a plugin restart also resumes from a fresh context. [SUPERSEDED 2026-11-17 by the
    adopt-only fix: `restore()` never requests a host compaction — see src/runtime/controller.ts `restore()`
    and docs/runtime.html; compaction is strictly per session on the threshold and arm-time paths.]
    `opencode` itself auto-compacts
    near the model window by default; the per-boundary request is the window-independent complement and is
    accepted even when `compaction.auto` is false (requests run at the next safe point).
91. New option `compactOnLoopIteration` (default `true`, env `OPENCODE_GOAL_COMPACT_ON_LOOP_ITERATION`;
    `bool(options.compactOnLoopIteration, ...)`) gates the boundary path. `compactAtTokens` stays opt-in
    with no universal default (window sizes vary; the estimate is window-independent but the right absolute
    threshold is not universal). opencode's window-relative buffer remains the backstop for non-loop turns.
    Interpretation note: "always run with a clean fresh context" means compaction at every loop-iteration
    arm plus on restore of live goals; tiny contexts and non-loop turns are NOT force-compacted.

Files touched: `src/runtime/compactor.ts`, `src/runtime/controller.ts`, `src/index.ts`, `src/core/foundation/config.ts`.

Verification: `test/compactor.test.ts` gains a `describe("AutoCompactor.compactAtBoundary")` suite: gate off
→ context unread; small context → skipped, no notice; ≥10k → compact + "Auto-compact requested (loop
boundary)" notice; undefined estimate → compacts with the "context size unknown" message; two immediate
calls → one compaction (in-flight/cooldown honored). Existing maybeCompact tests unchanged and green.
`bun run check` green, coordinator submit.

## Workstream U — never-pause loop

Interpretation of the directive for the pause half: once the user activates a goal or loop, it must keep
running unless the API provider ends the token budget (a terminal error the user must fix) — or the user
explicitly opts into a cap, or explicitly clears. Every automatic pause path was removed or converted to a
bounded-backoff retry; `pause()` survives only for the interrupt and the explicit opt-in caps.

92. Exactly what still stops a goal/loop: (1) Esc (`onExecutionInterrupted` reason `user`) → `paused`
    (unchanged, plus the `inactivity` class routes through the failure path); (2) fatal provider errors
    (`classifyFailure` kind `fatal`: 401/402/403/404/413, insufficient quota/credit/billing, auth) →
    terminal `failed` — this is the "token budget from the api provider end" the user accepts; (3) explicit
    opt-in caps only: `maxTurns` (default changed 200 → 0) and `stallTurns` (default changed 3 → 0, min-clamp
    1 → 0; the stall guard now requires `config.stallTurns > 0`); the turn-cap freeze-on-resume rule still
    applies for explicit caps; (4) `/goal clear` or a replacement goal (terminal `cleared`). Nothing else
    pauses or ends a live goal automatically. Armed `/loop` runs are exempt from the turn-cap and
    stall-guard stops — one notice each, the loop keeps running (see Workstream Z).
93. Failure handling: `handleFailure` — `fatal` → `finish failed` (unchanged); `pause`-class failures
    (429 rate/usage-limit, hook, unknown) → fixed `PAUSE_RETRY_MS` (15 min) retry forever; everything else
    (`transient`) → `RETRY_BASE_MS × 4^(n-1)` capped at `RETRY_MAX_MS` (5m), retries capped by `maxRetries`
    (default 3, env `OPENCODE_GOAL_MAX_RETRIES`; `0` disables the cap for unlimited retries). `evaluationFailed`
    likewise retries with `REEVALUATE_BASE_MS × 3^(n-1)` cap, also bounded by `maxRetries`. When retries are
    exhausted (evaluator or transient execution), the goal settles as `failed` with a descriptive `failureLabel`
    (`"evaluator retries exhausted"` / `"execution retries exhausted"`). `pause`-class failures (rate limits)
    remain uncapped since they self-resolve. Busy-state check retries (`scheduleBusyRetry`) are capped at
    `MAX_BUSY_RETRIES` (5, not config-exposed); on exhaustion the controller evaluates with carried tools
    instead of hanging. Retry notifications keep the "Goal still active" title.
94. Loop-advance paths that paused now never do: `notProgress >= 2` pause REMOVED (zero-tool iterations
    are recorded on `record.loopNotProgress`; the loop keeps arming — the boundary compaction of Workstream
    T refreshes its context); loop summary failure → the entry records `(summary failed: …)` and the loop
    advances anyway (summarize stage falls through to the planner with a placeholder when no summarizer
    exists, or a "(summary failed: …)" fallback string on error); both evaluators missing → `endClean`
    (terminal `achieved`, "Loop complete: this evaluator cannot summarize or plan the next iteration.");
    next-goal generator missing → `endClean` ("Loop complete: this evaluator cannot plan the next
    iteration."); next-goal generator error → whole loop step retried with exponential backoff
    (`runtime.loopRetries`, `RETRY_BASE_MS × 4^attempt`, cap `RETRY_MAX_MS`), unlimited, idempotent via
    epoch guard and `record.loopNotProgress` mutation only at arm time; a planner that repeats an
    already-completed condition → `endClean` ("Loop complete: the planner keeps offering the already-completed
    condition …; nothing new to plan."), never a re-arm and never a pause. `loopAdvance` resets
    `runtime.loopRetries = 0` on a successful arm. `continueWith` dispatch failure → the straggler flag is
    dropped, a "Goal still active" warning notifies, and the dispatch retries every `CONTINUE_RETRY_MS`
    (60s) forever; any user prompt/clear/dispose calls `invalidate(runtime)` which clears `runtime.timer`,
    cancelling the pending retry (noted in a comment at the call site).
95. `restore()` compacts adopted ACTIVE records at the boundary (Workstream T) and logs restores as before.
    [SUPERSEDED 2026-11-17 by the adopt-only fix: `restore()` is adopt-only and requests nothing — the
    per-session threshold and arm-time paths are the only compaction triggers; see docs/runtime.html.]
    The evaluator-stale guard, epoch guard, verify-gate fail-closed, commit rule, defer/background-work
    behavior and check-in cadence are all unchanged. The state-machine doc comment reflects the new shape
    (active → not_met → continue; met/impossible → terminal; user interrupt or explicit cap → paused;
    fatal provider error → failed).

Verification: `test/controller.test.ts` (transient failures retry with capped backoff forever; 401 fatal ≠
429 rate-limit — 429 stays active and retries after 15m; `checkinMinutes: 0` disables idle check-ins, not
retries; evaluator errors retry forever), `test/loop.test.ts` (zero-tool iterations keep the loop alive;
summary failure advances anyway; planner failure backs off and advances; planner repeat → clean achieved;
existing durable-arming/straggler/race suites unchanged and green), `bun run check` green, coordinator submit.

## Workstream V — smart compaction: never mid-work, and landing is detected and tracked

Interpretation of the follow-up requirement "the compaction trigger in mid work that is not good it trunckated
the works. it needs to be smart do not cut off in mid work system that is what the compaction needs" combined
with the armed condition's accepted-vs-completed gap: the plugin requests compaction but the host decides the
actual point, so the plugin must (a) never ask while work is in flight, and (b) observe whether an accepted
boundary request actually lands, record it, surface it, and re-request when it never lands.

96. Mid-work deferral (additive dep `CompactorDeps.isBusy?: (sessionID) => Promise<boolean>`, wired in
    `src/index.ts` as `work.subagents + work.shells > 0 || controller.isExecuting(sessionID)` where `isBusy`
    reads `background.busy()` (event-fed descendant-session + shell tracker) OR the controller's in-memory
    executing-turn set via the new public `GoalController.isExecuting()`). BOTH compaction paths consult the
    gate and defer with only a log line when busy: `maybeCompact` (the window-independent auto threshold) and
    `compactAtBoundary` (the loop-boundary path of Workstream T). The busy check fails closed — an erroring
    probe defers the compaction. The `force` option introduced for boundary re-requests skips ONLY the 120s
    request cooldown; the in-flight and busy gates hold even under `force`, so a forced re-request can never
    cut off in-flight work. Plugin-side estimates and `session.compact` are the only levers the host gives
    us; the gate makes the request safe by construction.
97. Accepted-vs-completed tracking (`LoopCompactState` on `GoalRecord.loopCompact`, additive, round-trips
    through plugin storage): `{ requestedAt, estimatedTokens?, iteration, landedAt?, misses }`. Recorded
    (a) in `loopAdvance` after the arm commit — a returned boundary-compact result with `requested: true`
    overwrites the record with a fresh pending state (iteration = the newly armed iteration, `misses` carried
    forward until an actual landing is observed, never reset by a mere re-request); (b) in `restore()` for
    adopted ACTIVE records that the boundary compaction was re-requested for. [SUPERSEDED 2026-11-17:
    restore re-requests nothing; see item 95's note and docs/runtime.html.] Landing detection (i) — the
    `session.compaction.ended` event settles the pending state via the controller's public
    `onCompactionLanded()` — is evidence-based: it marks `landedAt` only on an observed context-size drop
    (same threshold as (ii)); an unestimable or no-op compaction counts as a miss toward the 2-miss
    re-request and queues no re-anchor (Workstream AA). [SUPERSEDED 2026-11-23: the ended event is now
    authoritative and lands a pending request unconditionally, with no estimate check; see
    `docs/runtime.html`.] Landing detection (ii) runs at the next arm before a
    new request is issued — a context-size drop at the next arm — via the new optional
    `ControllerDeps.estimateContext` port (`ctx.session.context` + `estimateContextTokens`, estimate
    unavailable → treated as not-landed) — marks landing when `size <= max(10_000, floor(estimatedTokens
    × 0.6))` (unknown baseline estimate: `size < 10_000`). [CURRENT: the factor is
    `BOUNDARY_DROP_FACTOR = 0.9` in `src/core/foundation/constants.ts`, a >=10% drop; 0.6 is AA's original value.]
    An unlanded pending request accumulates `misses`
    per armed iteration; at `misses >= 2` the next arm passes `{ force: true }` (cooldown bypassed; in-flight
    and busy still enforced) and emits a "Compaction pending" warning notice — the re-request the armed
    condition asks for. A busy deferral counts as a miss but can never bypass the busy gate; `loopCompact`
    and all its writes are lost-write-safe under the existing epoch guards (a superseded settle step drops
    its write).
98. Surfacing: `formatStatus` prints one line under the `Loop:` line — `Loop compact: landed <ago>` or
    `Loop compact: pending <dur> (miss m/2)` — only when `record.loopCompact` exists; the TUI `prompt.footer`
    loop label appends ` · compact pending` while a request is pending; landed/re-request notices carry kind
    `compact`. `/goal` dialog shows the same via the existing `statusBody` (driven by `formatStatus`); no new
    dialog chrome was added.

Files touched: `src/core/foundation/types.ts`, `src/core/ui/format.ts`, `src/runtime/compactor.ts`,
`src/runtime/controller.ts`, `src/runtime/events.ts`, `src/index.ts`, `src/tui.tsx`, `test/compactor.test.ts`,
`test/loop.test.ts`, `SPEC.md`, `README.md`, `docs/`.

Verification: `test/compactor.test.ts` (result-object API for `compactAtBoundary`; busy deferral for both
paths; `force` bypassing cooldown only — busy and in-flight hold; failing `isBusy` probe fails closed), `test/loop.test.ts`
(pending state recorded at arm; `onCompactionLanded` marks landed on an observed drop with a success notice; context-size drop
detected at the next arm; two unlanded armed iterations force the third re-request with `opts.force`;
busy denial counts a miss, persists it, and stays a busy denial even under force), `bun run check` green
(320 tests), coordinator submit.
## Workstream W — post-compaction loop re-anchor

Interpretation of the armed condition's need for a loop that survives the host's compaction intact: a landed
compaction (plugin-requested at a boundary, or the host's own window-relative auto-compaction) replaces the
conversation with a lossy summary, so the armed directive, the constant objective and the completed-iteration
history — everything the plugin alone knows — were invisible to the model after the cut. The plugin cannot stop
the host compacting, but it can restore the ground truth on the next one.

99. Prompt builder `loopReanchor` (`src/core/prompts.ts`, additive): emits
    `<goal-loop-reanchor iteration="N" max="M">` carrying the constant objective, the armed condition, the
    completed-iteration history (via the shared `historyBlock`), the shared `TREE_TRUTH` re-read mandate
    (extracted from `loopContinuation` into one byte-identical constant used by both), and an explicit "do not
    wait for a user message — the loop continues automatically" line. History injection keeps the same -10
    slice as the other loop prompts. [Superseded in part 2026-11-18 by Workstream LVIII: the re-anchor injects the newest 3 (`REANCHOR_HISTORY_INJECT_LIMIT`), not the shared 10-entry slice, and prints `(N older completed iterations omitted — the bounded ledger rides the record)` when history exceeds the window. Annotated in place, never rewritten.]
100. Controller `onCompactionLanded()` (public, `session.compaction.ended` path): settles any pending
     boundary-compact request as before — evidence-based since Workstream AA: a landing is recorded only on an
     observed context-size drop, otherwise the event counts as a miss [SUPERSEDED 2026-11-23: the ended event
     is authoritative and lands without an estimate check] — then, on a landing or with no pending
     request, when the record is a LIVE ACTIVE loop (`loopEnabled` and
     `status === "active"`) — queues the re-anchor via `session.synthetic` with `delivery: "queue"` and
     `resume: false`. Queued, never a steer: it cannot wake an idle session behind the loop's back and cannot
     interleave into a turn in flight; the next arm/continuation steer the loop already dispatches carries it
     into the model's view after the summary. Fire-and-forget with a warn on failure — a host rejection never
     breaks the landing bookkeeping (same posture as `note()`). Paused and terminal loops are not re-anchored;
     plain (non-loop) goals are not re-anchored (the `systemReminder` hook already re-states their condition
     every model call).
101. Surfacing: none beyond the synthetic message itself — no record field, no notice kind, no dialog chrome.
     The re-anchor is a transcript artifact (`metadata: { source: "goal", goal: record.id, anchor: true }`,
     description `goal-loop · re-anchor after compaction`).

Files touched: `src/core/prompts.ts`, `src/runtime/controller.ts`, `test/loop.test.ts`, `SPEC.md`, `README.md`, `docs/`.

Verification: `test/loop.test.ts` (re-anchor queued on landing with armed iteration/condition/objective/history;
queued with NO pending boundary request — host-side compaction; not queued for a plain goal, a terminal loop, or a
paused loop; a throwing synthetic dispatch does not break `onCompactionLanded`; prompt-builder content and history
format), `bun run check` green (327 tests), coordinator submit.

## Workstream X — the boundary-compact state on every goal surface

Iteration 4 continued iteration 2's accepted-vs-completed tracking: that work detected and recorded the
landing, re-requested at 2 misses, and put `Loop compact:` lines into `formatStatus` — but the two surfaces
the user actually looks at render from the live snapshot. The prompt footer showed only a bare
`compact pending` (no miss count), and the `/goal` detail dialog (`LoopSection`) rendered no compaction
state at all, so an armed-but-unlanded request was invisible exactly where the loop is most visible.

102. LoopSection compact row (`src/tui-history.tsx`, additive): when `goal.loopCompact` is present, the
    `/goal` detail dialog renders a `compact` row directly under the objective — pending renders
    warning-colored `pending <age> · miss N/2 · ~<estimate> at request`; landed renders info-colored
    `landed <age> ago`. Absent entirely on records with no boundary-compact request (back-compat with
    pre-loop records and loops armed before the feature). Verified headlessly via a throwaway
    `@opentui/solid` test-renderer harness in all four states (pending miss 0, pending miss 2, landed,
    absent) — the row is present in the first three with the documented copy and absent in the fourth.
103. Prompt footer (`src/tui.tsx`): the loop footer marker carries the miss count while a boundary compact
    is pending — `· compact pending (N/2)` — matching the `formatStatus` phrasing; still omitted entirely
    once landed. `formatStatus` (the `/goal` fallback text) is unchanged in content.
104. `formatStatus` under test (`test/core.test.ts`): plain goals render no compact line; a pending
    request renders its age and `(miss N/2)` including the 2/2 re-request threshold; a landed request
    renders `landed … ago` and no miss annotation; a loop without a request omits the line.

Files touched: `src/tui-history.tsx`, `src/tui.tsx`, `test/core.test.ts`, `SPEC.md`, `README.md`, `docs/`.

Verification: `test/core.test.ts` (5 new `formatStatus` tests, including both miss counts and the landed
shape); headless render of the `LoopSection` compact row; `bun run check` green (332 tests); coordinator
submit.

## Workstream Y — boundary compactions stop stacking

Iteration 4 surfaced the accepted-vs-completed gap; it did not fix request frequency. Every arm issued a
fresh boundary request (subject only to the 2-minute cooldown), so arms stacked compactions, the host kept
answering "Nothing to compact yet", and every `session.compaction.ended` queued another
`goal-loop · re-anchor after compaction` — three re-anchor notes were visible on screen at once. This
workstream makes the boundary path conservative: request rarely, re-anchor once.

105. No fresh boundary request on an arm that just observed a landing: when the arm-time settle records a
    landed boundary compact (context-size drop, ≤ 60% of the requested estimate), the arm makes no request
    of the host — the context is already fresh.
106. No fresh boundary request on an arm whose pending request has not reached 2 misses: an unlanded
    boundary compact is re-issued only by the forced re-request at `misses >= 2` (past the cooldown, never
    past the busy/in-flight gates). At one miss the settle only counts; the arm stays silent (log line).
107. Re-anchor coalescing: `onCompactionLanded` queues the `<goal-loop-reanchor>` note at most once per
    session per 2 minutes (`REANCHOR_MIN_INTERVAL_MS`); back-to-back landings (host auto-compact + boundary
    request + restore) produce one re-anchor instead of a stack. In-flight timestamp is per session and
    cleared on `session.deleted`.
108. `restore()` does not stack a boundary request on top of state that makes one pointless: an unlanded
    pending `loopCompact` is left to the arm-time settle (forced at 2 misses), and a request that landed
    within the last 10 minutes is not re-requested on plugin reload.

Files touched: `src/runtime/controller.ts`, `test/loop.test.ts`, `SPEC.md`, `README.md`, `docs/`.

Verification: `test/loop.test.ts` (arm that just landed makes no fresh request; one miss makes no
re-request; two landings within 2 minutes queue one re-anchor and a third after 2 minutes queues a second;
restore with an unlanded pending request makes no request; restore right after a landing makes no request);
`bun run check` green (336 tests); coordinator submit.

## Workstream Z — an armed loop never pauses at the turn cap or stall guard

Interpretation of the armed condition's pause gap: Workstream U removed every automatic pause except the
explicit opt-in caps (`maxTurns` / `stallTurns`) — but an armed `/loop` runs past those too, since the
"token budget from the api provider" is the only accepted stop. The explicit caps keep their plain-goal
semantics; an armed loop now gets a one-time notice and keeps running.

109. One-shot notice flags on the volatile `Runtime` state (`src/runtime/controller.ts`, additive,
    never persisted, anti-stacking): `runtime.capNotified` and `runtime.stallNotified`. Each fires at most
    once per session per kind, never re-fired within the session.
110. Armed-loop fall-through: in `evaluate()`, the turn-cap branch now pauses only when `!record.loopEnabled`;
    when a loop is armed and the cap is passed and `runtime.capNotified` is unset, it sets the flag and emits
    a single `loop`-kind warning notice ("Turn cap passed — loop keeps running") and falls through to the
    existing commit + `continueWith(...)` path. Same shape for the stall guard ("No progress — loop keeps
    running"). Non-loop goals pause exactly as before (byte-compatible); `loopNotProgress` untouched.
111. `onUserPrompt()` cap-freeze restricted to plain goals: the "message does not extend the cap" freeze now
    applies only when `!record.loopEnabled`; an armed `/loop` resumes on a message even past the cap.
    `pause()` itself, the interrupt path, the TUI/dialog pause rendering and the `atCap` wording are unchanged.
112. Tests (`test/loop.test.ts`): the `a paused loop is not re-anchored` test now pauses via a manual user
    interrupt instead of the cap; three new tests — an armed loop never pauses at the turn cap (one "Turn cap"
    notice, stays active, keeps arming), never pauses at the stall guard (one "No progress" notice, stays
    active), and a message resumes an armed loop even past the cap. Plain-goal cap/stall tests in
    `test/controller.test.ts` are unchanged and green.
113. Stale acceptance-criteria intro corrected: the turn cap and stall guard are documented as opt-in
    (default 0 = off) plain-goal stops; an armed `/loop` never pauses at either.

Files touched: `src/runtime/controller.ts`, `test/loop.test.ts`, `SPEC.md`, `README.md`, `AGENTS.md`, `docs/`.

Verification: `test/loop.test.ts` (the three new tests; the rewritten paused-loop test), `bun test`
(339 tests), `bun run check` green; coordinator submit.

## Workstream AA — evidence-based compaction landing

Interpretation of the armed condition's accepted-vs-completed remainder: Workstream V detected a landing two
ways, but the `session.compaction.ended` path recorded one unconditionally — the host can complete a
compaction that removes nothing ("Nothing to compact yet"), and the plugin counted that as a landing, so the
loop re-armed on false evidence. Landing is now recorded only when the estimated context actually drops.

Note (2026-11-23): this workstream's ended-event path was later superseded — an ended event is now
authoritative and lands a pending request regardless of the size estimate, and the arm-time drop factor
is 0.9 (`BOUNDARY_DROP_FACTOR`). The 0.6 and "evidence-based" text below is retained as history.

114. Shared drop heuristic `contextDropped(pending, size)` (private, `src/runtime/controller.ts`): `size < 10_000`
    when the request carried no estimate, else `size <= max(10_000, floor(estimatedTokens × 0.6))` — the same
    threshold the arm-time settle has always used. An unknown/unestimable/unchanged size is not a drop.
115. `onCompactionLanded()` (`session.compaction.ended`) is evidence-based: it estimates the context first
    (optional `ControllerDeps.estimateContext` shared with the arm settle, errors → unknown), re-checks the
    session identity after the await (a cleared/replaced record drops the result), and only then records
    `landedAt` + the success notice + the re-anchor. A no-op compaction (no estimate, estimation error, or no
    drop) instead persists `misses + 1` on the pending request, emits the "Compaction pending" warning only
    when `misses` reaches 2 (same crossing as the arm path), marks nothing landed and queues NO re-anchor — a
    no-op does not replace history. Plain goals and the no-pending-request path (host compacted on its own)
    are unchanged. The arm-time settle uses the same shared helper; its behavior is unchanged.
116. A no-op compaction therefore counts as a miss toward the 2-miss re-request exactly like an unlanded
    armed iteration: after two no-op ended-events, the next arm passes `{ force: true }` to the host.
117. Tests (`test/loop.test.ts`, 4 new): a no-op compaction counts as a miss (no landing, no success notice,
    no re-anchor; second event brings misses to 2 with the warning); an evidence-based landing records +
    re-anchors; two no-op ended-events push misses to 2 and the next arm force re-requests
    (`compactCalls[1]` = `{ force: true }`); an unestimable context counts as a miss. Existing landing tests
    were updated to set `setContextSize(90_000)` before expecting a landing.

Files touched: `src/runtime/controller.ts`, `test/loop.test.ts`, `SPEC.md`, `README.md`, `docs/runtime.html`.

Verification: `test/loop.test.ts` (the 4 new tests; updated landing tests), `bun test` (343 tests),
`bun run check` green; coordinator submit.

## Workstream AB — forced boundary re-requests are suspended at 4 misses

Interpretation of the armed condition's need to stop hammering an endless boundary request: Workstreams V/AA
count misses and force a re-request at 2, but an arm at misses 4, 5, 6… kept asking the host forever (and
emitting "Compaction pending" every armed iteration) for a context the host refuses to shrink. Consecutive
unlanded misses are now capped: at 4 the plugin stops requesting until a landing is observed, with one final
warning instead of one per armed iteration. The armed loop keeps running throughout.

[SUPERSEDED 2026-11-17 by Workstream BV (items 227-228): the 4-miss cap is only a backstop. At 2 misses one
host-unwilling warning fires; re-requests continue as a trickle every 3rd arm. The permanent suspension
described in items 118-121 was never the shipped contract, and the `"capped"` `BoundaryCompactMiss` member
was removed with this annotation.]

118. Cap constants: `COMPACT_MISS_CAP = 4` lives in `src/core/foundation/types.ts` (exported so the core status line and
    the TUI detail dialog print `miss n/4` instead of a stale `/2`); `COMPACT_MISS_RETRY = 2` stays private to
    `src/runtime/controller.ts`. Plain goals never reach either path.
119. Arm-time settle: a miss incurs `force = misses >= 2 && misses < 4` (forced re-request, unchanged at 2 and
    3 misses) and `capped = misses >= 4`. At the cap the arm makes NO host request at all — not even forced;
    the request is skipped with `skipRequest = "capped"` and the new `BoundaryCompactMiss` member `"capped"`
    (`{ requested: false, reason: "capped" }`, `src/runtime/compactor.ts`). Exactly one final
    `"Compaction not landing"` warning is emitted at the crossing (misses === 4); misses >= 5 are fully silent.
    Exactly like a busy deferral, a capped arm never counts as landing and never pauses the loop.
120. `onCompactionLanded()` mirrors the same tiering on the ended-event path: pending-warning for 2-3 misses,
    one final "Compaction not landing" warning at 4, silence above that. Failed compactions remain unwired.
    Landing detection is unchanged: an observed drop (ended event or next arm) records the landing and implicitly
    lifts the suspension — the next arm after a landing arms a fresh request with `misses` reset to 0 (pending
    is absent/landed, not blocked). Restore() still refuses to stack a request on an outstanding pending one.
121. Tests (`test/loop.test.ts`, 3 new; maxLoops bumped via `harness({ maxLoops: 50 })` so the loop out-lives
    the default 5-iteration cap): forced re-requests stop at the 4-miss cap (no request at 4 and 5, exactly
    one final warning, two pending warnings, session stays active); ended-event misses respect the cap with a
    single final warning and silence after; a landing lifts the suspension (a fresh request goes out at the
    next arm with misses back at 0). `test/core.test.ts` expectations updated `/2 → /4`.

Files touched: `src/core/foundation/types.ts`, `src/core/ui/format.ts`, `src/runtime/compactor.ts`,
`src/runtime/controller.ts`, `src/tui-history.tsx`, `test/core.test.ts`, `test/loop.test.ts`, `SPEC.md`,
`README.md`, `docs/runtime.html`.

Verification: `test/loop.test.ts` + `test/core.test.ts`, `bun test` (346 tests), `bun run check` green;
coordinator submit.

122. Cold context at the loop boundary. `/reset-context` establishes `COLD_REPLAY = { summary: "", native:
    { messages: [] } }`: OpenCode replays a compaction's `native.messages` instead of its summary
    (`to-llm-message.ts`), so an empty array replays as zero LLM messages — a cold session start (fresh system
    prompt, no conversation) on the same session ID. The plugin's `compaction` hook installs it for sessions
    marked in a one-shot `resetPending` set. That marker is now also set by the loop-boundary compaction: the
    controller calls `compactAtBoundary(sessionID, { cold: true })` only from `loopAdvance`, after the vN+1
    arm commit and before the new version's steer, so a new goal version starts with no prior transcript;
    forced re-requests carry the same flag. `cold` flows through the optional port
    (`ControllerDeps.compactAtBoundary` → `AutoCompactor.compactAtBoundary` → `CompactorDeps.compact` →
    `SessionPort.compact`) and is forwarded to the host only after every busy/in-flight/cooldown guard has
    passed — a deferred or skipped request never leaves the session primed for a cold replay later. The marker
    is set inside the host call and dropped on failure, so a new user turn or background subagent/shell (the
    `isBusy` gates at `compactor.ts`) cannot be compacted cold. Threshold auto-compaction
    (`maybeCompact`) and ordinary `/compact` never pass `cold`; they keep their generated summary.

Files touched: `src/index.ts`, `src/runtime/ports.ts`, `src/runtime/compactor.ts`, `src/runtime/controller.ts`,
`test/compactor.test.ts`, `test/loop.test.ts`, `test/plugin.test.ts`.

Verification: `test/compactor.test.ts` asserts `cold` reaches the host only when a boundary call actually
compacts (busy/too-small skips record none); `test/loop.test.ts` asserts every boundary call carries
`{ cold: true }`, including forced re-requests; `test/plugin.test.ts` covers the hook's cold replay. `bun run
check` green; coordinator submit.

## Appendix A — Phase 1 audit findings (read-only sweep)

Every `src/**/*.ts*` and `test/*.ts` was read for this appendix. Findings are `{ severity, file:line, problem, proposed_fix }`,
ranked correctness > reliability > TUI > organization. Each entry carries an ID (`A-<n>`) used to track resolution or waiver in later
workstream sections; nothing below is silently dropped. `[waived: <reason>]` marks findings intentionally left as-is; every other
finding names the workstream that resolves it. Line numbers refer to the tree at the Phase 1 commit.

### A. Correctness

- **A-1 (high) — `src/runtime/controller.ts` line 197 & line 881 (at audit time) — compaction misses are double-counted.** A no-op compaction reported via
  `session.compaction.ended` increments `loopCompact.misses` (the ended-event path), and the next armed iteration's settle increments the
  same pending request again (the arm path), so one physical unlanded compaction consumes two of the four misses and forces the re-request
  and the "Compaction pending" notice an iteration early. Proposed fix: single-source miss accounting — the arm-time settle must not count a
  pending request whose ended-event path already counted it (mark the pending with the count time/flag), or drop the ended-event increment
  and let arms count alone. Decide in the fix workstream and pin with a test: one no-op ended event + one arm = misses exactly 1.
  Resolution: Workstream AC — single-source accounting via the `missesCountedAtEvent` one-shot flag; pin test added (fails pre-fix, passes post-fix).
- **A-2 (medium) — `src/runtime/controller/evaluation.ts:365` — planner-armed conditions bypass the configured length limit.**
  `Prompt.parseNextCondition(reply)` is called with the library default (2000 chars) while user-set conditions respect
  `config.maxConditionChars`. A `maxConditionChars: 100` configuration still arms 2000-char planner conditions.
  Proposed fix: pass `config.maxConditionChars` (clamped to the parser's accepted range) as `maxChars`.
  Resolution: Workstream AF — configured limit passed through; behavior note recorded there.
- **A-3 (medium) — `src/runtime/rpc-handlers.ts:49` — the read-only `list` RPC fans out host side effects.** When the in-memory list is empty,
  `list()` calls `controller.restore()`, which adopts records AND queues a boundary-compaction request at the host for every active goal.
  A client asking "what goals exist" can ask the host to compact sessions it does not even render.
  Proposed fix: split restore into adopt (pure) vs adopt+boundary-fan-out; the RPC read path adopts without requesting compaction.
  Resolution: Workstream AG — `restore({ boundaryCompact: false })`; RPC list is adopt-only.
- **A-4 (medium) — `src/runtime/controller/lifecycle.ts:83-119` — `restore()` requests a boundary compaction for plain (non-loop) goals.**
  The `loopEnabled` check is absent: any active record, including a plain `/goal`, gets a boundary compaction after a restart. This
  contradicts the documented discipline that plain goals never reach the boundary-compaction path (see `COMPACT_MISS_CAP` comment in
  `src/core/foundation/types.ts`). Proposed fix: restrict the restore-time fan-out to `record.loopEnabled` records (or document plain-goal compaction at restore if intended); pin with a test.
  Resolution: Workstream AJ — fan-out restricted to armed loops; plain goals never compact at restore.
- **A-5 (medium) — `src/runtime/controller/evaluation.ts:365-380` — the repeat-condition guard is punctuation-sensitive.** The loop's
  `completed` normalization strips whitespace and lowercases, but does not strip punctuation, so a planner offering
  `"Fix the flaky test."` after `"fix the flaky test"` was completed arms the same work again — the exact failure mode the guard exists
  to stop ("keeps offering the already-completed condition" never fires on near-identical strings). Proposed fix: normalize more
  aggressively (collapse all non-alphanumeric runs to one space, trim) before the `completed` comparison; pin with a test.
  Resolution: Workstream AH — non-alphanumeric runs collapse to one space (unicode aware); punctuation-drifted repeats rejected.
- **A-6 (low) — `src/core/ui/format.ts:24-28` — `formatTokens` rolls over badly at the million boundary.** `999_999` renders as `"1000k"`
  (the `< 1_000_000` branch never falls through to the `M` format). Proposed fix: round-then-compare or special-case values whose
  rounded form exceeds the unit, e.g. compare `n >= 999_500` for the `k` branch. Cosmetic, one-line fix + test.
  Resolution: Workstream AE — round-then-compare; pin test added (fails pre-fix, passes post-fix).
- **A-7 (low) — `src/runtime/controller/events.ts:113-125` — tool calls zeroed before the stale check.** `onExecutionSucceeded` clears
  `runtime.toolCalls = 0` before the `background.busy` await; when the record went stale meanwhile the counts are silently lost rather
  than carried. Benign (the evaluation is dropped anyway) — waived: no observable behavior beyond a dropped, superseded turn.

### B. Reliability

- **A-8 (medium) — `src/runtime/controller.ts` line 253 (at audit time) — `set()` does not await the initial `commit(record)`.** A crash immediately after
  `/goal` returns can lose the just-set record even though `set()` is async and `commit()` returns a promise. Same pattern in
  `onUserPrompt`, `evaluationFailed`, `handleFailure` (intentional fire-and-forget there, results superseded by the next commit) — but the
  set path is the one place a lost write silently un-sets the goal. Proposed fix: `await this.commit(record)` in `set()`.
  Resolution: Workstream AI — set() awaits the initial commit; pin test added.
- **A-9 (medium) — `src/runtime/store.ts:63-66`, `src/runtime/controller/transitions.ts:142-201` — `finish()` re-saves the record via
  `store.save` directly, bypassing `commit()`'s no-op cache.** The final spend snapshot is written with the pre-`final` serialized string
  still in `lastCommit`; correctness survives (the next identical `commit()` re-saves), but the cache invariant "lastCommit mirrors the
  durable state" is broken. Proposed fix: route the final save through `commit()` (set `record.final` then `await this.commit(record)`).
  Resolution: Workstream AK — snapshot re-save routes through commit; no-op cache invariant restored.
- **A-10 (low) — `src/runtime/controller/transitions.ts:142-201` — final spend snapshot is fire-and-forget with no retry.** If the snapshot save
  fails it is only logged; the record on disk lacks `final` and `/goal` history loses spend. Acceptable: the error is logged and the
  snapshot is best-effort — waived with reason (spend snapshot is informational, not load-bearing for loop correctness).
- **A-11 (low) — `src/tui.tsx` — `entries()` map is never pruned.** Sessions that go terminal (or are deleted) stay in the map for the
  life of the TUI process; the 15s tick only exempts non-active goals from re-rendering, so memory still grows. Proposed fix: drop
  entries whose goal is null and not referenced by an open dialog, or cap the map.
  Resolution: Workstream AS — `src/core/telemetry/entries.ts`; inline prune in `put`; open-dialog session is always kept; live goals never evicted.
- **A-12 (low) — `src/runtime/controller.ts` — `loopHistory` grows without bound.** Every iteration appends a `LoopEntry` (condition +
  summary, ~1–2 KB) and every `commit()` `structuredClone`s the whole record, making persistence O(n²) in loop lifetime. Proposed fix:
  no functional change required for correctness, but note; waive formal trimming unless a measured problem appears (history is user-visible
  and drives TUI rendering).
  Resolution: Workstream XXXV — `loopHistory` is bounded (`MAX_LOOP_HISTORY_ENTRIES = 50`, drops counted on `loopHistoryDropped`); the
  persisted record and every snapshot clone are now O(bounded). This finding's "waive" stand was superseded when the cap landed.
- **A-13 (low) — `src/core/foundation/types.ts:352` — stale comment: "Consecutive iterations with zero tool calls; two pause the loop."** Armed
  loops never pause (recorded, never a pause, one notice). Stale comment contradicts the never-pause policy and `loop.test.ts`.
  Proposed fix: rewrite the comment.
  Resolution: Workstream AN — comment rewritten to match the never-pause policy.
- **A-14 (low) — `src/runtime/events.ts:16` — `type Data = Record<string, any>`.** An `any` leak across the event boundary; malformed
  payloads are only destructured defensively at read sites. Proposed fix: `Record<string, unknown>` + a tiny guard helper (or keep `any`
  contained to this file and document).
  Resolution: Workstream AO — `Record<string, unknown>` + `asRecord` guard; closure-narrowing gap fixed.

### C. Event routing / async

- **A-15 (low) — `src/runtime/events.ts:60-63` — inconsistent safety discipline.** `session.execution.succeeded` wraps
  `background.executionEnded` in `safe()` but relies on `.catch(fail)` for the async controllers; `session.compaction.ended` likewise.
  Ordering is correct (noteCompactionEnded before onCompactionLanded) and every async arm has a `.catch`, so no unhandled rejection — but
  the style split invites drift. Proposed fix: one `guard`/`awaitSafe` helper used uniformly; keep `.catch(fail)` and drop `safe()` or vice versa.
  Resolution: Workstream AP — single `guard`; `safe()` removed; drift pin added.
- **A-16 (low) — `src/index.ts` — events emitted during the reconnect gap are lost.** A dropped stream is re-established with backoff but
  events between drop and reconnect are never replayed, so a missed `execution.succeeded` silently parks the goal (no evaluation runs)
  until the next event for that session. Proposed fix: document the limitation (best possible without host replay support); waive code change.
- **A-17 (low) — `src/core/coordinator/git.ts:findRepository` — walks to filesystem root on every policy resolution.** Bounded and cached by the OS
  per process, fine at plugin setup; waived for cost (one call per session).

### D. Math / formatting

- **A-18 (low) — `src/core/judging/context-size.ts` — estimate is `input + cache.read + cache.write`.** Correct for Anthropic-style accounting
  (input excludes cache reads); under-counts providers whose `input` already includes cache reads. Documented in the file header; waive:
  no provider-agnostic way to disambiguate, and the compaction thresholds are heuristic anyway.
- **A-19 (low) — `src/core/telemetry/history.ts:paceEstimate` — pace is the mean of completed iterations only.** A slow first iteration inflates the
  estimate for the rest; documented behavior. Waive with reason (estimate, not gate).
- **A-20 (low) — `src/core/telemetry/history.ts:durationShares` — percentages may sum to ≠100.** Documented ("may sum to ~100"); waive with reason.
- **A-21 (low) — backoff curve drift: `evaluationFailed` uses `x3`, `handleFailure`/`loopAdvance` retry use `x4`.** Two different
  exponential bases in one file with no stated rationale. Proposed fix: one shared backoff helper (`RETRY_BASE_MS * base ** n`, capped), or a
  comment stating the intentional difference.
  Resolution: Workstream AM — shared `backoffMs` helper; the two curves documented; byte-compatible.
- **A-22 (low) — `src/core/ui/format.ts` / `src/tui.tsx` — `1000k` rollover** (same as A-6; listed once here, fixed once).
  Resolution: Workstream AE — the A-6 fix.
- **A-23 (low) — `src/core/telemetry/history.ts:renderPips` — pips render only for caps 1–8** and vanish for larger caps; intentional compactness,
  documented. Waive with reason.

### E. State machine / TUI / organization

- **A-24 (low) — `src/runtime/controller.ts` `onUserPrompt` — the cap-paused warning fires on every user message.** While a plain goal is
  paused at the turn cap, each prompt re-notifies "Goal paused at turn cap" — the one-courtesy-notice-per-event-kind discipline is not kept.
  Proposed fix: one-shot flag (runtime boolean) so the notice fires once per pause.
  Resolution: Workstream AL — `capFreezeNotified` runtime flag; one warning per freeze.
- **A-25 (low) — `src/status-dialog.tsx` & `src/tui-history.tsx` — `const LABEL = 10` duplicated.** Hoist into `src/core/telemetry/history.ts` (pure,
  importable) or a shared `LABEL` export.
  Resolution: Workstream AD — hoisted as `LABEL` in `src/core/telemetry/history.ts`, imported by both.
- **A-26 (low) — `src/runtime/controller/evaluation.ts:485`, `src/runtime/compactor.ts`, `src/core/foundation/types.ts` — magic numbers duplicated across
  files:** `10_000` (boundary floor, inline twice in `contextDropped`, and `BOUNDARY_MIN_TOKENS` in compactor), the `0.6` drop factor,
  `120_000` (`REANCHOR_MIN_INTERVAL_MS` vs `REQUEST_COOLDOWN_MS`), `10 * 60_000` (the restore-time landed cooldown). Proposed fix: a small
  `src/core/foundation/constants.ts` (or exports from `types.ts`) shared by controller and compactor.
  Resolution: Workstream AQ — `src/core/foundation/constants.ts`; zero magic-number duplication left.
- **A-27 (low) — `src/core/foundation/config.ts` — `maxRetries` is dead surface.** Retained "for compatibility", gates nothing, advertised in config
  docs. Proposed fix: keep the key parsing (backward compat) but flag in docs as inert, or remove with a SPEC/docs note; never silently drop.
  Resolution: Workstream AR — parsing retained, docs flag inert on all surfaces; superseded mentions noted as design history.
  [SUPERSEDED 2026-11-23: `maxRetries` gates again — `src/runtime/controller/evaluation.ts:502,526` settle the goal as
  `failed` when the cap is reached, `config.ts` and `docs/config.html` describe it as active, and
  `test/runtime/controller-retry-failures.test.ts:25,122` pin that behavior. `docs/runtime.html` now matches.]
- **A-28 (low) — `src/tui.tsx:goalsEqual` — JSON.stringify comparison of the whole snapshot on every `put`.** O(record size); fine at 20
  verdicts, quadratic in loop lifetime as history grows. Waive (folds into A-12 if history is ever capped; both caps landed — XXXV
  `loopHistory` 50, XXXVI verdict trail 20 — so the record size, and this comparison, is bounded).
- **A-29 (low) — `src/core/prompts/judge.ts:isFuzzyCondition` — arbitrary keyword list ("rabbit", "look like").** Heuristic by design; waive with
  reason, but the list should move behind a named constant if it ever grows.
- **A-30 (low) — `src/runtime/events.ts:RecentIds` — eviction deletes oldest inserted; correct.** Not a bug; noted so the audit shows it was
  checked. Waive.

### Fix order (correctness → reliability → TUI → organization)

1. A-1 (miss double-count) → 2. A-25 (labels, trivial) → 3. A-6/A-22 (formatTokens rollover) → 4. A-2 (planner maxChars) →
5. A-3 (RPC list side effect) → 6. A-5 (normalize punctuation) → 7. A-8 (set() await) → 8. A-4 (restore plain-goal compact) →
9. A-9 (finish() via commit()) → 10. A-24 (cap-paused one-shot) → 11. A-21 (backoff helper) → 12. remaining low/org items as separate
workstreams, each landing with `bun run check` green.

### Waivers (explicit, one line each)

A-7 (counts dropped with the superseded turn; no behavior), A-10 (spend snapshot best-effort), A-16 (no host replay support), A-17 (bounded
one-shot walk), A-18 (provider accounting is ambiguous), A-19 (documented heuristic), A-20 (documented rounding), A-23 (compact footer by design),
A-28 (folds into A-12; fold-in condition resolved — XXXV/XXXVI caps), A-29 (heuristic by design), A-30 (verified correct).
A-12 was waived here in the Phase-1 wave but the waiver was superseded when Workstream XXXV bounded `loopHistory`; see A-12's resolution above.

### Restore-vs-arm lease grid (Phase 1 item 2)

`restore()` fans out a boundary compaction for every active record (A-4), and the armed loop's settle re-checks the same pending marker at
every arm — the two never stack because `loopCompact.landedAt`/`misses` persist on the record; restore skips a pending request and a landing
newer than 10 minutes. The double-count (A-1) is the one real defect in this grid. `adoptRestored` is re-entrant-safe (`goals.has` short-circuit) and is reached only from the bulk `restore()` now — RPC reads peek and never adopt. A concurrent `adoptRestored` pair can both pass the `has` check and both adopt the same record — benign (in-memory normalization only since Workstream HH; idempotent) — noted, not fixed.

### Epoch staleness sweep (Phase 1 item 2)

Checked on every await in `controller.ts`: `onCompactionLanded` re-reads `this.goals.get(sessionID) !== record` after the estimate await;
`evaluate` re-checks after `session.usage` and after the evaluator/verify awaits; `loopAdvance` re-checks after the summarize, planner and
boundary-compact awaits; `checkin` re-checks after the busy await; `verifyMet` relies on the trailing `stale()` in `evaluate`. No await lacks a
post-await staleness gate. The one soft spot is `reanchor()` (synchronous, reads the record without a guard) — safe only because every call site
is already post-gate; noted for the Phase 3 sweep.

## Verification notes

The gates below are the machine-readable backstops for the claims in this file, each cited at the line
where its contract is defined in the current tree:

- `script/gate/spec-check.ts:100,110` compute counts at gate time from `npm pack --dry-run --json` and `bun test`; there is no stored `files=N tests=N` marker. `npm pack` and `bun test` supply the reality they check.
- `script/gate/invariant-sweep.ts:47-53` requires this file alongside the changelog for `src/core`/`src/runtime`
  behavior changes; the git startup bootstrap also seeds the maintenance scaffold (`GLOSSARY.md`, `CONVENTIONS.md`, a starter ADR, `script/check-boundaries.mjs`, and a once-only AGENTS pointer) pinned by `test/core/maintenance-scaffold.test.ts`.
- `test/docs/docs-line-refs.test.ts:70` requires at least 20 `file.ts:N` citations from this file and keeps the
  frozen Appendix A refs structurally honest.
- `test/spec/spec-intro-glyphs.test.ts:15` reads the intro above and pins the shipped glyphs and menu wording.
- `test/spec/spec-role-split.test.ts:24` caps this file at 2,070 lines and keeps each workstream heading in
  exactly one of the two SPEC files.
- The goal-declared verify matrix is retired with the server goal runtime, and
  `test/core/verify-matrix-goal-declared.test.ts` guards that its module cannot be imported back.
  The surviving evidence code verifies records only.

## Recent workstreams
## Provider-compaction divider — a plugin-only fix (provider-compaction-self-contained, 2026-11-24)

The upstream host TUI renders a completed compaction carrying `native.messages` as
`── Provider compaction ──`. There is no slot, theme token or config key for that divider, so a plugin
cannot rename the text. Editing `~/Projects/opencode` or the installed binary would fix the string but
would write outside this repo and would not survive a reinstall, so neither is an acceptable fix. The
plugin therefore avoids the condition that produces the label.

- `src/index.ts`: `COLD_REPLAY` no longer installs `native: { messages: [] }` for `/reset-context` and
  cold boundary compactions. It stores `{ summary: "", metadata: { recent: "" } }` instead. The host's
  transcript builder takes the summary branch (`to-llm-message.ts`, `case "compaction"`) and replays an
  empty `<conversation-checkpoint>`; no conversation messages reach the next request, so the reset is
  still a cold start. `metadata.recent` is explicit because `SessionRecentText.kept()` reads it.
- Because `native.messages` is absent, the upstream condition
  `status === "completed" && native?.messages` is false and the divider shows the host's generic
  `Compaction` label instead of `Provider compaction`. The installed binary and host checkout are not
  touched: the plugin keeps working against an upstream OpenCode and across reinstalls.
- The plugin ships no host-patch code or data: `src/core/opencode-labels.ts`,
  `patches/context-cleared.patch`, `test/opencode-labels.test.ts` and the `patch-host` CLI command were
  removed. `test/cold-replay.test.ts` pins the host condition, the checkpoint shape and the absence of
  out-of-directory patch hooks.

Verified 2026-11-24: the installed binary stays upstream (`opencode v2.4.1`, one old divider literal,
zero `Context Cleared` strings); `bun run check` passes; a live tmux TUI `/reset-context` no longer
renders the `Provider compaction` divider.

## Workstream evaluator-parent-planner-target — the evaluator judges the goal-owning parent, not worker subagents (2026-11-24)

With `/goal` or `/loop` active, every descendant `session.execution.succeeded` that had no goal record of its
own triggered `evaluateWorkUnit`, which spawned a verdict against the child transcript and, on `not_met`, injected a
`goal · subagent … · turn N` continuation steer. Worker subagents (Explore, general, and so on) were therefore judged
and re-steered regardless of the armed goal, which stole turns from the parent and moved the goal pill onto the child.
The bundled Planner subagent is the only subagent goal-loop itself spawns; its distilled condition and scope reach the
rubric through `armedPlanScopes`, not through a verdict.

`onExecutionSucceeded` now returns for any session without an active goal of its own. A subagent's completion ends only
its own execution; the harness injects its report back into the parent, whose turn is then judged from the parent's
transcript. The work-unit plumbing (`evaluateWorkUnit`, `goalOwnerFor`, `WorkUnitVerdictEntry`, `workUnitAborts`,
`workUnitJudged`, `EvaluationRequest.ownerSessionID`) is removed, so no child session can own a verdict or a verdict
child any more.

Verification: `test/controller.test.ts` pins that descendant completions spawn no verdict, no continuation steer and
no history entry, and that the parent's turn is judged from the parent session alone; `test/plugin.test.ts` pins that
verdict-child affinity is keyed to the parent and that no owner-routing plumbing remains. Full `bun run check` green.

## Abstain on an incomplete verdict request (evaluator-empty-request-abstain, 2026-11-24)

The empty-request trigger is **harness-owned**: the repo cannot arm an empty condition (`parse.ts`,
`GoalController.command`), and the host assembles the judge child's model request (`src/index.ts` `spawnEvaluator`).
A bare `<goal-evaluation>` with no `<condition>`, no fresh evidence or live sessions used to be judged anyway:
`nativeVerdict` fell through to a fail-closed `not_met` on a missing condition, and an empty parent digest was
replaced by a placeholder and still sent to the judge. Both moved goal state on a request with nothing to judge.

`src/core/judging/evaluation-gate.ts` is the single guard predicate, applied at the earliest in-repo point where all
three signals coexist — `nativeVerdict` (`src/index.ts`), before the judge child is spawned, so no verdict text
is generated at all. `evaluationAbstention({ condition, hasFreshEvidence, activeSessions })` returns
`empty-condition`, `no-fresh-evidence` or `active-sessions`, in that order; any other input is judged normally.
The `condition` input is optional: a harness-injected bare request that omits the field entirely abstains as
`empty-condition` rather than throwing a `TypeError` that would fail closed and pause the goal.
`GoalController.evaluate` repeats the cheap signals before writing its pending marker (`isActive` wraps
`background.busy`, fail-closed on a failed check), and on a returned abstention deletes that marker and settles
nothing: no turn, history, verdict, terminal state or continuation steer changes. `Evaluator.evaluate` passes
the abstention straight through, so no consensus vote runs either.

Genuine `met`/`not_met`/`impossible` paths are byte-for-byte unchanged: they carry no `abstain` field and keep
their exact prompt, reason and state transitions. Regression tests: `test/evaluation-gate.test.ts` pins the
predicate and its precedence; `test/evaluator.test.ts` pins pass-through with no generation or second vote;
`test/controller.test.ts` pins zero goal-state mutation on an abstention.

### Explicit empty condition echo fails closed (empty-condition-echo-fails-closed, 2026-11-24)

`echoedCondition()` treated an explicitly empty echo (`"condition": ""`) the same as an absent echo field, so a
verdict produced from a harness-injected bare `<goal-evaluation>` request could be accepted as this turn's verdict
with no condition of its own. It now returns `""` for a present-but-empty field while still returning `undefined`
when no echo field exists, and `verdictFromNativeReport()` rejects the empty echo as a stale condition whenever an
expected condition is supplied. A judge that genuinely omits the echo remains accepted — rejecting every echo-less
verdict previously stalled the loop with `not_met` on every turn. No other caller or exported shape changes.

Verification: `test/core.test.ts` pins both forms (strict JSON and JSON-ish fallback) of the empty echo returning
`""`, plus the fail-closed verdict and the still-accepted omitted echo; focused suite 186 pass / 0 fail.

### Two comment-only corrections (dossier-find-doc-comments, 2026-11-24)

`iterationList`'s doc named four record tables but claimed five renderers; the seal table was omitted from the list.
The JSDoc for `FindSegment` in `src/core/ui/find.ts` was separated from the interface by the `memoizeBounded` import,
orphaning it. Both are comment-only: no exported signature, condition or rendered byte changes.

### One comment-only pass-count correction (telemetry-pass-count-doc, 2026-11-24)

Two comments in `src/core/telemetry/outcome-telemetry.ts` described `normalizeReasonUncached` as six regex passes; the
function has five `.replace()` calls. The wording now matches the code. No behavior or signature changes.

## Active-sessions abstention arms the drain deferral (active-sessions-abstention-drain, 2026-11-25)

A judge withheld by `evaluationAbstention({ activeSessions: true })` used to drop the turn: the controller deleted
`pendingEvaluation`, emitted, and returned without any deferral state. `onBackgroundDrained()` skips runtimes with no
`deferredSince`, so when the workers finished there was no re-evaluation — the goal waited for a parent prompt that
might never come. That broke the same "defer until no subagents are running" contract the busy gate implements.

The abstain branch now treats `active-sessions` like a busy deferral: it re-checks `busy()` and either arms `defer()`
(workers still running), calls `scheduleBusyRetry()` (check failed), or judges the same turn again if the workers
drained in between. The turn's tools are carried through each path. Other abstentions (`empty-condition`,
`no-fresh-evidence`) keep the original wait-for-next-turn behavior; no verdict or turn state is mutated on the
abstain itself.

Verification: `test/controller.test.ts` fails on the old controller (no `waitingSince`, no drain re-evaluation) and
passes with the fix; it asserts the turn stays at 0 turns with no verdict, then reaches `achieved` from
`onBackgroundDrained()` with the original tool work carried.

### Subagent result reports cannot retrigger a finished goal (terminal-injection-dedupe, 2026-11-25)

A completed child's `<background-result kind="subagent">` rides every later request after a goal ends, so each looked like
fresh work: stale report -> "no new condition" -> end turn -> same report injected again. `src/core/prompts.ts` exports
`backgroundResultID` (kind-gated, keyed by `sessionID`, flat `text` or `content` parts); the `src/index.ts` hook strips all reports when
no goal is live, marks even stripped ids as stale, admits each fresh id once while live with the goal strips' splice-back
contract, and keeps them out of the trailing-user repair. `TERMINAL_REMINDER` calls injected reports stale history.

## Agent-to-agent messaging (agent-messaging, 2026-11-25)

Registered inside plugin `setup()`, so `goal_msg_send` / `goal_msg_read` and the unread hint exist only while the
goal-plugin is enabled. The same `setup()` registers `tab_new`, which creates a top-level session in-process (`ctx.session.create` with `parentID: null`) and optionally queues its first prompt (`ctx.session.prompt`, `delivery: "queue"`), replacing the agent's double-CLI-spawn `bun run tabs new` path (no `execFileSync`, password read or HTTP); `script/diag/tabs.ts` stays the human roster/attach. Probe mode and an empty title are refused before creating anything. The new tab inherits the calling session's current model: `ctx.session.get` on the tool-call `sessionID` reads `model`, and its `providerID`/`id`/`variant` is passed to `ctx.session.create` as `model`, so a live tab runs on the same model as the session that spawned it rather than a fixed host default; when the caller has no active model or the read fails, `model` is omitted and the host default applies. An agent's address is its parent session id: a worker resolves `parentID`, a top-level session uses its own id, so each parent is both sender and receiver. Messages live under
`goal/msg/v1/<parentSessionID>`, carry `from`/`to`/`text`/`at`, cap at 100, are serialized per inbox and drained
on read; a failed inbox read propagates instead of reporting an empty inbox, so a send cannot overwrite queued mail and the context hook's fail-closed unread retry is live; the hook shows a one-line unread nudge without copying bodies into model context; probe mode drops writes.
`test/messaging.test.ts` plus plugin tests cover routing, two-way flow, concurrency, cap and the hint. Sending resolves
`to` through the same `agentIdFor` the reader and the unread hint use, so an id addressed as a worker lands in the
inbox its owner drains; every real message steers a one-line wake into the recipient's running turn (`delivery: "steer"`), including while it is busy, so it is seen immediately instead of at turn end; a refused wake falls back to the owner
session and is retried on the next message to that address (capped at three attempts), and the tool reports `wake failed` when no session accepted it; ack-only mail is stored but inert.

## Per-slug workstream notes (append-only)

Each lease writes its workstream prose into its OWN anchor below and never edits another slug's block.
`bun script/diag/spec-anchors.ts ensure <slug>` inserts a zero-line empty anchor idempotently; `append <slug> <file>`
rewrites only that block (single-line prose stays inline); `check` validates balanced, unique anchors and the
line cap. Disjoint anchors plus `merge-next --wait` auto-rebase mean parallel SPEC.md commits land without a
hand-resolved conflict. A lease need not touch this file at all: prose in `.goal-loop/spec-pending/<slug>.md`
satisfies the SPEC gate and merge-next's `docs-auto` folds it into the slug's anchor on the merged tree.
When this file passes 1,900 lines, the oldest per-slug blocks archive automatically down to 1,750 lines
to `specs/archive/workstreams.md` (`spec-anchors` locally, merge-next's `docs-auto` on the merged tree) — never
by hand; 2,070 lines remains the hard cap. Counts are not stored here —
`script/gate/spec-check.ts` derives them at gate time.

<!-- per-slug-workstreams:start -->
### Follow-up (parent-summary-reaches-judge) — the parent's final report now rides beside tool evidence into the judge (2026-11-26). `renderParentSummary` kept tool output but dropped every text block whenever the turn ran tools, so the parent's final answer — the only place it says which lease a merge landed — never reached the judge; ambiguous tool output was read as a failed condition. The final assistant report is now kept beside tool evidence as `[parent report]`, while narration from earlier assistant messages stays dropped so prior conditions cannot be re-imported. `test/core.test.ts` pins both the new delivery and the retained stale-narration guard.
### Follow-up (goal-flow-e2e-reliability) — the arm-time planner tags its reused child as the planner for that generation, so the router no longer mistakes its completion for an evaluator wake and drops the first /goal work turn; the no-new-gap gate now compares distinctive tokens after removing shared instruction scaffolding, so different artifacts in the same goal template are no longer refused as duplicates while exact and subset repeats still are.
### Follow-up (loop-recovery-survives-succeeded-epoch) — a `met` verdict's loop-advance retry now survives a second injected wake with an intervening execution.succeeded (2026-11-26). `invalidate()` carries the retry's epoch marker forward, but `onExecutionSucceeded()` bumps the epoch directly; the marker then lagged by one and the next wake's invalidate erased the timer, leaving the loop `active` on v1 with no version 2 planned. The direct bump now refreshes the marker too. `test/loop.test.ts` pins that version 2 is armed after the two-wake sequence.
  <!-- workstream:auto-docs-on-merge:start --><!-- workstream:auto-docs-on-merge:end --><!-- workstream:clean-code-habits:start --><!-- workstream:clean-code-habits:end --><!-- workstream:cleancode-hygiene:start --><!-- workstream:cleancode-hygiene:end --><!-- workstream:auto-merge-flow-src-test-docs-agents-md-spec-md:start --><!-- workstream:auto-merge-flow-src-test-docs-agents-md-spec-md:end --><!-- workstream:ignore-agents-tasks:start --><!-- workstream:ignore-agents-tasks:end --><!-- workstream:merge-wake-failed-checks:start --><!-- workstream:merge-wake-failed-checks:end --><!-- workstream:merge-done-abort-prefix-and-lock:start --><!-- workstream:merge-done-abort-prefix-and-lock:end --><!-- workstream:loop-stays-in-current-session:start --><!-- workstream:loop-stays-in-current-session:end --><!-- workstream:tab-new-inherit-session-model:start --><!-- workstream:tab-new-inherit-session-model:end --><!-- workstream:check-dist-symlinked-node-modules:start --><!-- workstream:check-dist-symlinked-node-modules:end --><!-- workstream:local-context-daemon:start --><!-- workstream:local-context-daemon:end --><!-- workstream:scaffold-wiring-clean-tree:start --><!-- workstream:scaffold-wiring-clean-tree:end --><!-- workstream:goal-review-hidden-failures-hygiene:start --><!-- workstream:goal-review-hidden-failures-hygiene:end --><!-- workstream:goal-review-findings:start --><!-- workstream:goal-review-findings:end --><!-- workstream:merge-wake-host-busy:start --><!-- workstream:merge-wake-host-busy:end --><!-- workstream:merge-holder-field-sed-injection:start --><!-- workstream:merge-holder-field-sed-injection:end --><!-- workstream:queue-json-string-interpolation:start --><!-- workstream:queue-json-string-interpolation:end --><!-- workstream:planner-failed-generation-fallback:start --><!-- workstream:planner-failed-generation-fallback:end --><!-- workstream:goal-always-plan-park:start --><!-- workstream:goal-always-plan-park:end --><!-- workstream:evaluator-not-during-planning:start --><!-- workstream:evaluator-not-during-planning:end --><!-- workstream:evaluator-scheduled-retry-split:start --><!-- workstream:evaluator-scheduled-retry-split:end --><!-- workstream:preserved-count-source-only:start --><!-- workstream:preserved-count-source-only:end --><!-- workstream:prune-test-readme-indexes:start --><!-- workstream:prune-test-readme-indexes:end --><!-- workstream:dossier-attest-sha-dedupe-spelling:start --><!-- workstream:dossier-attest-sha-dedupe-spelling:end --><!-- workstream:update-project-scope-fallback:start --><!-- workstream:update-project-scope-fallback:end --><!-- workstream:standby-tick-ignores-teardown:start --><!-- workstream:standby-tick-ignores-teardown:end --><!-- workstream:work-watcher-per-session-idle-clocks:start --><!-- workstream:work-watcher-per-session-idle-clocks:end --><!-- workstream:dialog-notice-stale-session:start --><!-- workstream:dialog-notice-stale-session:end --><!-- workstream:work-loop-wake-resume:start --><!-- workstream:work-loop-wake-resume:end --><!-- workstream:standby-tick-bounded-awaits:start --><!-- workstream:standby-tick-bounded-awaits:end --><!-- workstream:work-trigger-proactive:start --><!-- workstream:work-trigger-proactive:end --><!-- workstream:coordinator-gnu-mv-portability:start --><!-- workstream:coordinator-gnu-mv-portability:end --><!-- workstream:docs-changelog-bare-prose-after-footer:start --><!-- workstream:docs-changelog-bare-prose-after-footer:end --><!-- workstream:intent-timers-and-activity-leak:start --><!-- workstream:intent-timers-and-activity-leak:end --><!-- workstream:coordinator-readme-merge-next-contract:start --><!-- workstream:coordinator-readme-merge-next-contract:end --><!-- workstream:verify-matrix-has-typed-scoped:start --><!-- workstream:verify-matrix-has-typed-scoped:end --><!-- workstream:invariant-sweep-narrow-scope:start --><!-- workstream:invariant-sweep-narrow-scope:end --><!-- workstream:host-child-orphan-sessions-fix:start --><!-- workstream:host-child-orphan-sessions-fix:end --><!-- workstream:keymap-empty-catch-blocks:start --><!-- workstream:keymap-empty-catch-blocks:end --><!-- workstream:mirror-remove-blocks-convergence:start --><!-- workstream:mirror-remove-blocks-convergence:end --><!-- workstream:e2e-poll-transient-retry:start --><!-- workstream:e2e-poll-transient-retry:end --><!-- workstream:e2e-os-free-port:start --><!-- workstream:e2e-os-free-port:end --><!-- workstream:e2e-signal-log-flush:start --><!-- workstream:e2e-signal-log-flush:end --><!-- workstream:loop-compact-zero-keep:start --><!-- workstream:loop-compact-zero-keep:end --><!-- workstream:harness-ctx-shadowing:start --><!-- workstream:harness-ctx-shadowing:end --><!-- workstream:loop-lock-timeout-unlink:start --><!-- workstream:loop-lock-timeout-unlink:end --><!-- workstream:local-context-live-socket-guard:start --><!-- workstream:local-context-live-socket-guard:end --><!-- workstream:coordinator-preserve-ignored-files:start --><!-- workstream:coordinator-preserve-ignored-files:end --><!-- workstream:release-checklist-stale:start --><!-- workstream:release-checklist-stale:end --><!-- workstream:hud-keymap-log-errors:start --><!-- workstream:hud-keymap-log-errors:end --><!-- workstream:tui-empty-catches-log:start --><!-- workstream:tui-empty-catches-log:end --><!-- workstream:tui-context-rows-wires-guard:start --><!-- workstream:tui-context-rows-wires-guard:end --><!-- workstream:tui-presentational-catches-log:start --><!-- workstream:tui-presentational-catches-log:end --><!-- workstream:tui-chrome-nav-log-errors:start --><!-- workstream:tui-chrome-nav-log-errors:end --><!-- workstream:dialog-chrome-log-errors:start --><!-- workstream:dialog-chrome-log-errors:end --><!-- workstream:dialog-body-log-errors:start --><!-- workstream:dialog-body-log-errors:end --><!-- workstream:notice-cache-log-errors:start --><!-- workstream:notice-cache-log-errors:end --><!-- workstream:rpc-pump-log-errors:start --><!-- workstream:rpc-pump-log-errors:end --><!-- workstream:store-load-log-errors:start --><!-- workstream:store-load-log-errors:end --><!-- workstream:rpc-get-log-errors:start --><!-- workstream:rpc-get-log-errors:end --><!-- workstream:work-wake-claim-log-errors:start --><!-- workstream:work-wake-claim-log-errors:end --><!-- workstream:session-get-log-errors:start --><!-- workstream:session-get-log-errors:end --><!-- workstream:close-closed-backlogs:start --><!-- workstream:close-closed-backlogs:end --><!-- workstream:planner-model-lookup-log-errors:start --><!-- workstream:planner-model-lookup-log-errors:end --><!-- workstream:host-child-remove-log-errors:start --><!-- workstream:host-child-remove-log-errors:end --><!-- workstream:judge-pin-behavioral-slice:start --><!-- workstream:judge-pin-behavioral-slice:end --><!-- workstream:local-context-daemon-insert-log-errors:start --><!-- workstream:local-context-daemon-insert-log-errors:end --><!-- workstream:merge-next-file-split:start --><!-- workstream:merge-next-file-split:end --><!-- workstream:queue-loop-tick-log-errors:start --><!-- workstream:queue-loop-tick-log-errors:end --><!-- workstream:standby-idle-probe-log-errors:start --><!-- workstream:standby-idle-probe-log-errors:end --><!-- workstream:backlog-closure-evidence:start --><!-- workstream:backlog-closure-evidence:end --><!-- workstream:host-busy-probe-log-errors:start --><!-- workstream:host-busy-probe-log-errors:end --><!-- workstream:background-parent-log-errors:start --><!-- workstream:background-parent-log-errors:end --><!-- workstream:backlog-harvest-apply:start --><!-- workstream:backlog-harvest-apply:end --><!-- workstream:live-records-scan-log-errors:start --><!-- workstream:live-records-scan-log-errors:end --><!-- workstream:session-reports-scan-log-errors:start --><!-- workstream:session-reports-scan-log-errors:end --><!-- workstream:checkin-busy-log-errors:start --><!-- workstream:checkin-busy-log-errors:end --><!-- workstream:advancement-ledger-log-errors:start --><!-- workstream:advancement-ledger-log-errors:end --><!-- workstream:learning-tail-read-log-errors:start --><!-- workstream:learning-tail-read-log-errors:end --><!-- workstream:learning-terminal-ids-log-errors:start --><!-- workstream:learning-terminal-ids-log-errors:end --><!-- workstream:host-config-log-errors:start --><!-- workstream:host-config-log-errors:end --><!-- workstream:queue-stop-log-errors:start --><!-- workstream:queue-stop-log-errors:end --><!-- workstream:coordinator-state-log-errors:start --><!-- workstream:coordinator-state-log-errors:end --><!-- workstream:failure-artifact-log-errors:start --><!-- workstream:failure-artifact-log-errors:end --><!-- workstream:tab-model-log-errors:start --><!-- workstream:tab-model-log-errors:end --><!-- workstream:foreground-wait-log-errors:start --><!-- workstream:foreground-wait-log-errors:end --><!-- workstream:mirror-read-log-errors:start --><!-- workstream:mirror-read-log-errors:end --><!-- workstream:file-log-write-log-errors:start --><!-- workstream:file-log-write-log-errors:end --><!-- workstream:host-config-parse-log-errors:start --><!-- workstream:host-config-parse-log-errors:end --><!-- workstream:shell-output-read-log-errors:start --><!-- workstream:shell-output-read-log-errors:end --><!-- workstream:local-context-config-log-errors:start --><!-- workstream:local-context-config-log-errors:end --><!-- workstream:notice-attention-log-errors:start --><!-- workstream:notice-attention-log-errors:end --><!-- workstream:workflow-unreadable-preserve:start --><!-- workstream:workflow-unreadable-preserve:end --><!-- workstream:local-context-readonly-log-errors:start --><!-- workstream:local-context-readonly-log-errors:end --><!-- workstream:local-context-redact-pattern-log-errors:start --><!-- workstream:local-context-redact-pattern-log-errors:end --><!-- workstream:local-context-ignore-read-log-errors:start --><!-- workstream:local-context-ignore-read-log-errors:end --><!-- workstream:local-context-cli-config-log-errors:start --><!-- workstream:local-context-cli-config-log-errors:end --><!-- workstream:coordinator-config-read-log-errors:start --><!-- workstream:coordinator-config-read-log-errors:end --><!-- workstream:maintenance-package-json-log-errors:start --><!-- workstream:maintenance-package-json-log-errors:end --><!-- workstream:loop-config-read-errors:start --><!-- workstream:loop-config-read-errors:end --><!-- workstream:loop-queue-read-errors:start --><!-- workstream:loop-queue-read-errors:end --><!-- workstream:learning-recent-read-log-errors:start --><!-- workstream:learning-recent-read-log-errors:end --><!-- workstream:todo-collect-read-log-errors:start --><!-- workstream:todo-collect-read-log-errors:end --><!-- workstream:local-context-watcher-error-log-errors:start --><!-- workstream:local-context-watcher-error-log-errors:end --><!-- workstream:workflow-gitignore-read-log-errors:start --><!-- workstream:workflow-gitignore-read-log-errors:end --><!-- workstream:coordinator-detect-config-log-errors:start --><!-- workstream:coordinator-detect-config-log-errors:end --><!-- workstream:changed-paths-status-log-errors:start --><!-- workstream:changed-paths-status-log-errors:end --><!-- workstream:learning-prompt-read-log-errors:start --><!-- workstream:learning-prompt-read-log-errors:end --><!-- workstream:event-detail-truncated-payload:start --><!-- workstream:event-detail-truncated-payload:end --><!-- workstream:foreground-stream-drop-log-errors:start --><!-- workstream:foreground-stream-drop-log-errors:end --><!-- workstream:loop-planner-log-errors:start --><!-- workstream:loop-planner-log-errors:end --><!-- workstream:loop-liveness-log-errors:start --><!-- workstream:loop-liveness-log-errors:end --><!-- workstream:refresh-then-storage-log-errors:start --><!-- workstream:refresh-then-storage-log-errors:end --><!-- workstream:rpc-pump-setup-log-errors:start --><!-- workstream:rpc-pump-setup-log-errors:end --><!-- workstream:tab-emit-log-errors:start --><!-- workstream:tab-emit-log-errors:end --><!-- workstream:ensure-pull-storage-fallback:start --><!-- workstream:ensure-pull-storage-fallback:end --><!-- workstream:storage-refresh-log-errors:start --><!-- workstream:storage-refresh-log-errors:end --><!-- workstream:work-prompt-batched-leases:start --><!-- workstream:work-prompt-batched-leases:end --><!-- workstream:fetch-work-log-errors:start --><!-- workstream:fetch-work-log-errors:end --><!-- workstream:work-nothing-safe-one-line:start --><!-- workstream:work-nothing-safe-one-line:end --><!-- workstream:cli-legacy-entry-recognition:start --><!-- workstream:cli-legacy-entry-recognition:end --><!-- workstream:local-context-watcher-rename-preference:start --><!-- workstream:local-context-watcher-rename-preference:end --><!-- workstream:merge-next-wait-visibility:start --><!-- workstream:merge-next-wait-visibility:end --><!-- workstream:harness-observer-stream-log-errors:start --><!-- workstream:harness-observer-stream-log-errors:end --><!-- workstream:watcher-stat-delete-classification-packages-local-context-test-watcher-stat-classification-test-ts:start --><!-- workstream:watcher-stat-delete-classification-packages-local-context-test-watcher-stat-classification-test-ts:end --><!-- workstream:workflow-presence-probes:start --><!-- workstream:workflow-presence-probes:end --><!-- workstream:detection-presence-probes:start --><!-- workstream:detection-presence-probes:end --><!-- workstream:merge-gate-presence-probes:start --><!-- workstream:merge-gate-presence-probes:end --><!-- workstream:local-context-presence-probes:start --><!-- workstream:local-context-presence-probes:end --><!-- workstream:installer-presence-probes:start --><!-- workstream:installer-presence-probes:end --><!-- workstream:gate-diag-presence-probes:start --><!-- workstream:gate-diag-presence-probes:end --><!-- workstream:src-presence-probes:start --><!-- workstream:src-presence-probes:end --><!-- workstream:coordinator-shell-presence-probes:start --><!-- workstream:coordinator-shell-presence-probes:end --><!-- workstream:decompose-open-backlog-items:start --><!-- workstream:decompose-open-backlog-items:end --><!-- workstream:coordinator-git-status-failure-reads-clean:start --><!-- workstream:coordinator-git-status-failure-reads-clean:end --><!-- workstream:coordinator-worktree-dashd-decision-gates:start --><!-- workstream:coordinator-worktree-dashd-decision-gates:end --><!-- workstream:src-read-test-pins-migration:start --><!-- workstream:src-read-test-pins-migration:end --><!-- workstream:residual-src-read-test-pins:start --><!-- workstream:residual-src-read-test-pins:end --><!-- workstream:plugin-kept-pin-seams:start --><!-- workstream:plugin-kept-pin-seams:end --><!-- workstream:todo-classifier-templates:start --><!-- workstream:todo-classifier-templates:end --><!-- workstream:tui-refresh-app-helpers:start --><!-- workstream:tui-refresh-app-helpers:end --><!-- workstream:tui-mount-pins-behavioral:start --><!-- workstream:tui-mount-pins-behavioral:end --><!-- workstream:tui-error-surface-fault-injection:start --><!-- workstream:tui-error-surface-fault-injection:end --><!-- workstream:tui-error-surface-extraction:start --><!-- workstream:tui-error-surface-extraction:end --><!-- workstream:controller-facade-extraction:start --><!-- workstream:controller-facade-extraction:end --><!-- workstream:live-repo-map:start --><!-- workstream:live-repo-map:end --><!-- workstream:coordinator-malformed-json-fail-closed:start --><!-- workstream:coordinator-malformed-json-fail-closed:end --><!-- workstream:residual-src-read-gate-sweep:start --><!-- workstream:residual-src-read-gate-sweep:end --><!-- workstream:bloat-budget:start --><!-- workstream:bloat-budget:end --><!-- workstream:changelog-note-cap:start --><!-- workstream:changelog-note-cap:end --><!-- workstream:changelog-archive:start --><!-- workstream:changelog-archive:end --><!-- workstream:codequality-gate:start --><!-- workstream:codequality-gate:end --><!-- workstream:split-template-literal-lines:start --><!-- workstream:split-template-literal-lines:end --><!-- workstream:auto-bootstrap-blueprint:start --><!-- workstream:auto-bootstrap-blueprint:end --><!-- workstream:stale-pickup:start --><!-- workstream:stale-pickup:end --><!-- workstream:ship-cleancode-skill:start --><!-- workstream:ship-cleancode-skill:end --><!-- workstream:work-recap-polish:start --><!-- workstream:work-recap-polish:end --><!-- workstream:loop-queue-shape-validate:start --><!-- workstream:loop-queue-shape-validate:end --><!-- workstream:loop-opencode-shape-validate:start --><!-- workstream:loop-opencode-shape-validate:end --><!-- workstream:learning-journal-shape-trace:start --><!-- workstream:learning-journal-shape-trace:end --><!-- workstream:mcp-request-shape-validate:start --><!-- workstream:mcp-request-shape-validate:end --><!-- workstream:gate-config-shape-validate:start --><!-- workstream:gate-config-shape-validate:end --><!-- workstream:storage-log-shape-trace:start --><!-- workstream:storage-log-shape-trace:end --><!-- workstream:config-field-shape-trace:start --><!-- workstream:config-field-shape-trace:end --><!-- workstream:core-config-state-shape-trace:start --><!-- workstream:core-config-state-shape-trace:end --><!-- workstream:diag-gate-shape-trace:start --><!-- workstream:diag-gate-shape-trace:end --><!-- workstream:prefs-mcp-shape-trace:start --><!-- workstream:prefs-mcp-shape-trace:end --><!-- workstream:cli-args-shape-validate:start --><!-- workstream:cli-args-shape-validate:end --><!-- workstream:root-cli-args-shape-validate:start --><!-- workstream:root-cli-args-shape-validate:end --><!-- workstream:script-argv-residual-validate:start --><!-- workstream:script-argv-residual-validate:end --><!-- workstream:script-argv-last-mile:start --><!-- workstream:script-argv-last-mile:end --><!-- workstream:coordinator-dispatcher-argv:start --><!-- workstream:coordinator-dispatcher-argv:end --><!-- workstream:package-cli-dup-help-argv:start --><!-- workstream:package-cli-dup-help-argv:end --><!-- workstream:rpc-boundary-matrix-guards:start --><!-- workstream:rpc-boundary-matrix-guards:end --><!-- workstream:local-context-mcp-stdio-framing:start --><!-- workstream:local-context-mcp-stdio-framing:end --><!-- workstream:core-provider-render-signal-edges:start --><!-- workstream:core-provider-render-signal-edges:end --><!-- workstream:keymap-palette-runs:start --><!-- workstream:keymap-palette-runs:end --><!-- workstream:verify-matrix-residual-paths:start --><!-- workstream:verify-matrix-residual-paths:end --><!-- workstream:verify-cache-dead-path:start --><!-- workstream:verify-cache-dead-path:end --><!-- workstream:changelog-archive-rotate:start --><!-- workstream:changelog-archive-rotate:end --><!-- workstream:startup-scaffold-proof-reads:start --><!-- workstream:startup-scaffold-proof-reads:end --><!-- workstream:changelog-auto-rotate:start --><!-- workstream:changelog-auto-rotate:end --><!-- workstream:changelog-pending-and-order:start --><!-- workstream:changelog-pending-and-order:end --><!-- workstream:readme-site-visual:start --><!-- workstream:readme-site-visual:end --><!-- workstream:claim-path-normalization:start --><!-- workstream:claim-path-normalization:end --><!-- workstream:auto-rebase-worktree-sync:start --><!-- workstream:auto-rebase-worktree-sync:end --><!-- workstream:repo-gap-audit:start --><!-- workstream:repo-gap-audit:end --><!-- workstream:saved-work-doctor:start --><!-- workstream:saved-work-doctor:end --><!-- workstream:cap-wall-headroom:start --><!-- workstream:cap-wall-headroom:end --><!-- workstream:advancement-ledger-tail-read:start --><!-- workstream:advancement-ledger-tail-read:end --><!-- workstream:docs-rag-assistant:start --><!-- workstream:docs-rag-assistant:end --><!-- workstream:facade-import-surface-smoke-test:start --><!-- workstream:facade-import-surface-smoke-test:end --><!-- workstream:diag-runtime-visibility:start --><!-- workstream:diag-runtime-visibility:end --><!-- workstream:tui-app-harness:start --><!-- workstream:tui-app-harness:end --><!-- workstream:docs-install-accuracy:start --><!-- workstream:docs-install-accuracy:end --><!-- workstream:macos-bsd-ci-job:start --><!-- workstream:macos-bsd-ci-job:end --><!-- workstream:docs-assistant-dock:start --><!-- workstream:docs-assistant-dock:end --><!-- workstream:setup-rpc-wiring-factory:start --><!-- workstream:setup-rpc-wiring-factory:end --><!-- workstream:rpc-plumbing-contract-tests:start --><!-- workstream:rpc-plumbing-contract-tests:end --><!-- workstream:docs-assistant-persistent-rag:start --><!-- workstream:docs-assistant-persistent-rag:end --><!-- workstream:dossier-verification-variants:start --><!-- workstream:dossier-verification-variants:end --><!-- workstream:host-platform-helper:start --><!-- workstream:host-platform-helper:end --><!-- workstream:event-pump-error-paths:start --><!-- workstream:event-pump-error-paths:end --><!-- workstream:loop-dispatch-lock-edges:start --><!-- workstream:loop-dispatch-lock-edges:end --><!-- workstream:local-context-paths-socket-edges:start --><!-- workstream:local-context-paths-socket-edges:end --><!-- workstream:repo-map-hostile-inputs:start --><!-- workstream:repo-map-hostile-inputs:end --><!-- workstream:changed-paths-quoting-residuals:start --><!-- workstream:changed-paths-quoting-residuals:end --><!-- workstream:controller-continuation-failure-resilience:start --><!-- workstream:controller-continuation-failure-resilience:end --><!-- workstream:best-effort-sink-failure-paths:start --><!-- workstream:best-effort-sink-failure-paths:end --><!-- workstream:deferral-retry-edges:start --><!-- workstream:deferral-retry-edges:end --><!-- workstream:app-root-defensive-paths:start --><!-- workstream:app-root-defensive-paths:end --><!-- workstream:best-effort-persistence-edges:start --><!-- workstream:best-effort-persistence-edges:end --><!-- workstream:work-watcher-failure-edges:start --><!-- workstream:work-watcher-failure-edges:end --><!-- workstream:dead-export-leftovers:start --><!-- workstream:dead-export-leftovers:end --><!-- workstream:runtime-ports-contract-pins:start --><!-- workstream:runtime-ports-contract-pins:end --><!-- workstream:local-context-watch-recovery-edges:start --><!-- workstream:local-context-watch-recovery-edges:end --><!-- workstream:tui-hud-menu-keyboard-actions:start --><!-- workstream:tui-hud-menu-keyboard-actions:end --><!-- workstream:tui-app-dialog-shell-wiring-src-tui:start --><!-- workstream:tui-app-dialog-shell-wiring-src-tui:end --><!-- workstream:tui-app-intake-wiring:start --><!-- workstream:tui-app-intake-wiring:end --><!-- workstream:command-edge-notices-test-runtime:start --><!-- workstream:command-edge-notices-test-runtime:end --><!-- workstream:keymap-command-table:start --><!-- workstream:keymap-command-table:end --><!-- workstream:shell-exit-tracking:start --><!-- workstream:shell-exit-tracking:end --><!-- workstream:tui-tick-end-of-life:start --><!-- workstream:tui-tick-end-of-life:end --><!-- workstream:secret-scan-gate:start --><!-- workstream:secret-scan-gate:end --><!-- workstream:secret-scan-tracked-tree-edges:start --><!-- workstream:secret-scan-tracked-tree-edges:end --><!-- workstream:clean-machine-bringup:start --><!-- workstream:clean-machine-bringup:end --><!-- workstream:work-scan-counter:start --><!-- workstream:work-scan-counter:end --><!-- workstream:ignore-trailing-slash-dirs:start --><!-- workstream:ignore-trailing-slash-dirs:end --><!-- workstream:credential-shape-parity:start --><!-- workstream:credential-shape-parity:end --><!-- workstream:install-overrides-documented:start --><!-- workstream:install-overrides-documented:end --><!-- workstream:sanitize-dead-span-merge:start --><!-- workstream:sanitize-dead-span-merge:end --><!-- workstream:serial-queue-edges-2:start --><!-- workstream:serial-queue-edges-2:end --><!-- workstream:coordinator-cli-help-contract:start --><!-- workstream:coordinator-cli-help-contract:end --><!-- workstream:preserve-real-work-only:start --><!-- workstream:preserve-real-work-only:end --><!-- workstream:work-idle-probe:start --><!-- workstream:work-idle-probe:end --><!-- workstream:transcript-digest-edges:start --><!-- workstream:transcript-digest-edges:end --><!-- workstream:judge-independence-default:start --><!-- workstream:judge-independence-default:end --><!-- workstream:busy-retry-bound:start --><!-- workstream:busy-retry-bound:end --><!-- workstream:work-loop-wake-reset-one-shot:start --><!-- workstream:work-loop-wake-reset-one-shot:end --><!-- workstream:scheduled-retry-timer-pins:start --><!-- workstream:scheduled-retry-timer-pins:end --><!-- workstream:stale-evaluation-marker-pins-test-runtime-interrupted-evaluation-restart-test-ts:start --><!-- workstream:stale-evaluation-marker-pins-test-runtime-interrupted-evaluation-restart-test-ts:end --><!-- workstream:docs-assistant-file-splits:start --><!-- workstream:docs-assistant-file-splits:end --><!-- workstream:docs-assistant-dock-clearance:start --><!-- workstream:docs-assistant-dock-clearance:end --><!-- workstream:coordinator-help-per-command:start --><!-- workstream:coordinator-help-per-command:end --><!-- workstream:work-loop-feature-step:start --><!-- workstream:work-loop-feature-step:end --><!-- workstream:tmp-test-leak-cleanup:start --><!-- workstream:tmp-test-leak-cleanup:end --><!-- workstream:docs-watch-dead-relative-links:start --><!-- workstream:docs-watch-dead-relative-links:end --><!-- workstream:gate-absent-root-reports:start --><!-- workstream:gate-absent-root-reports:end --><!-- workstream:gate-diag-non-git-reports:start --><!-- workstream:gate-diag-non-git-reports:end --><!-- workstream:docs-auto-nongit-report:start --><!-- workstream:docs-auto-nongit-report:end --><!-- workstream:remove-dead-x-older-chord:start --><!-- workstream:remove-dead-x-older-chord:end --><!-- workstream:spec-history-rail-superseded:start --><!-- workstream:spec-history-rail-superseded:end --><!-- workstream:merge-gate-env-scrub:start --><!-- workstream:merge-gate-env-scrub:end --><!-- workstream:test-ambient-env-scrub:start --><!-- workstream:test-ambient-env-scrub:end --><!-- workstream:coordinator-test-env-scrub:start --><!-- workstream:coordinator-test-env-scrub:end --><!-- workstream:pkg-integrity-script-guard:start --><!-- workstream:pkg-integrity-script-guard:end --><!-- workstream:selfcleanup-hygiene-looped-skip:start --><!-- workstream:selfcleanup-hygiene-looped-skip:end --><!-- workstream:selfcleanup-presence-unknown:start --><!-- workstream:selfcleanup-presence-unknown:end --><!-- workstream:docs-index-env-prefix-truth:start --><!-- workstream:docs-index-env-prefix-truth:end --><!-- workstream:runtime-retry-citation-retarget:start --><!-- workstream:runtime-retry-citation-retarget:end --><!-- workstream:claim-force-overlap-persist:start --><!-- workstream:claim-force-overlap-persist:end --><!-- workstream:secret-scan-codeunit-tiebreak:start --><!-- workstream:secret-scan-codeunit-tiebreak:end --><!-- workstream:check-command-env-alias:start --><!-- workstream:check-command-env-alias:end --><!-- workstream:tool-claim-handoff-path:start --><!-- workstream:tool-claim-handoff-path:end --><!-- workstream:doctor-help-quick:start --><!-- workstream:doctor-help-quick:end --><!-- workstream:script-readme-inventory:start --><!-- workstream:script-readme-inventory:end --><!-- workstream:peers-no-state-init:start --><!-- workstream:peers-no-state-init:end --><!-- workstream:readonly-no-state-init:start --><!-- workstream:readonly-no-state-init:end --><!-- workstream:argv-verifier:start --><!-- workstream:argv-verifier:end --><!-- workstream:planner-failure-cooldown:start --><!-- workstream:planner-failure-cooldown:end --><!-- workstream:views-no-state-init:start --><!-- workstream:views-no-state-init:end --><!-- workstream:repo-map-tsconfig-paths:start --><!-- workstream:repo-map-tsconfig-paths:end --><!-- workstream:repo-map-tsconfig-extends:start --><!-- workstream:repo-map-tsconfig-extends:end --><!-- workstream:repo-map-js-extension:start --><!-- workstream:repo-map-js-extension:end --><!-- workstream:repo-map-python-relative-imports:start --><!-- workstream:repo-map-python-relative-imports:end --><!-- workstream:local-context-ignore-negation:start --><!-- workstream:local-context-ignore-negation:end --><!-- workstream:legacy-verifycommand-argv:start --><!-- workstream:legacy-verifycommand-argv:end --><!-- workstream:local-context-xdg-relative-ignore:start --><!-- workstream:local-context-xdg-relative-ignore:end --><!-- workstream:repo-map-cli-root-errors:start --><!-- workstream:repo-map-cli-root-errors:end --><!-- workstream:loop-init-restarts-closed:start --><!-- workstream:loop-init-restarts-closed:end --><!-- workstream:model-switch-bare-shorthand:start --><!-- workstream:model-switch-bare-shorthand:end --><!-- workstream:pack-map-json-header:start --><!-- workstream:pack-map-json-header:end --><!-- workstream:local-context-empty-notice:start --><!-- workstream:local-context-empty-notice:end --><!-- workstream:repo-map-fallback-sort-order:start --><!-- workstream:repo-map-fallback-sort-order:end --><!-- workstream:peers-self-fields:start --><!-- workstream:peers-self-fields:end --><!-- workstream:compact-done-by-at:start --><!-- workstream:compact-done-by-at:end --><!-- workstream:compact-planner-by-at:start --><!-- workstream:compact-planner-by-at:end --><!-- workstream:active-goal-by-at:start --><!-- workstream:active-goal-by-at:end --><!-- workstream:store-events-by-ts:start --><!-- workstream:store-events-by-ts:end --><!-- workstream:learnings-recent-by-ts:start --><!-- workstream:learnings-recent-by-ts:end --><!-- workstream:tabs-roster-newest-first:start --><!-- workstream:tabs-roster-newest-first:end --><!-- workstream:startup-scaffold-docs-truth:start --><!-- workstream:startup-scaffold-docs-truth:end --><!-- workstream:merge-next-fifo-head-error:start --><!-- workstream:merge-next-fifo-head-error:end --><!-- workstream:claim-glob-overlap:start --><!-- workstream:claim-glob-overlap:end --><!-- workstream:cli-empty-unmatched-inputs:start --><!-- workstream:cli-empty-unmatched-inputs:end --><!-- workstream:harness-providers:start --><!-- workstream:harness-providers:end --><!-- workstream:cli-empty-positionals:start --><!-- workstream:cli-empty-positionals:end --><!-- workstream:harness-providers-oh-my-pi:start --><!-- workstream:harness-providers-oh-my-pi:end --><!-- workstream:claim-end-of-options:start --><!-- workstream:claim-end-of-options:end --><!-- workstream:harness-run-process-coverage:start --><!-- workstream:harness-run-process-coverage:end --><!-- workstream:harness-turn-cap-guard:start --><!-- workstream:harness-turn-cap-guard:end --><!-- workstream:pi-bare-goal-status:start --><!-- workstream:pi-bare-goal-status:end --><!-- workstream:harness-providers-doc-accuracy:start --><!-- workstream:harness-providers-doc-accuracy:end --><!-- workstream:loop-drop-terminal-guard:start --><!-- workstream:loop-drop-terminal-guard:end --><!-- workstream:repo-map-bare-module-resolution:start --><!-- workstream:repo-map-bare-module-resolution:end --><!-- workstream:harness-cli-unknown-flags:start --><!-- workstream:harness-cli-unknown-flags:end --><!-- workstream:channel-check-usage:start --><!-- workstream:channel-check-usage:end --><!-- workstream:repo-map-command-flags:start --><!-- workstream:repo-map-command-flags:end --><!-- workstream:installer-dry-run-preview:start --><!-- workstream:installer-dry-run-preview:end --><!-- workstream:loop-command-flags:start --><!-- workstream:loop-command-flags:end --><!-- workstream:cli-help-version-usage:start --><!-- workstream:cli-help-version-usage:end --><!-- workstream:local-context-help-version:start --><!-- workstream:local-context-help-version:end --><!-- workstream:harness-command-flags:start --><!-- workstream:harness-command-flags:end --><!-- workstream:merge-wait-lock-redrain:start --><!-- workstream:merge-wait-lock-redrain:end --><!-- workstream:docs-citation-boundary:start --><!-- workstream:docs-citation-boundary:end --><!-- workstream:harness-help-sole-arg:start --><!-- workstream:harness-help-sole-arg:end --><!-- workstream:judge-flow-wake-symbol:start --><!-- workstream:judge-flow-wake-symbol:end --><!-- workstream:cli-help-version-surface:start --><!-- workstream:cli-help-version-surface:end --><!-- workstream:spec-anchors-absent-report:start --><!-- workstream:spec-anchors-absent-report:end --><!-- workstream:cli-version-parity:start --><!-- workstream:cli-version-parity:end --><!-- workstream:presence-probes-directory-file:start --><!-- workstream:presence-probes-directory-file:end --><!-- workstream:directory-as-file-report:start --><!-- workstream:directory-as-file-report:end --><!-- workstream:harness-state-path:start --><!-- workstream:harness-state-path:end --><!-- workstream:script-help-parity:start --><!-- workstream:script-help-parity:end --><!-- workstream:prompt-budget-gate:start --><!-- workstream:prompt-budget-gate:end --><!-- workstream:doctor-merge-lock-live-holder:start --><!-- workstream:doctor-merge-lock-live-holder:end --><!-- workstream:harness-duplicate-flag-reject:start --><!-- workstream:harness-duplicate-flag-reject:end --><!-- workstream:harness-flag-value-reject:start --><!-- workstream:harness-flag-value-reject:end --><!-- workstream:loop-flag-value-shape:start --><!-- workstream:loop-flag-value-shape:end --><!-- workstream:loop-flag-value-reject:start --><!-- workstream:loop-flag-value-reject:end --><!-- workstream:research-only-directive:start --><!-- workstream:research-only-directive:end --><!-- workstream:restore-counters-spec-truth:start --><!-- workstream:restore-counters-spec-truth:end --><!-- workstream:harness-arm-autodetect:start --><!-- workstream:harness-arm-autodetect:end --><!-- workstream:repo-map-flag-value:start --><!-- workstream:repo-map-flag-value:end --><!-- workstream:docs-map-accuracy:start --><!-- workstream:docs-map-accuracy:end --><!-- workstream:harness-positional-reject:start --><!-- workstream:harness-positional-reject:end --><!-- workstream:loop-flag-value-accept:start --><!-- workstream:loop-flag-value-accept:end --><!-- workstream:script-argv-dup-empty:start --><!-- workstream:script-argv-dup-empty:end --><!-- workstream:script-argv-bool-dup:start --><!-- workstream:script-argv-bool-dup:end --><!-- workstream:harness-hook-autodetect:start --><!-- workstream:harness-hook-autodetect:end --><!-- workstream:diag-argv-bool-dup:start --><!-- workstream:diag-argv-bool-dup:end --><!-- workstream:repo-map-empty-space-value:start --><!-- workstream:repo-map-empty-space-value:end --><!-- workstream:empty-arg-positionals:start --><!-- workstream:empty-arg-positionals:end --><!-- workstream:verify-argv-json-string:start --><!-- workstream:verify-argv-json-string:end --><!-- workstream:prompt-budget-codeunit-sort:start --><!-- workstream:prompt-budget-codeunit-sort:end --><!-- workstream:verify-argv-spec-truth:start --><!-- workstream:verify-argv-spec-truth:end --><!-- workstream:probe-no-writes:start --><!-- workstream:probe-no-writes:end --><!-- workstream:script-argv-empty-help:start --><!-- workstream:script-argv-empty-help:end --><!-- workstream:script-argv-last-holes:start --><!-- workstream:script-argv-last-holes:end --><!-- workstream:script-argv-blank-values:start --><!-- workstream:script-argv-blank-values:end --><!-- workstream:render-duplicate-flags:start --><!-- workstream:render-duplicate-flags:end --><!-- workstream:cli-whitespace-values:start --><!-- workstream:cli-whitespace-values:end --><!-- workstream:selfcleanup-cleancode-skill:start --><!-- workstream:selfcleanup-cleancode-skill:end --><!-- workstream:harness-codex-home:start --><!-- workstream:harness-codex-home:end --><!-- workstream:harness-doctor-detected-binary:start --><!-- workstream:harness-doctor-detected-binary:end --><!-- workstream:harness-generation-binary-alias:start --><!-- workstream:harness-generation-binary-alias:end --><!-- workstream:verify-profile-choice:start --><!-- workstream:verify-profile-choice:end --><!-- workstream:protected-root-bool-spellings:start --><!-- workstream:protected-root-bool-spellings:end --><!-- workstream:malformed-only-verify-trace:start --><!-- workstream:malformed-only-verify-trace:end --><!-- workstream:whitespace-argv-values:start --><!-- workstream:whitespace-argv-values:end --><!-- workstream:local-context-corrupt-db-recovery:start --><!-- workstream:local-context-corrupt-db-recovery:end --><!-- workstream:install-opencode-version-warn:start --><!-- workstream:install-opencode-version-warn:end --><!-- workstream:systemd-local-context-path:start --><!-- workstream:systemd-local-context-path:end --><!-- workstream:pi-goal-clear-aliases:start --><!-- workstream:pi-goal-clear-aliases:end --><!-- workstream:work-belt-prompt-check:start --><!-- workstream:work-belt-prompt-check:end --><!-- workstream:repo-map-go-imports:start --><!-- workstream:repo-map-go-imports:end --><!-- workstream:local-context-whitespace-values:start --><!-- workstream:local-context-whitespace-values:end --><!-- workstream:repo-map-rust-imports:start --><!-- workstream:repo-map-rust-imports:end --><!-- workstream:repo-map-value-declarations:start --><!-- workstream:repo-map-value-declarations:end --><!-- workstream:repo-map-ts-wrapped-declarations:start --><!-- workstream:repo-map-ts-wrapped-declarations:end --><!-- workstream:repo-map-let-var-declarations:start --><!-- workstream:repo-map-let-var-declarations:end --><!-- workstream:spec-naming-declaration-truth:start --><!-- workstream:spec-naming-declaration-truth:end --><!-- workstream:repo-map-ts-declare-declarations:start --><!-- workstream:repo-map-ts-declare-declarations:end --><!-- workstream:repo-map-object-type-annotations:start --><!-- workstream:repo-map-object-type-annotations:end --><!-- workstream:repo-map-nested-delimiters:start --><!-- workstream:repo-map-nested-delimiters:end --><!-- workstream:repo-map-namespace-declarations:start --><!-- workstream:repo-map-namespace-declarations:end --><!-- workstream:loop-init-empty-queue:start --><!-- workstream:loop-init-empty-queue:end --><!-- workstream:repo-map-generator-declarations:start --><!-- workstream:repo-map-generator-declarations:end --><!-- workstream:repo-map-generic-fn-depth:start --><!-- workstream:repo-map-generic-fn-depth:end --><!-- workstream:repo-map-rust-use-self:start --><!-- workstream:repo-map-rust-use-self:end --><!-- workstream:repo-map-multi-declarators:start --><!-- workstream:repo-map-multi-declarators:end --><!-- workstream:hud-why-copy-failure-log:start --><!-- workstream:hud-why-copy-failure-log:end --><!-- workstream:repo-map-destructuring-declarators:start --><!-- workstream:repo-map-destructuring-declarators:end --><!-- workstream:harness-uninstall-whitespace:start --><!-- workstream:harness-uninstall-whitespace:end --><!-- workstream:repo-map-regex-literal-declarators:start --><!-- workstream:repo-map-regex-literal-declarators:end --><!-- workstream:repo-map-declaration-gaps:start --><!-- workstream:repo-map-declaration-gaps:end --><!-- workstream:local-context-session-summary:start --><!-- workstream:local-context-session-summary:end --><!-- workstream:scaffold-friction-fixes:start --><!-- workstream:scaffold-friction-fixes:end --><!-- workstream:harness-readme-command-reference:start --><!-- workstream:harness-readme-command-reference:end --><!-- workstream:repo-map-rust-mod-union:start --><!-- workstream:repo-map-rust-mod-union:end --><!-- workstream:harness-disarm:start --><!-- workstream:harness-disarm:end --><!-- workstream:loop-compact-tally:start --><!-- workstream:loop-compact-tally:end --><!-- workstream:harness-hook-identity:start --><!-- workstream:harness-hook-identity:end --><!-- workstream:spec-check-tarball-band:start --><!-- workstream:spec-check-tarball-band:end --><!-- workstream:git-plumbing-spec-truth:start --><!-- workstream:git-plumbing-spec-truth:end --><!-- workstream:cline-journal-arm:start --><!-- workstream:cline-journal-arm:end --><!-- workstream:spec-status-measured-truth:start --><!-- workstream:spec-status-measured-truth:end --><!-- workstream:pi-bare-stop-disarm:start --><!-- workstream:pi-bare-stop-disarm:end --><!-- workstream:harness-registry-tidy:start --><!-- workstream:harness-registry-tidy:end --><!-- workstream:harness-no-tools-gate:start --><!-- workstream:harness-no-tools-gate:end --><!-- workstream:docs-citation-truth:start --><!-- workstream:docs-citation-truth:end --><!-- workstream:redact-auth-cookie-pgp:start --><!-- workstream:redact-auth-cookie-pgp:end --><!-- workstream:workspace-autogen-git-init:start --><!-- workstream:workspace-autogen-git-init:end --><!-- workstream:cli-run-toggle:start --><!-- workstream:cli-run-toggle:end --><!-- workstream:run-state-docs:start --><!-- workstream:run-state-docs:end --><!-- workstream:workspace-template:start --><!-- workstream:workspace-template:end --><!-- workstream:redact-empty-user-url-credential:start --><!-- workstream:redact-empty-user-url-credential:end --><!-- workstream:redact-url-userinfo-without-password:start --><!-- workstream:redact-url-userinfo-without-password:end --><!-- workstream:workspace-stale-refresh:start --><!-- workstream:workspace-stale-refresh:end --><!-- workstream:secret-scan-url-userinfo-parity:start --><!-- workstream:secret-scan-url-userinfo-parity:end --><!-- workstream:runtime-gitignore-scaffold-manifest:start --><!-- workstream:runtime-gitignore-scaffold-manifest:end --><!-- workstream:adopt-not-sticky:start --><!-- workstream:adopt-not-sticky:end --><!-- workstream:check-command-package-manager:start --><!-- workstream:check-command-package-manager:end --><!-- workstream:docs-map-adr-row:start --><!-- workstream:docs-map-adr-row:end --><!-- workstream:env-doc-install-gate:start --><!-- workstream:env-doc-install-gate:end --><!-- workstream:design-identity-skill:start --><!-- workstream:design-identity-skill:end --><!-- workstream:run-toggle-doc-coverage:start --><!-- workstream:run-toggle-doc-coverage:end --><!-- workstream:gitignore-runtime-rules:start --><!-- workstream:gitignore-runtime-rules:end --><!-- workstream:rpc-surface-truth:start --><!-- workstream:rpc-surface-truth:end --><!-- workstream:hud-clean-work-display:start --><!-- workstream:hud-clean-work-display:end --><!-- workstream:shared-object-guard-judging:start --><!-- workstream:shared-object-guard-judging:end --><!-- workstream:shared-object-guard-runtime:start --><!-- workstream:shared-object-guard-runtime:end --><!-- workstream:automation-first-policy:start --><!-- workstream:automation-first-policy:end --><!-- workstream:shared-object-guard-agents:start --><!-- workstream:shared-object-guard-agents:end --><!-- workstream:shared-object-guard-provider:start --><!-- workstream:shared-object-guard-provider:end --><!-- workstream:backlog-add-cli:start --><!-- workstream:backlog-add-cli:end --><!-- workstream:check-output-summary:start --><!-- workstream:check-output-summary:end --><!-- workstream:test-quiet-entry:start --><!-- workstream:test-quiet-entry:end --><!-- workstream:invariant-pending-changelog:start --><!-- workstream:invariant-pending-changelog:end --><!-- workstream:spec-anchor-index:start --><!-- workstream:spec-anchor-index:end --><!-- workstream:shared-object-guard-session-reports:start --><!-- workstream:shared-object-guard-session-reports:end --><!-- workstream:shared-object-guard-variants:start --><!-- workstream:shared-object-guard-variants:end --><!-- workstream:host-stamp-shapes:start --><!-- workstream:host-stamp-shapes:end --><!-- workstream:shared-object-guard-setup:start --><!-- workstream:shared-object-guard-setup:end --><!-- workstream:url-userinfo-redaction:start --><!-- workstream:url-userinfo-redaction:end --><!-- workstream:spec-pause-cause-truth:start --><!-- workstream:spec-pause-cause-truth:end --><!-- workstream:spec-pending-cleanup-stray:start --><!-- workstream:spec-pending-cleanup-stray:end --><!-- workstream:fix-merge-wake-repo-dir:start --><!-- workstream:fix-merge-wake-repo-dir:end --><!-- workstream:loop-harness-error-never-throws:start --><!-- workstream:loop-harness-error-never-throws:end --><!-- workstream:parsesince-relative-finite:start --><!-- workstream:parsesince-relative-finite:end --><!-- workstream:parsesince-epoch-finite:start --><!-- workstream:parsesince-epoch-finite:end --><!-- workstream:agent-feedback-channel:start --><!-- workstream:agent-feedback-channel:end --><!-- workstream:docs-theme-consistency:start --><!-- workstream:docs-theme-consistency:end --><!-- workstream:feedback-inbox-identity:start --><!-- workstream:feedback-inbox-identity:end --><!-- workstream:loose-object-packing:start --><!-- workstream:loose-object-packing:end --><!-- workstream:agents-md-maintenance-block-sync:start --><!-- workstream:agents-md-maintenance-block-sync:end --><!-- workstream:workspace-init-failure-paths:start --><!-- workstream:workspace-init-failure-paths:end --><!-- workstream:surrogate-safe-text-caps:start --><!-- workstream:surrogate-safe-text-caps:end --><!-- workstream:packages-dead-exports:start --><!-- workstream:packages-dead-exports:end --><!-- workstream:redact-missed-shapes:start --><!-- workstream:redact-missed-shapes:end --><!-- workstream:surrogate-safe-package-caps:start --><!-- workstream:surrogate-safe-package-caps:end --><!-- workstream:harness-hook-edge-coverage:start --><!-- workstream:harness-hook-edge-coverage:end --><!-- workstream:host-adapters-coverage:start --><!-- workstream:host-adapters-coverage:end --><!-- workstream:uncovered-defensive-branches:start --><!-- workstream:uncovered-defensive-branches:end --><!-- workstream:workspace-refresh-unreadable-paths:start --><!-- workstream:workspace-refresh-unreadable-paths:end --><!-- workstream:repo-map-pattern-scan-coverage:start --><!-- workstream:repo-map-pattern-scan-coverage:end --><!-- workstream:pi-extension-edge-coverage:start --><!-- workstream:pi-extension-edge-coverage:end --><!-- workstream:workspace-lifecycle-edge-coverage:start --><!-- workstream:workspace-lifecycle-edge-coverage:end --><!-- workstream:repo-cleanup-organization:start --><!-- workstream:repo-cleanup-organization:end --><!-- workstream:workspace-terminal-dashboard:start --><!-- workstream:workspace-terminal-dashboard:end --><!-- workstream:prune-orphaned-assets-and-dead-exports:start --><!-- workstream:prune-orphaned-assets-and-dead-exports:end --><!-- workstream:slim-comparison-record:start --><!-- workstream:slim-comparison-record:end --><!-- workstream:consolidate-retirement-guards:start --><!-- workstream:consolidate-retirement-guards:end --><!-- workstream:retire-learning-config:start --><!-- workstream:retire-learning-config:end --><!-- workstream:foundation-edge-coverage:start --><!-- workstream:foundation-edge-coverage:end --><!-- workstream:harness-cli-dispatch-coverage:start --><!-- workstream:harness-cli-dispatch-coverage:end --><!-- workstream:test-tree-hygiene:start --><!-- workstream:test-tree-hygiene:end --><!-- workstream:plugin-setup-lifecycle-coverage:start --><!-- workstream:plugin-setup-lifecycle-coverage:end --><!-- workstream:src-map-tree-truth:start --><!-- workstream:src-map-tree-truth:end --><!-- workstream:disk-write-audit-note:start --><!-- workstream:disk-write-audit-note:end --><!-- workstream:shrink-context-bloat:start --><!-- workstream:shrink-context-bloat:end --><!-- workstream:provider-model-limits:start --><!-- workstream:provider-model-limits:end --><!-- workstream:setup-reset-wiring:start --><!-- workstream:setup-reset-wiring:end --><!-- workstream:reset-recap-docs-fold:start --><!-- workstream:reset-recap-docs-fold:end --><!-- workstream:tui-app-wiring-edges:start --><!-- workstream:tui-app-wiring-edges:end --><!-- workstream:cli-upgrade-ux:start --><!-- workstream:cli-upgrade-ux:end --><!-- workstream:standby-corrupt-state-warn:start --><!-- workstream:standby-corrupt-state-warn:end --><!-- workstream:standby-record-hygiene-edges-src-plugin-hooks-standby-ts:start --><!-- workstream:standby-record-hygiene-edges-src-plugin-hooks-standby-ts:end --><!-- workstream:obligation-retirement-edges:start --><!-- workstream:obligation-retirement-edges:end --><!-- workstream:harness-install-remove-edges:start --><!-- workstream:harness-install-remove-edges:end --><!-- workstream:residual-error-path-pins:start --><!-- workstream:residual-error-path-pins:end --><!-- workstream:best-effort-catch-pins:start --><!-- workstream:best-effort-catch-pins:end --><!-- workstream:work-watcher-wake-error-paths:start --><!-- workstream:work-watcher-wake-error-paths:end --><!-- workstream:setup-reset-failure-mark:start --><!-- workstream:setup-reset-failure-mark:end --><!-- workstream:opencode-style-habits:start --><!-- workstream:opencode-style-habits:end --><!-- workstream:bloat-markdown-headroom:start --><!-- workstream:bloat-markdown-headroom:end --><!-- workstream:live-markdown-budget:start --><!-- workstream:live-markdown-budget:end --><!-- workstream:ideas-md-newline:start --><!-- workstream:ideas-md-newline:end --><!-- workstream:docs-assistant-core-round2:start --><!-- workstream:docs-assistant-core-round2:end --><!-- workstream:core-defensive-edge-pins:start --><!-- workstream:core-defensive-edge-pins:end --><!-- workstream:plugin-wake-state-pins:start --><!-- workstream:plugin-wake-state-pins:end --><!-- workstream:wake-model-switch-strike-reset:start --><!-- workstream:wake-model-switch-strike-reset:end --><!-- workstream:harness-typecheck-gate:start --><!-- workstream:harness-typecheck-gate:end --><!-- workstream:setup-failure-path-pins:start --><!-- workstream:setup-failure-path-pins:end --><!-- workstream:harness-process-boundary-pins:start --><!-- workstream:harness-process-boundary-pins:end --><!-- workstream:auto-identify-failure-paths:start --><!-- workstream:auto-identify-failure-paths:end --><!-- workstream:legacy-term-migration-pins:start --><!-- workstream:legacy-term-migration-pins:end --><!-- workstream:work-record-parse-contract:start --><!-- workstream:work-record-parse-contract:end --><!-- workstream:codequality-scanner-accuracy:start --><!-- workstream:codequality-scanner-accuracy:end --><!-- workstream:redact-single-quoted-forms:start --><!-- workstream:redact-single-quoted-forms:end --><!-- workstream:cli-preview-flag-edges:start --><!-- workstream:cli-preview-flag-edges:end --><!-- workstream:codequality-signature-span-parity:start --><!-- workstream:codequality-signature-span-parity:end --><!-- workstream:first-work-bootstrap:start --><!-- workstream:first-work-bootstrap:end --><!-- workstream:stop-prompt-editor:start --><!-- workstream:stop-prompt-editor:end --><!-- workstream:codequality-parity-residuals:start --><!-- workstream:codequality-parity-residuals:end --><!-- workstream:codequality-template-span-parity:start --><!-- workstream:codequality-template-span-parity:end --><!-- workstream:github-only-release:start --><!-- workstream:github-only-release:end --><!-- workstream:live-doc-version-pins:start --><!-- workstream:live-doc-version-pins:end --><!-- workstream:automated-opencode-tmp-prune:start --><!-- workstream:automated-opencode-tmp-prune:end --><!-- workstream:docs-retired-promises:start --><!-- workstream:docs-retired-promises:end --><!-- workstream:docs-export-contract-truth:start --><!-- workstream:docs-export-contract-truth:end --><!-- workstream:docs-retired-promises-leftovers:start --><!-- workstream:docs-retired-promises-leftovers:end --><!-- workstream:rpc-surface-doc-parity:start --><!-- workstream:rpc-surface-doc-parity:end --><!-- workstream:spec-verification-notes-truth:start --><!-- workstream:spec-verification-notes-truth:end --><!-- workstream:spec-history-survivor-pointer:start --><!-- workstream:spec-history-survivor-pointer:end --><!-- workstream:docs-handwritten-truth-sweep:start --><!-- workstream:docs-handwritten-truth-sweep:end --><!-- workstream:standby-doc-claim-truth:start --><!-- workstream:standby-doc-claim-truth:end --><!-- workstream:host-floor-pin:start --><!-- workstream:host-floor-pin:end --><!-- workstream:harness-bin-process-entry:start --><!-- workstream:harness-bin-process-entry:end --><!-- workstream:assistant-retired-loop-prompt:start --><!-- workstream:assistant-retired-loop-prompt:end --><!-- workstream:description-truth:start --><!-- workstream:description-truth:end --><!-- workstream:cli-claim-truth:start --><!-- workstream:cli-claim-truth:end --><!-- workstream:harness-review-robustness:start --><!-- workstream:harness-review-robustness:end --><!-- workstream:work-loop-hydration-reliability:start --><!-- workstream:work-loop-hydration-reliability:end --><!-- workstream:work-loop-verification-contract:start --><!-- workstream:work-loop-verification-contract:end --><!-- workstream:work-loop-contract-hardening:start --><!-- workstream:work-loop-contract-hardening:end --><!-- workstream:work-loop-live-verification:start --><!-- workstream:work-loop-live-verification:end --><!-- workstream:agents-md-test-folder-truth:start --><!-- workstream:agents-md-test-folder-truth:end --><!-- workstream:spec-acceptance-criteria-truth:start --><!-- workstream:spec-acceptance-criteria-truth:end --><!-- workstream:html-usage-report-2:start --><!-- workstream:html-usage-report-2:end --><!-- workstream:workspace-dashboard-codeunit-order:start --><!-- workstream:workspace-dashboard-codeunit-order:end --><!-- workstream:cli-inline-flag-values:start --><!-- workstream:cli-inline-flag-values:end --><!-- workstream:clear-caches-tracked-dist:start --><!-- workstream:clear-caches-tracked-dist:end --><!-- workstream:release-automation:start --><!-- workstream:release-automation:end --><!-- workstream:usage-tracker-lifecycle-paths:start --><!-- workstream:usage-tracker-lifecycle-paths:end --><!-- workstream:semantic-risk-fifo-head:start -->### Follow-up (semantic-risk-fifo-head) — `SEMANTIC-RISK` no longer deadlocks two submitted leases. `preflight_merge_risks` (`packages/coordinator/bin/coordinator`) still hard-blocks when a peer shares a code/test module, but a peer that is already submitted and queued BEHIND the merging lease (a later FIFO key, the same `submittedAt // createdAt` sort `fifo_head` uses; the key is read in `merge-next.sh` and passed in) is now a warning: FIFO lands this merge first and the peer rebases onto dev and re-runs its checks after. A peer queued ahead, a still-claimed peer, or an unreadable ordering key keeps the block, and `--force` still does not bypass it. Pinned by `test/coordinator/coordinator-merge-safety.test.ts`.<!-- workstream:semantic-risk-fifo-head:end --><!-- workstream:semantic-modules-fifo-head-test:start -->### Follow-up (semantic-modules-fifo-head-test) — a FIFO tie no longer deadlocks two submitted leases that share a module. `preflight_merge_risks` (`packages/coordinator/bin/coordinator`) decided whether a submitted peer was "behind" by comparing each lease's `submittedAt // createdAt` key, but that key has second granularity: two leases submitted in the same second compared equal, so neither read as behind and both hard-blocked. It now resolves each peer's position in the same snapshot and sort `fifo_head` uses (stable, so a tie keeps the queue's own order) and warns only when the peer follows this lease; a peer ahead, a still-claimed peer, or an unreadable order keeps the `SEMANTIC-RISK` hard block. `merge-next.sh` no longer computes and passes the ordering key. Pinned by `packages/coordinator/test/coordinator-semantic-modules.test.ts` (equal `submittedAt`: the head lands with the warning, then the peer rebases and lands).<!-- workstream:semantic-modules-fifo-head-test:end --><!-- workstream:usage-lock-stale-recovery:start -->### Follow-up (usage-lock-stale-recovery) — a crashed usage-tracking writer no longer disables tracking. `acquireLock` in `src/plugin/usage-tracker.ts` and `usageAcquireHtmlLock` in `bin/goal-loop.mjs` waited five seconds and then gave up whenever `tracking.json.lock` existed, so a lock orphaned by a killed writer (host crash, `kill -9`, or a failed token write) blocked every later event and the HTML report until a human deleted it. On `EEXIST` both now reclaim the lock when its owning pid is provably gone (`process.kill(pid, 0)` answers `ESRCH`) or when it is older than 60 s, and a token write that fails removes the lock it just created. An unreadable, foreign or fresh token stays held. Pinned by `test/plugin/usage-tracker.test.ts`.<!-- workstream:usage-lock-stale-recovery:end --><!-- workstream:security-plugin-followup:start -->Plugin messaging and session reports are restricted to the caller's project. Reserved coordinator directives cannot be sent as peer mail. Pentest target and watcher failures are explicit rather than silent. The unauthenticated RPC stop surface remains a host-trust boundary and is not migrated by this change set.<!-- workstream:security-plugin-followup:end --><!-- workstream:dist-test-isolation:start --><!-- workstream:dist-test-isolation:end --><!-- workstream:retire-dead-identify-hook:start -->The claim auto-identify `execute.after` hook was retired from registration (its spoofed-shell-output trigger is pinned absent in `test/plugin/setup.test.ts`), leaving `registerToolHooks`, `ToolHookDeps` and `src/core/coordinator/coordinator-identity.ts` as dead code. They are deleted, and the `hooks/tools.ts` docs card no longer names the hook. No behavior change: the hook was never registered.<!-- workstream:retire-dead-identify-hook:end --><!-- workstream:security-final-hardening:start -->Project authorization requires matching identity kinds. Pentest targets and belt inputs are canonicalized and contained; non-git belts use only bounded read-only listings, while git belts use tracked-file searches and read-only history. Transient belt errors use the safe flow default instead of a long park.<!-- workstream:security-final-hardening:end --><!-- workstream:security-final-followup:start -->Inbox reads and unread counts require matching project identity for the session and its resolved owner. Flow and belt resolution now share one snapshot; transient failures use only the resolved flow's safe fallback, never another flow's instance belt.<!-- workstream:security-final-followup:end --><!-- workstream:secret-redaction-coverage:start --><!-- workstream:secret-redaction-coverage:end --><!-- workstream:discord-token-redaction:start --><!-- workstream:discord-token-redaction:end --><!-- workstream:tracked-file-symlink-read:start -->Tracked-file reads are contained to the repository root. A path listed by git can be a symlink to anywhere on the host (`~/.ssh/id_rsa`, `/etc/shadow`), and the repo map, the whole-file packer, the import graph and the TODO triage read tracked paths as project source: following such a link pulled outside bytes into model context and telemetry. Each read now resolves the path canonically and skips it when it escapes the root (repo-map reports it as truncated/skipped, the import graph keeps an explicit empty entry, TODO triage drops it), while a symlink that stays inside the repository still reads normally. Pinned by `packages/repo-map/test/{pack,repo-map,imports}.test.ts` and `test/core/todo-candidates-collect.test.ts`; `bun run check`.<!-- workstream:tracked-file-symlink-read:end --><!-- workstream:rea-runtime-fallback:start -->Adds the opt-in `rea` read-only static-analysis flow behind the existing `WorkFlow` socket. The additive `WorkFlowReportHook` keeps the existing socket key set stable while letting REA report a line-start `REA blocked: <reason>`. The watcher warns with the reason and falls back to maintain for one cycle using maintain's own belt, without rewriting config; a successful REA cycle resets the persisted blocked-report streak, and a second consecutive REA block emits `REA wiring error: repeated blocked reports` and disarms until user intervention. `goal-loop flow set rea` mirrors the per-project resolver, and `stop` behavior is unchanged.<!-- workstream:rea-runtime-fallback:end --><!-- workstream:pentest-scaffold-symlink-containment:start -->Startup scaffold writes are contained to the project root. A repository can commit a symlink where the scaffold expects a directory (`.agents`, `docs`, `.goal-loop`, or any ancestor of a managed file), and `mkdir`/`writeFile` followed it: skills, workflow docs, coordinator state and the scaffold manifest landed outside the project, and an `AGENTS.md` or `package.json` symlink was read and rewritten through. Every scaffold target now resolves canonically and is skipped with a note when it escapes the root, while ordinary writes and symlinks that stay inside the project keep working. Pinned by `test/coordinator/bootstrap.test.ts` and `test/core/workspace-refresh.test.ts`; `bun run check`.<!-- workstream:pentest-scaffold-symlink-containment:end --><!-- workstream:pentest-webhook-bot-token-shapes:start --><!-- workstream:pentest-webhook-bot-token-shapes:end --><!-- workstream:pentest-repomap-config-containment:start --><!-- workstream:pentest-repomap-config-containment:end --><!-- workstream:rea-flow-hardening:start -->

# REA flow hardening

- Preserve REA/maintain flow identity, one-cycle fallback state, belt length, and bounded terminal-report history across hydration and reloads.
- Resolve each wake's belt from the resolved flow in the session project, including manual `work` and REA's maintain fallback.
- Buffer reports during flow restoration and ignore replayed terminal report keys without changing `stop` behavior.
<!-- workstream:rea-flow-hardening:end --><!-- workstream:rea-final-hardening:start -->

# REA final hardening

- Enforce REA at the host boundary with stable flow identity, local read/grep/glob tools, and only the exact static `rea` JSON commands with project-contained relative paths.
- Reject unsafe tools, shell metacharacters, network/install/active-analysis commands, and unknown input shapes; fail closed when an armed session's flow cannot be verified.
- Preserve REA restrictions across injected wakes and reloads, re-resolve flow selection at wake boundaries, and clear session state on ordinary prompts, stop, and deletion without changing the stop RPC result.
- Preserve durable stop tombstones and bounded asynchronous removal so a stopped arm cannot be restored during hydration.
<!-- workstream:rea-final-hardening:end --><!-- workstream:pentest-hygiene-containment:start -->Coordinator hygiene script selection fails closed on path escapes: `GOAL_LOOP_HYGIENE_SCRIPT`, `cleancode.skill`, and `cleancode.hygieneScript` must be repo-relative, and an existing script must resolve canonically inside the worktree before submit or selfcleanup executes it.<!-- workstream:pentest-hygiene-containment:end --><!-- workstream:pentest-docs-vm:start --><!-- workstream:pentest-docs-vm:end --><!-- workstream:pentest-process-argv-injection:start -->Git revisions and OpenCode service URLs are passed as data rather than command options: leading-dash revision values are rejected before git argv construction, and curl receives an option terminator before registration URLs.<!-- workstream:pentest-process-argv-injection:end --><!-- workstream:pentest-hygiene-option-injection:start -->Changed source paths passed to the clean-code hygiene script are data, not options: both coordinator hygiene call sites insert `--` before repo-derived filenames so a leading-dash script name cannot trigger a successful help/no-op result.<!-- workstream:pentest-hygiene-option-injection:end --><!-- workstream:pentest-rust-brace-expansion:start --><!-- workstream:pentest-rust-brace-expansion:end --><!-- workstream:pentest-findings-ledger-symlink:start -->`goal-loop findings add` and `check` now canonicalize the selected target and its `docs/improvement-backlog.json` path before reading or writing. A backlog file or `docs` directory linked outside that target is refused instead of being followed; ordinary in-target atomic writes, proof validation, and symlink preservation inside the target are unchanged. Pinned by `test/release/cli-installer.test.ts` with file-link and directory-link regressions.<!-- workstream:pentest-findings-ledger-symlink:end --><!-- workstream:pentest-standing-approvals-symlink:start -->Standing approvals now fail closed when `.goal-loop/approvals.md` or its `.goal-loop` parent is a symlink or resolves outside the project root. Reads inject no entries; add/remove return status `refused` and leave the linked target untouched. Ordinary regular local files retain their existing behavior. Pinned by `test/core/standing-approvals.test.ts` with file-link and directory-link regressions.<!-- workstream:pentest-standing-approvals-symlink:end --><!-- workstream:pentest-workspace-template-symlink:start -->Project workspace-template roots are checked with canonical workspace containment before they are walked. A symlinked template root or `.goal-loop` parent that resolves outside the project is skipped with a note instead of copying external files into the workspace; ordinary project and shipped plugin templates retain their existing behavior. Pinned by `test/plugin/workspace-template.test.ts`; `bun run check`.<!-- workstream:pentest-workspace-template-symlink:end --><!-- workstream:pentest-docs-assistant-xss:start --><!-- workstream:pentest-docs-assistant-xss:end --><!-- workstream:pentest-legacy-symlink:start -->### Follow-up (pentest-legacy-symlink) — `migrateLegacyTermDir` now checks every destination path component before moving or repairing files. A symlinked `.goal-loop` parent can no longer redirect legacy coordinator state outside the project, and a symlinked loop config is left untouched. Local PoCs reproduced both escapes before the fix; `test/core/legacy-term-migration.test.ts` covers the blocked move and repair, with focused migration/bootstrap tests, typecheck, hygiene, and the full gate.<!-- workstream:pentest-legacy-symlink:end --><!-- workstream:pentest-stdin-buffer-bounds:start -->### Follow-up (pentest-stdin-buffer-bounds) — Local stdin intake now rejects input beyond 64 KiB instead of buffering it without bound; MCP NDJSON also discards overlong lines whole and preserves later requests. Regression tests cover the CLI, harness hook, backlog intake, and stdio framing.<!-- workstream:pentest-stdin-buffer-bounds:end --><!-- workstream:pentest-local-context-utf8-line-cap:start --><!-- workstream:pentest-local-context-utf8-line-cap:end --><!-- workstream:pentest-verification-symlink-containment:start -->Verification diff hashing treats untracked symlinks like Git blobs: it hashes the link target text and never follows the link to read target contents. Non-regular, non-symlink entries fail closed. Pinned by `test/plugin/work-verification-runner.test.ts`; focused tests and typecheck pass.<!-- workstream:pentest-verification-symlink-containment:end --><!-- workstream:pentest-project-symlink-containment:start -->### pentest-project-symlink-containment — Project-scoped CLI and harness writes reject symlink escapes; global config symlink behavior is unchanged.<!-- workstream:pentest-project-symlink-containment:end --><!-- workstream:pentest-repo-map-sensitive-files:start --><!-- workstream:pentest-repo-map-sensitive-files:end --><!-- workstream:pentest-repo-map-context-injection:start --><!-- workstream:pentest-repo-map-context-injection:end --><!-- workstream:pentest-untrusted-input:start -->Initial workspace commits now exclude `.env` and `.env.*` files at every depth while preserving unignored `.env.example` files. This keeps local credentials out of the first git snapshot during startup. Regression coverage: `test/core/workspace-init.test.ts`.<!-- workstream:pentest-untrusted-input:end --><!-- workstream:pentest-changelog-xss:start -->Coordinator merge-next now escapes active HTML from agent-authored pending changelog notes before inserting them into docs/changelog.html. Complete behavior-change comments remain intact; unclosed comments fail closed without deleting the note. Regression coverage: test/coordinator/coordinator-changelog-fold.test.ts.<!-- workstream:pentest-changelog-xss:end --><!-- workstream:cli-self-update:start -->The standalone CLI copy (`~/.local/bin/goal-loop`, installed by install.sh) now refreshes alongside the plugin pin: `goal-loop update` syncs it from the local checkout when the plugin entry points at one, else from the resolved channel ref, and the bare dashboard runs a throttled once-a-day auto-check under update mode `auto`. Mode `off` disables every check; an explicit `channel` switch still moves pin and CLI. Replacement is atomic and failure-safe: only a standalone `goal-loop` basename is eligible (a checkout's `goal-loop.mjs` never is), candidates must pass shebang/marker checks and a `--version` smoke run from a temp sibling before rename, previous bytes are backed up and restored on a failed post-install smoke run, and any failure keeps the working CLI. Pinned by `test/script/updates.test.ts`.<!-- workstream:cli-self-update:end --><!-- workstream:pentest-coordinator-path-injection:start -->### Coordinator path injection hardening<!-- workstream:pentest-coordinator-path-injection:end --><!-- workstream:worktree-node-bootstrap:start --><!-- workstream:worktree-node-bootstrap:end --><!-- workstream:goal-msg-auto-receipt:start -->

### Agent-message delivery receipt is automatic

`goal_msg_send`'s result is the delivery receipt: a steered wake reports `wake delivered — delivery confirmed automatically; do not poll or resend for an ack` in the same call, and a failed wake names the stored-message retry. Recipients never send ack-only replies and senders never poll for one; the standing interpretation rule and the wake trailer say so, and the peer turn's sanctioned close is one short neutral line — replacing the old "never in your final answer" wording with no named close, which left agents looping on empty tool calls after a peer reply. `ack: true` remains for notices that must never wake; wake, drain, retry and replay mechanics are unchanged.
<!-- workstream:goal-msg-auto-receipt:end --><!-- workstream:workspace-simple-default:start -->The default workspace scaffold no longer ships or materializes `.agents/workspace-template/` design files. New projects receive only their own `.goal-loop/workspace-template/` and any explicitly supplied optional template, so design identity remains opt-in through the existing skill and project files. The package no longer includes a default workspace template. Pinned by `test/plugin/workspace-template.test.ts`; design-skill tests use this repository's own `design/tokens.css`.<!-- workstream:workspace-simple-default:end --><!-- workstream:rea-target-directory:start -->

# REA target directories

The `rea` work flow accepts an optional project-relative `work.reaTarget` (or flat `reaTarget` alias). Blank or absent targets retain the targetless project-root flow. Explicit targets must use the REA permission path grammar, remain inside the canonical session project root, and produce bounded full-policy recap and wake prompts. Target-bound flows carry a stable target identity, constrain tool paths and shell workdirs to that target, refresh on injected wakes, and restore correctly across hydration. The standalone CLI mirrors resolution, validation, menu selection, and recap limits. Malformed Unicode, controls, absolute paths, traversal, symlink escapes, unsupported characters, and overlong recaps fail closed as resolution errors.
<!-- workstream:rea-target-directory:end --><!-- workstream:workspace-legacy-migration:start -->

# Legacy workspace migration

`ensureWorkspaceGeneration` now performs a non-destructive migration for the three files produced by the old workspace template: `DESIGN.md`, `design/README.md`, and `design/tokens.css`. Only regular files whose sizes and SHA-256 hashes exactly match the old template are eligible. Each eligible file is copied to the stable `.goal-loop/scaffold-backup/legacy-workspace-migration/<relative-path>` directory and recorded in the ignored marker `.goal-loop/scaffold-backup/legacy-workspace-migration.txt`; the original remains in place. Edited, unreadable, symlinked, or otherwise ambiguous files are preserved and are not adopted. Unknown entries in `design/` are never removed.

The migration is idempotent: existing valid backups are reused, the marker prevents duplicate work, and a failed backup or marker write leaves the originals untouched. `GOAL_LOOP_NO_WORKSPACE_UPDATE` accepts the standard true spellings, a missing plugin root is a no-op, and goal-loop's own main or linked checkout is protected by repository identity. No automatic deletion or reference scan is performed; removing adopted files remains a separate, explicit user decision.
<!-- workstream:workspace-legacy-migration:end --><!-- workstream:security-automation:start -->

# Scripted security pre-flight

The OpenCode host hook now runs the plugin-owned secret scanner against the session's active repository before tool execution. The scanner accepts `--root` and is shipped with the plugin; repo-defined package scripts are never executed by the hook. A successful scan is reused per session and root until the next prompt, and failures block the call without exposing scanner output. Existing REA and coordinator checks remain unchanged.
<!-- workstream:security-automation:end --><!-- workstream:security-preflight-clear-race:start -->### Follow-up (security-preflight-clear-race) — security pre-flight scans are generation-scoped: clearing one session or all sessions invalidates both cached results and scans already in flight, and only the latest scan can populate the clean-root cache.<!-- workstream:security-preflight-clear-race:end --><!-- workstream:security-preflight-scanner-shapes:start -->### Follow-up (security-preflight-scanner-shapes) — the scan's exit-1 shapes live in their own module: `classifyScannerFailure` maps the scanner's `potential secret` stderr to findings and its `git ls-files failed` stderr to a pass (nothing tracked can leak), and leaves any stderr the scanner does not own unclassified so the caller rejects instead of reading it as clean. Both markers on one stderr keep the stricter findings verdict.<!-- workstream:security-preflight-scanner-shapes:end --><!-- workstream:pentest-target-control-validation:start -->

# Pentest target text validation

Pentest targets are untrusted config and CLI input that is interpolated into wake prompts and displayed by the standalone CLI. Explicit targets must contain well-formed Unicode and no control characters, in both the plugin resolver and the standalone CLI; the pentest text factory also rejects unsafe canonical targets so direct construction cannot bypass the boundary. Blank targets retain the project-root default. Existing relative-path, absolute-path, traversal, and containment rules are unchanged.
<!-- workstream:pentest-target-control-validation:end --><!-- workstream:non-git-startup-contract:start --><!-- workstream:non-git-startup-contract:end --><!-- workstream:pentest-findings-location-symlink:start -->

### pentest-findings-location-symlink — canonical finding location containment

`location` must resolve to an existing file inside the target after symlink resolution. `findings add` and `findings check` reject a link that escapes the target, while ordinary files and links that stay inside remain valid. Pinned by `test/release/cli-installer.test.ts`.
<!-- workstream:pentest-findings-location-symlink:end --><!-- workstream:harness-compatibility-checks:start --><!-- workstream:harness-compatibility-checks:end --><!-- workstream:daemon-stop-open-connections:start --><!-- workstream:daemon-stop-open-connections:end --><!-- workstream:todo-continued-quote-lines:start -->The TODO candidate scanner now treats lines that begin inside a backslash-continued single- or double-quoted JS/TS string as literal content, including CRLF continuations. Marker-shaped text on those lines is rejected as `quoted-string` instead of harvested as debt; genuine comments after the closing quote remain candidates, and template and interpolation behavior is unchanged. Pinned by `test/core/todo-candidates.test.ts` for both quote types and LF/CRLF input.<!-- workstream:todo-continued-quote-lines:end --><!-- workstream:automated-harness-compatibility:start --><!-- workstream:automated-harness-compatibility:end --><!-- workstream:advancement-ledger-unterminated-record:start -->An unterminated top-level object at the end of an advancement ledger is now reported as a malformed span through the existing `onError` path, while complete records are still returned. This prevents a truncated latest verdict from being silently treated as no verdict. Pinned by `test/coordinator/merge-wake-failed-checks.test.ts`.<!-- workstream:advancement-ledger-unterminated-record:end --><!-- workstream:repo-map-pack-header-budget:start --><!-- workstream:repo-map-pack-header-budget:end --><!-- workstream:docs-watch-link-root-normalization:start --><!-- workstream:docs-watch-link-root-normalization:end --><!-- workstream:release-2-1-4:start -->Release 2.1.4 updates the package version, CLI fallback version, and GitHub install pins together. The install specifier is `github:paumkim/goal-loop#v2.1.4`. The release promotes the dev changes since v2.1.3.<!-- workstream:release-2-1-4:end --><!-- workstream:work-first-report-belt-cadence:start -->The first exhausted session report after a manual `work` start uses the same per-session flow and belt as the rewritten work prompt. Direct arms and restored legacy records resolve missing flow and belt metadata before buffered reports are processed, so exhausted-report cadence uses the session's belt length rather than the loading instance's belt.<!-- workstream:work-first-report-belt-cadence:end --><!-- workstream:todo-candidates-literal-split:start -->The self-contained JS/TS literal scanner is extracted unchanged from `src/core/telemetry/todo-candidates.ts` into the internal sibling module `src/core/telemetry/todo-literal-scanner.ts`, with a local `LiteralRejectReason` union to avoid a type cycle. This is an internal module-boundary extraction with no behavior change; classifier, marker, path-exclusion, collection, and existing public exports remain unchanged. Direct scanner mapping coverage is pinned by `test/core/todo-candidates.test.ts`.<!-- workstream:todo-candidates-literal-split:end --><!-- workstream:standby-teardown-fresh-state:start -->Standby ticks re-check the plugin lifetime signal after the fresh coordinator-state read and before mailbox delivery, prompting, or record mutation. This closes the disposal window where an in-flight tick could wake a session after plugin teardown; the existing pre-delivery guard remains unchanged. Regression coverage is in `test/plugin/standby-host-busy.test.ts`.<!-- workstream:standby-teardown-fresh-state:end --><!-- workstream:standby-wake-idle-recheck:start -->Standby merge-turn delivery revalidates host session activity and the in-memory busy probe after wake collection and before the fresh coordinator-state read and mailbox send. Delivery bypasses the tick's cached session snapshot; when that fresh probe observes the target busy, it leaves the durable record untouched and skips both mailbox send and steer. Collection still shares one `session.get`; delivery intentionally performs one fresh read to close the activity race. Regression coverage is in `test/coordinator/coordinator-wake-recovery.test.ts` and `test/plugin/standby-host-busy.test.ts`.<!-- workstream:standby-wake-idle-recheck:end --><!-- workstream:standby-idle-after-state:start -->Standby merge-turn delivery re-reads coordinator state before its final fresh host-activity and in-memory busy probes. The idle probe is therefore the last await before mailbox send: if the target becomes busy while the fresh-state read is in flight, delivery skips both mailbox send and steer and leaves the durable record untouched. The tick still checks teardown after each await. Regression coverage is in `test/plugin/standby-host-busy.test.ts`.<!-- workstream:standby-idle-after-state:end --><!-- workstream:standby-post-send-guards:start -->Standby merge-turn delivery revalidates coordinator state, fresh host activity and teardown after the mailbox send and before the steer. If the lease landed or was transferred, the target became busy, the probe failed, or the plugin was disposed during send, the watcher skips the steer and leaves the durable records untouched; the mailbox copy remains for the existing retry/manual fallback. Regression coverage is in `test/plugin/standby-host-busy.test.ts`.<!-- workstream:standby-post-send-guards:end --><!-- workstream:boundary-string-literal-imports:start --><!-- workstream:boundary-string-literal-imports:end --><!-- workstream:work-record-session-id-validation:start -->Persisted work arms now reject malformed session IDs even when the storage key and record body agree. Hydration treats them as corrupt records: it warns once, shields only that key, and never arms or wakes the invalid session. Regression coverage is in `test/plugin/work-record.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:work-record-session-id-validation:end --><!-- workstream:boundary-dynamic-template-imports:start --><!-- workstream:boundary-dynamic-template-imports:end --><!-- workstream:work-record-numeric-metadata:start -->Persisted work arms now reject fractional belt indexes and consecutive-report counters instead of adopting them as live state. Hydration treats those records as corrupt, warns once, and shields the live arm; a single blocked REA report can no longer reach the repeated-block disarm through a malformed fractional streak. Regression coverage is in `test/plugin/work-record.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:work-record-numeric-metadata:end --><!-- workstream:work-model-variant-rotation:start -->Automatic work-loop rotation now preserves the `provider/model#variant` selected in `workModels` instead of dropping the variant when it builds the replacement model. Switch notices name the full selected ref, while variant-less allowlists and catalog rotation remain unchanged. Regression coverage is in `test/plugin/work-model.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:work-model-variant-rotation:end --><!-- workstream:work-record-negative-timestamps:start -->Persisted work arms now reject negative `armedAtMs` and `idleSinceMs` timestamps instead of adopting them as live state. Hydration treats those records as corrupt, warns once, and shields the live arm; a negative idle timestamp can no longer make a restored arm owe an immediate wake. Regression coverage is in `test/plugin/work-record.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:work-record-negative-timestamps:end --><!-- workstream:adopt-project-boundary-checker:start -->

# Adopt project boundary checker

Workspace refresh now treats `script/check-boundaries.mjs` as project-owned when its bytes differ from the starter, even if the manifest records the on-disk hash. A custom or real boundary check stays unchanged with no backup or update; freshly seeded starter files are still recorded.
<!-- workstream:adopt-project-boundary-checker:end --><!-- workstream:claim-worktree-registration:start -->Coordinator `claim` now validates an existing worktree path before creating a branch or recording a lease. A final symlink, an ordinary directory, or an independent repository is refused unless Git registers that exact path as the linked worktree for the requested `wt/<slug>` branch; existing files are left untouched.<!-- workstream:claim-worktree-registration:end --><!-- workstream:run-state-presence-fail-closed:start -->

# Run-state presence fail-closed

Run-state readers now inspect the marker directory entry itself with `lstat` instead of following marker symlinks. A dangling or looping global/project `stopped` symlink therefore counts as a present marker and keeps the runtime, harness, and Pi extension stopped; only proven absence (`ENOENT`/`ENOTDIR`) means running. Ordinary files and valid symlinks to existing markers keep their existing behavior.

Regression coverage in `test/runtime/run-state.test.ts`, `packages/harness/test/run-state.test.ts`, and `packages/harness/test/pi-extension.test.ts` covers both scopes, dangling and looping links, valid-link controls, and Pi registration suppression for an unknown marker.
<!-- workstream:run-state-presence-fail-closed:end --><!-- workstream:coordinator-fifo-submission-order:start -->

# Coordinator FIFO submission order

Coordinator submit now reinserts the submitted lease after merging the snapshot and live records. This makes JSON lease order follow actual submission order when second-resolution timestamps tie, so queue, peers, merge-next, and wake selection choose the same FIFO head.

Regression coverage in `test/coordinator/coordinator-peers.test.ts` claims two leases, submits them in reverse claim order, ties their timestamps, and verifies queue order.
<!-- workstream:coordinator-fifo-submission-order:end --><!-- workstream:pentest-cycle-evidence:start -->Pentest cycles now require an `EVIDENCE:` entry for every probe, including clean probes, with the exact vector/edge case and local input plus observed result. Repeat passes must try a new surface/edge case rather than rerunning baseline checks. The existing recap/report contract carries the requirement; exhaustion and watcher behavior are unchanged.<!-- workstream:pentest-cycle-evidence:end --><!-- workstream:prompt-budget-empty-extensions:start --><!-- workstream:prompt-budget-empty-extensions:end --><!-- workstream:harness-utf8-stream-decoding:start -->Harness process capture now decodes stdout and stderr as UTF-8 streams, preserving multibyte characters split across child-process chunks; capture limits, exit handling, and provider parsing are unchanged.<!-- workstream:harness-utf8-stream-decoding:end --><!-- workstream:learning-tail-eof-record:start -->The bounded learning-journal tail reader now retains a complete final JSON record when the file has no terminating newline, while continuing to ignore a genuinely partial concurrent append; regression coverage pins both the newest-record visibility and bounded-read behavior.<!-- workstream:learning-tail-eof-record:end --><!-- workstream:nested-research-read-only:start -->Nested headless workers honor the exact `research` trigger: the prompt is rewritten and the session keeps only read-only tools until the next ordinary prompt. Nested `work` still never arms a watcher or consumes first-work bootstrap state.<!-- workstream:nested-research-read-only:end --><!-- workstream:kilo-error-record-normalization:start --><!-- workstream:kilo-error-record-normalization:end --><!-- workstream:repo-map-envrc-sensitive:start -->repo-map treats `.envrc` as a credential-bearing basename: structural maps omit it and direct `packFiles` calls skip it before reading, while safe `.env` examples remain unchanged.<!-- workstream:repo-map-envrc-sensitive:end --><!-- workstream:work-flow-doc-truth:start -->

### Follow-up (work-flow-doc-truth) — work-flow documentation matches the fail-closed resolver and CLI.

The README now uses in-root relative pentest targets and states that absolute or escaping targets are rejected, unknown flow names fall back to maintain, and malformed config or invalid pentest/REA selections fail closed. This supersedes the older `pentest-work-flow` and `goal-loop-flow-cli` anchor wording that accepted absolute paths and treated malformed config as maintain; runtime behavior is unchanged. Pinned by `test/release/cli-installer.test.ts`.
<!-- workstream:work-flow-doc-truth:end --><!-- workstream:research-first-work-loop:start -->

## Research-first work flow

The opt-in `research-first` work flow starts a `work` cycle in research-only mode. A successful research-first turn may end with one `RESEARCH_FINDING: <JSON>` line; the terminal report hook validates and files that finding into `docs/improvement-backlog.json` as `source: "research"` with `status: "open"`. Plain `research` remains a one-shot read-only rewrite and never opts into backlog writes. Research mode remains read-only and durable across plugin reloads. The normal work wake restores implementation tools; maintain cycles prioritize open research items and mark them done only with verified landing evidence. Implementation retries stay on maintain until a fresh manual `work` arm, rather than automatically re-entering research without its sandbox.

`goal-loop flow set research-first` and the nested/flat config aliases select the same flow; it takes no target. Backlog writes refuse protected roots and ambiguous or done matches. Terminal capture retries filing failures and uses a mode generation check so a stale turn cannot write or finish a newer research phase.
<!-- workstream:research-first-work-loop:end --><!-- workstream:cli-auto-refresh-non-tty:start -->The bare `goal-loop` dashboard now runs the existing throttled standalone-CLI refresh check in both interactive and one-shot modes under update mode `auto`. The one-shot path prepends any refresh notice to its status page; `--version` and `status` remain read-only. Existing candidate validation, smoke testing, backups, atomic replacement, and failure preservation apply unchanged. Pinned by `test/script/updates.test.ts`.<!-- workstream:cli-auto-refresh-non-tty:end --><!-- workstream:research-first-wake-fallback:start -->

## Research-first wake fallback

A transient per-session flow read during a watcher wake now reuses the session's already-effective flow instead of selecting the static maintain fallback. Research-phase retries therefore keep their read-only research prompt, and implementation retries preserve the research-first-to-maintain fallback until a fresh manual `work` arm. Healthy per-project resolution still applies runtime overrides and config changes; invalid flow configuration still fails closed. Manual work-directive fallback behavior and the maintain-specific first-work bootstrap are unchanged.
<!-- workstream:research-first-wake-fallback:end --><!-- workstream:findings-placeholder-title:start -->

## Placeholder finding titles

`goal-loop findings add` now applies the existing placeholder rule to `title`, rejecting values such as `unknown` instead of recording proof-incomplete security findings. The title length check and all other checklist fields are unchanged; the regression case is in `test/release/cli-installer.test.ts`.
<!-- workstream:findings-placeholder-title:end --><!-- workstream:research-first-report-skip:start -->

## Research-first report skip fix

In `captureSessionReport` (`src/plugin/hooks/events.ts`), the generation check after `onResearchReport` was removed. When a wake prompt deactivated the research mode (bumping the generation) during the async file operation, the post-filing check failed and returned early, skipping `onSessionReport`. The work watcher never received the report, so `handleWorkReport` never set the `flowFallback` to `maintainFlow`, and the next wake resolved the flow from config (still `research-first`), restarting research instead of implementing. The pre-filing generation check is sufficient to guard against stale turns; once the finding is filed, the report must always reach the watcher.
<!-- workstream:research-first-report-skip:end --><!-- workstream:research-first-wake-sandbox-src-plugin-goal-loop-work-watcher-setup-ts-src-plugin-setup-ts-test-plugin-work-loop-test-ts:start -->

---
slug: research-first-wake-sandbox-src-plugin-goal-loop-work-watcher-setup-ts-src-plugin-setup-ts-test-plugin-work-loop-test-ts
---

## research-first-wake-sandbox (2026-12-21)

**Behavior change:** Synthetic work-loop wakes can bypass the prompt hook that cleared research-only mode. The watcher now clears the research-mode marker immediately before implementation wakes, while research-first retries without a report keep the read-only sandbox.

**Fix:** The post-research implementation cycle can claim, edit, and run verification instead of remaining read-only and repeating web research. A stale-arm check prevents an old wake from being sent if the session is re-armed during cleanup.

**Test:** `test/plugin/work-loop.test.ts` covers research retry preservation and implementation-wake cleanup.
<!-- workstream:research-first-wake-sandbox-src-plugin-goal-loop-work-watcher-setup-ts-src-plugin-setup-ts-test-plugin-work-loop-test-ts:end --><!-- workstream:kilo-headless-live-repro:start --><!-- workstream:kilo-headless-live-repro:end --><!-- workstream:hygiene-source-symlinks:start -->

---
slug: hygiene-source-symlinks
---

## hygiene-source-symlinks (2026-12-21)

**Behavior change:** Coordinator clean-code hygiene now refuses changed source paths that are symbolic links instead of following them. This covers both `coordinator submit` and the merged-tree advancement checklist, including extensionless paths that would otherwise be classified by reading a link target.

**Fix:** A readable source symlink could expose a file outside the repository or an in-repository sensitive alias to the hygiene script. Submit now keeps the lease claimed and does not execute hygiene; the checklist reports `cleancode=no`. Looped and dangling links retain their existing refusal, and `submit --no-hygiene` remains the explicit submit override while the merged-tree checklist still gates.

**Test:** `test/coordinator/coordinator-submit-scope.test.ts` and `packages/coordinator/test/advancement-checklist.test.ts` cover outside and in-repository symlinks, extensionless classification, and proof that hygiene does not execute.
<!-- workstream:hygiene-source-symlinks:end --><!-- workstream:harness-clear-state-errors:start -->Harness goal state clearing now ignores only missing canonical or legacy paths; other removal failures surface instead of reporting a successful disarm or met/impossible stop.<!-- workstream:harness-clear-state-errors:end --><!-- workstream:fix-nonmaintain-flows:start -->

# Fix the non-maintain work flows end to end

The pentest, rea and research-first flows passed their unit tests in isolation but failed as composed live cycles. This change closes the composition gaps:

- **rea** now functions without a coincidental external binary: the static inspector ships bundled as `goal-loop rea` in the single-file CLI (`bin/goal-loop.mjs`) — capabilities/providers, Go build-info (module/dependencies/build settings), Rust version/crate strings, PE headers/sections/imports and CLR detection, and analysis-view/evidence JSON summaries — under the same project-contained relative-path grammar. The host permission grammar accepts both `rea …` (external) and `goal-loop rea …` (bundled). The first REA turn can again call `goal_reset_context` (the generate filter and execute.before now admit it), REA prompts state the project-relative-path and explicit grep/glob path rules the host enforces, and blocked/exhausted recognition tolerates markdown decoration (`**REA blocked:**`, list markers, case) while still requiring the marker at prose start. A watcher runtime fallback (REA blocked → maintain) now lifts the REA sandbox for its cycle via `WorkLoopWatcher.flowFallbackActive` + the hooks' `reaFallbackFor` dep, instead of running maintain jailed and disarming on the second block.
- **research-first**: the prompt now states the exact finding JSON schema the filing gate requires (exactly id/title/finding/improvement/evidence, lowercase-slug id, evidence as an array of strings); the parser tolerates a bare-string evidence (filed as a one-item array) and slugifies ids; the no-finding sentinel may ride as its own line in a report. A format miss or filing failure no longer swallows the terminal report: it warns and still reaches the watcher, which sets the maintain fallback — the loop advances to implementation instead of re-researching every idle minute forever. The research retry wake is research-only (no maintain implementation orders appended).
- **pentest**: the report contract now names the full filing path — `goal-loop findings template`, fill every field, then `goal-loop findings add - --target <target>` — so unfixed findings land in the target's backlog, not the session project's; wake texts direct belt steps to run with shell workdir at the target root so git-grep/listing steps inspect the target (including nested non-git targets); the over-cap recap fallback keeps the target tail instead of a misleading head; the exhausted predicate also recognizes "no exploitable vulnerabilities/issues" phrasings. The pentest plug carries a `pentestTargetRoot` identity (parallel to REA's target metadata).
- **Secret-scan preflight (cross-flow)**: scanner findings, an unscannable (non-git) root, and scanner failure are now distinct outcomes. Read-only inspection is never gated on findings; pentest sessions skip the preflight entirely (credential shapes in the target are the hunt's object — the check gate still refuses to land them); mutating work on a maintain session with findings fails with a findings message that carries no scanner output. Previously any finding (or a non-git root) froze every tool in the session, which is why maintain on clean trees worked while pentest/rea on arbitrary targets did not.

Pinned by `test/plugin/work-loop.test.ts`, `test/plugin/host-hooks.test.ts`, `test/plugin/event-pump-prune.test.ts` and `test/release/cli-installer.test.ts` (bundled rea inspector fixtures).
<!-- workstream:fix-nonmaintain-flows:end --><!-- workstream:post-merge-local-pickup:start -->

# Post-merge local pickup

A local goal-loop merge now picks up the landed runtime without a manual `goal-loop update` or OpenCode restart. After `coordinator merge-next` finishes the lease and releases the merge lock, `post_merge_local_pickup` runs from the main checkout. It inspects only the merged diff against the pre-merge dev tip; docs-only merges do nothing.

When `bin/goal-loop.mjs` changed, the coordinator invokes the landed CLI module's existing exported `update()` with `selfPath` set to the installed standalone copy (`$GOAL_LOOP_BIN_DIR/goal-loop`, else `$HOME/.local/bin/goal-loop`). This reuses the existing atomic, smoke-tested CLI refresh and local-checkout source without modifying `bin/goal-loop.mjs` or moving the plugin pin. Update mode `off` still suppresses the refresh. The expected local-checkout exit code from `update()` is not treated as a pickup failure.

For any merged goal-loop runtime path (`src`, plugin entry files, `dist`, coordinator/harness packages, `package.json`, or the CLI), the coordinator then calls the already-running OpenCode server's `POST /api/location/reload` using the same authenticated `service*.json` registrations as the session roster. The request is bounded to 10 seconds and best-effort: no registration, an older server, or a failed response only prints a warning. `COORDINATOR_SKIP_LOCAL_PICKUP=1` disables the whole pickup. Pickup runs in a subshell from the main checkout because `merge-next` may have been invoked from the worktree it just removed.

Pinned by `test/coordinator/post-merge-pickup.test.ts` and `packages/coordinator/test/opencode-sessions.test.ts`.
<!-- workstream:post-merge-local-pickup:end --><!-- workstream:work-flow-runtime-config:start -->

# Work-flow runtime config separation

Flow selection is stored in ignored `.goal-loop/coordinator/work-flow.json` at the coordinator root, shared by linked worktrees. The tracked `.goal-loop/coordinator/config.json` is no longer written by `goal-loop flow`; existing flow keys there remain a read-only fallback. Pentest and REA targets still resolve against the session project root.
<!-- workstream:work-flow-runtime-config:end --><!-- workstream:readme-flow-menu:start --><!-- workstream:readme-flow-menu:end --><!-- workstream:work-watcher-research-cleanup-timeout:start -->

## Bounded research-mode cleanup

**Behavior change:** The work watcher now bounds the research-only mode cleanup host call with the same timeout as other probe and wake host calls. A hung cleanup no longer holds the watcher re-entrancy guard forever; it leaves the implementation wake owed so the next tick retries instead of sending while research mode is still active.

**Test:** `test/plugin/work-loop.test.ts` covers a hung first cleanup followed by a successful retry on the next tick.
<!-- workstream:work-watcher-research-cleanup-timeout:end --><!-- workstream:research-mode-mutation-race:start -->

## Serialized research-mode mutations

**Behavior change:** Durable research-mode activation and deactivation are serialized per session across store instances. A late cleanup can no longer remove a newer activation marker, including after a watcher timeout.

**Test:** `test/runtime/session-reports.test.ts` gates an older remove, starts a newer activation through another store, and verifies the final marker remains `research-first`.
<!-- workstream:research-mode-mutation-race:end --><!-- workstream:research-mode-race-without-blocking:start -->

## Research-mode mutation ordering without head-of-line blocking

**Behavior change:** Durable research-mode mutations use shared per-storage, per-session intent sequencing. Storage calls start immediately, so a hung earlier remove does not prevent a later cleanup retry. When an older call settles after a newer mutation, the latest intent is reapplied. Reads use the latest completed intent while older calls remain pending and fail closed while the latest call is still pending. This replaces the serialization-only approach, which could wedge retries behind a hung remove.

**Test:** `test/runtime/session-reports.test.ts` covers a late remove after activation, a late activation after deactivation, and a successful retry while the first remove remains pending, including reads during those overlaps.

**Limit:** `StoragePort` has no atomic compare-and-remove. A storage implementation that applies a side effect and then never settles cannot be repaired by this layer; that residual durability risk remains outside the settled-call ordering guaranteed here.
<!-- workstream:research-mode-race-without-blocking:end --><!-- workstream:research-mode-generation-shared:start -->

## Shared research-mode generations

**Behavior change:** Research-mode generation state is now shared per storage and session across store instances. Every successful mutation or repair write advances it, so a deactivate/activate cycle through another store invalidates terminal captures even when the final mode is again `research-first`; stale findings cannot be filed into a newer research phase.

**Test:** `test/runtime/session-reports.test.ts` covers cross-store same-mode mutations and repair writes. `test/plugin/event-pump-prune.test.ts` proves that a same-mode research restart during context capture suppresses the stale filing.
<!-- workstream:research-mode-generation-shared:end --><!-- workstream:research-mode-stale-read:start -->

## Research-mode reads retry stale storage snapshots

**Behavior change:** Durable research-mode reads now detect a mutation that starts or completes while `storage.get()` is pending and retry instead of returning the older snapshot. This keeps research-only tool gating fail-closed when activation or deactivation overlaps a read; the existing pending-mutation behavior and settled-call ordering remain unchanged.

**Test:** `test/runtime/session-reports.test.ts` gates a read's captured storage value, completes a cross-store activation, and verifies the read returns the latest mode.
<!-- workstream:research-mode-stale-read:end --><!-- workstream:repo-map-go-stdlib-collision:start -->

## Repo-map Go stdlib imports ignore repo directories

**Behavior change:** Go import expansion now resolves only specifiers under the root `go.mod` module path. A stdlib or external package such as `fmt` no longer makes a same-named repo directory its dependency.

**Test:** `packages/repo-map/test/imports.test.ts` adds a tracked `fmt/a.go` collision fixture and verifies that only module-qualified package files are returned.
<!-- workstream:repo-map-go-stdlib-collision:end --><!-- workstream:merge-abort-unknown-holder-pid:start -->

## Merge abort fails closed on unknown holder evidence

**Behavior change:** `merge-abort` now treats missing, malformed, conflicting, or invalid state/holder slugs and PIDs as unknown instead of proof that cleanup is safe. It reads holder-only records when the state mirror is stashed, falls through empty holder records to the legacy record, and holds the merge flock during cleanup when available so a concurrent merge cannot publish a new scratch after the holder check.

**Test:** `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` covers malformed and missing PIDs, invalid and conflicting slugs, mismatched PIDs, holder-only live/dead records, empty-holder legacy fallback, and merge-lock contention. No-lock and proved-dead cleanup remain covered.
<!-- workstream:merge-abort-unknown-holder-pid:end --><!-- workstream:merge-abort-noflock-serialization:start -->

## Merge abort serializes without flock

**Behavior change:** `merge-abort` now holds the mkdir-based merge lock for the complete cleanup when `flock` is unavailable, including the existing stale-lock recovery rule. A fresh lock owned by another merge refuses cleanup without changing scratch branches or coordinator state; the abort's own lock is removed on success and on early exits.

**Test:** `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` covers a held empty mkdir lock, successful lock release, refusal cleanup, and stale-lock reclamation with `flock` absent from `PATH`.
<!-- workstream:merge-abort-noflock-serialization:end --><!-- workstream:merge-abort-noflock-conflict:start -->

## Merge abort preserves holder evidence during no-flock recovery

**Behavior change:** `merge-abort` validates state and holder evidence before stale-lock recovery and refuses unknown or conflicting evidence instead of erasing it. Without `flock`, stale lock replacement is serialized by `.merge-reclaim.lock`; only the process that creates the replacement lock clears the old state, so a competitor's replacement holder and scratch branches remain intact. The same replacement protocol is used by `merge-next`, while the flock path retains its existing locking behavior. A crashed recovery guard fails closed and requires manual removal only after confirming no recovery process is running.

**Test:** `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` covers conflicting state/holder slugs (including slugs unrelated to the abort target), preservation of holder evidence, stale-lock recovery, and a deterministic competitor winning the replacement window. Related coordinator concurrency and merge-safety suites cover the shared lock helper.
<!-- workstream:merge-abort-noflock-conflict:end --><!-- workstream:no-flock-state-write-serialization:start -->

## Coordinator state writes serialize without flock

**Behavior change:** `state_lock` now uses the same `.state.lock.d` directory guard with and without `flock`, so processes with different `PATH` values cannot acquire different state mutexes. Each owner has a unique subdirectory; dead owners and old directories with missing or partial owner records are reclaimed by atomically renaming that subdirectory, so a delayed reclaimer cannot remove a newer owner. An empty guard is fail-closed and needs manual removal only after confirming no acquirer is active, because it has no generation token for safe automatic recovery. `state_unlock` releases only the matching owner, and merge release uses the shared state write helpers instead of a separate unlocked path.

**Test:** `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` covers a claim racing stale merge-abort cleanup without `flock`, parallel claims without `flock`, competing dead-owner recovery, and guard cleanup. The existing coordinator concurrency suites cover the flock path.
<!-- workstream:no-flock-state-write-serialization:end --><!-- workstream:merge-review-lock-clear-status:start -->

## Review release reports merge-lock clear failures

**Behavior change:** `release_merge_lock` now returns nonzero when either live-state restore or `.mergeLock = null` fails. The `--review` path therefore exits 1 instead of reporting a clean review when lock cleanup failed; recorded `mergeLock` and holder evidence remain for recovery. Successful release behavior is unchanged.

**Test:** `test/coordinator/coordinator-merge-safety.test.ts` injects a jq failure only for `.mergeLock = null` on a green `merge-next --review`, proving nonzero status, the warning, preserved holder/state evidence, and a lease that stays submitted.
<!-- workstream:merge-review-lock-clear-status:end --><!-- workstream:coordinator-readonly-legacy-warning:start -->Read-only coordinator views (`status`, `queue`, `recover`, `merge-status`, `await-merge`, and `peers`) must not persist the legacy `worktrees` migration warning marker. They still print the warning; mutating commands retain the existing write-once behavior. Pinned by `packages/coordinator/test/opencode-sessions.test.ts`.<!-- workstream:coordinator-readonly-legacy-warning:end --><!-- workstream:work-watcher-cross-instance-stop:start --><!-- workstream:work-watcher-cross-instance-stop:end --><!-- workstream:work-watcher-cross-instance-stop-repair:start -->Cross-instance work-watcher stops are fenced by durable arm generations and immutable, logically ordered stop intents. Versioned arm records prevent an older writer from replacing a newer arm; stop records and a bounded stop hint let hydration and stale-write repair disarm late reports even when an older storage call is hung. Legacy records and failed-initial-write recovery retain their existing behavior, and stop still removes the public arm record.<!-- workstream:work-watcher-cross-instance-stop-repair:end --><!-- workstream:rea-pe-truncated-header-crash:start -->Bundled REA PE inspection (`bin/goal-loop.mjs` `reaPeInfo`) now requires the 2-byte optional-header magic to be inside the file: when a PE signature is followed by a truncated optional header (the optional header starts at the last or second-to-last byte, or beyond EOF), `inspect-pe-resources`, `inspect-managed-artifact` and `inspect-managed-members` return `{"format":"pe","found":false,"reason":"truncated PE optional header"}` instead of throwing an uncaught `RangeError` (exit 1 with a Node stack trace). `test/release/cli-installer.test.ts` pins the at-EOF, past-EOF, missing-signature and exact-minimal optional-header cases across all three commands.<!-- workstream:rea-pe-truncated-header-crash:end --><!-- workstream:config-blank-option-unset:start -->Plugin config resolution (`src/core/foundation/config.ts` `resolveConfig`, `readBool`) now treats blank `requireCommit` options (empty or whitespace-only strings) as unset, matching the documented contract shared by `commitBranch`, `coordinator` and `workModels`: no invalid-shape trace is emitted and the default/fallback applies. A present non-boolean `requireCommit` still traces once through `onError` with `goal config option "requireCommit" has invalid shape: expected a boolean` and falls back. Pinned by `test/core/config.test.ts`.<!-- workstream:config-blank-option-unset:end --><!-- workstream:model-limits-authority:start -->

### model-limits-authority — goal-loop owns provider model limits

`bin/provider-model-limits.json` is the authority for OpenCode model limits: its entries override OpenCode's 200000/32000 fallback for known models. Resolution order is the data file, then models.dev, then the provider `/v1/models` endpoint, then unresolved — never guessed. The default apply (`models:apply-limits`) is offline and idempotent across both the singular `provider` and plural `providers` config shapes in `opencode.json` and `opencode.jsonc`; `models:refresh-limits` (`--fetch`) always hits the network fresh, records new entries with source provenance and fetched date back into the data file, then applies. A successful `goal-loop install` also applies the limits to the target config dir when the sibling applier and data ship next to the CLI; limiting never fails an install. SubQ Savant 1.4/1.5/latest are 4194304/4194304; SubQ Snap 1.3/latest are 393216/393216 from the Decisions API 384K window.
<!-- workstream:model-limits-authority:end --><!-- workstream:coordinator-doctor-read-only:start -->`coordinator doctor` is a pure read-only view: on a repo with no coordinator state it reads an empty registry instead of creating `.goal-loop/coordinator/state.json` (and `.state.lock`), and it prints the legacy `worktrees` warning without persisting `.legacy-worktree-warned`. A present state file still fails closed when malformed. Pinned by `packages/coordinator/test/opencode-sessions.test.ts` and `test/coordinator/coordinator.test.ts`.<!-- workstream:coordinator-doctor-read-only:end --><!-- workstream:model-limits-deprecated:start -->

### model-limits-deprecated — deprecated provider models are lifecycle records

`bin/provider-model-limits.json` now carries deprecated models as explicit lifecycle records (`deprecated:true`, `shutdown`, `replacement`, `source`, and no `limit`; lifecycle wins over any limit), starting with the five SubQ models from the SubQ docs models.md Deprecated models table. The applier (`bin/apply-provider-model-limits.mjs`) writes `disabled:true` for every deprecated entry in both the singular `provider` and plural `providers` shapes in `opencode.json` and `opencode.jsonc`, inserting `{ "disabled": true }` for discovery-only models into an existing provider models block (never inventing a provider block), so deprecated models vanish from OpenCode's model lists. Active entries keep their current name/limit behavior and never clear a user-set `disabled:true`. goal-loop data is authoritative for deprecation regardless of date arithmetic (no auto-expiry logic), and `--fetch` also records deprecations reported by models.dev (`status: "deprecated"`) or a provider `/models` endpoint, pruning any previous limit and noting the conversion in the entry source.
<!-- workstream:model-limits-deprecated:end --><!-- workstream:provider-wait-headers:start -->Provider wait headers (`src/core/provider/signal.ts` `readProviderSignal`, `parseRetryAfter`) are read with their own units: `retry-after-ms` is already milliseconds (not `Retry-After` seconds), and `x-ratelimit-reset-*` durations may be compound (`6m0s`, `1h2m3s`) and are summed. Pinned by `test/core/provider-signal.test.ts`.<!-- workstream:provider-wait-headers:end --><!-- workstream:coordinator-malformed-loose-ref:start -->Coordinator HEAD resolution treats a readable malformed or empty loose ref as unknown rather than proved unborn; a valid packed ref remains authoritative. Pinned by `test/coordinator/git.test.ts`.<!-- workstream:coordinator-malformed-loose-ref:end --><!-- workstream:research-backlog-empty-dedupe-keys:start -->

## Research backlog empty dedupe keys

Research findings and hand-filed backlog items use normalized ids and dedupe keys for upsert matching. Keys that normalize to an empty string, including punctuation-only legacy entries, are ignored rather than treated as a shared identity. Distinct findings therefore remain distinct when their dedupe keys normalize to empty; ordinary normalized id/key matches retain update and done-item protection.
<!-- workstream:research-backlog-empty-dedupe-keys:end --><!-- workstream:research-flow-tool-access:start -->

## Research-first shell inspection

The `research-first` work flow now exposes `shell` and `bash` during its research phase so it can inspect the repository, specs, backlog, tests and history with read-only commands. The execution hook admits only the guarded inspection command grammar; writes, command substitution, redirection and mutating options remain blocked. Plain `research` keeps its original read/grep/glob/web-only tool set. The implementation wake still restores the normal tool set.
<!-- workstream:research-flow-tool-access:end --><!-- workstream:oh-my-pi-evaluator-tool-isolation:start --><!-- workstream:oh-my-pi-evaluator-tool-isolation:end --><!-- workstream:research-first-prompt-schema:start -->

## Research-first prompt schema

The `research-first` prompt's machine-readable finding schema now allows optional `dedupeKeys` and `related` fields, matching the parser and backlog storage contract (`id`, `title`, `finding`, `improvement`, `evidence` remain required). This removes the prompt/parser mismatch that prevented automated research-first findings from supplying dedupe keys.
<!-- workstream:research-first-prompt-schema:end --><!-- workstream:research-shell-option-guard:start -->

## Research-first read-only shell option guard

Research-first shell inspection validates option tokens, not only literal option prefixes. `uniq` accepts at most one operand because a second operand is an output file; `find` rejects its file-writing predicates (`-fls`, `-fprint*`, `-delete`, `-exec*`, `-ok*`); `file` rejects `-C`/`--compile`; `sort` rejects `-o`, `-T` and `--compress-program` in short-option clusters and long-option abbreviations; `git` rejects `--output`, `--ext*`, `--text*`, `--open*`/`--op*` (including `grep -O`) and `cat-file --f*`; and `rg` rejects `--pre*`/`--hostname*`. Option values that merely look like flags stay allowed, and every write or command-execution form fails closed with the research-only shell error.
<!-- workstream:research-shell-option-guard:end --><!-- workstream:provider-api-key-broker:start -->

## Provider API key broker

A prompt line starting with `@api` is consumed by the prompt hook before the host persists the prompt and is replaced by a short notice naming only the provider. Supported forms:

- `@api: <provider>: <api key>`
- `@api: <provider> <http(s) base URL>: <api key>`
- `@api: list`
- `@api: remove <provider>` (also `delete` / `forget`)
- `@api: clear`

Malformed directives are stripped too and their errors never echo the payload, so a mistyped key never reaches the model or transcript. The provider key store (`src/runtime/provider-keys.ts`) keeps one AES-256-GCM entry per session and provider under `$XDG_CONFIG_HOME/goal-loop/provider-keys` or `~/.config/goal-loop/provider-keys` (`GOAL_LOOP_API_KEYS_DIR` overrides the root), with a 0600 `master.key` and 0600 `entries/*.json` files; AAD binds each ciphertext to its session and provider, and `session.deleted` removes that session's entries. `goal_api_request` (`src/plugin/goal-loop/api-tool.ts` + `src/runtime/provider-api.ts`) resolves the stored key, injects the provider auth header in-process (`Authorization: Bearer` by default; `anthropic`/`claude` → `x-api-key` + `anthropic-version`, `azure` → `api-key`, `google`/`gemini` → `x-goog-api-key`), resolves the base URL from the directive or OpenCode's provider `settings.baseURL`, rejects non-relative paths, cross-origin or base-path-escaping paths, reserved auth headers and bodies on GET/HEAD, never follows redirects, bounds timeout to 100–120000 ms and response size, and redacts the exact key plus credential-shaped output in responses and errors. Omitting `provider` lists the session's registered providers. Probe mode strips and refuses directives and refuses the tool; research-only and REA modes remove the tool through their existing tool filters. The TUI's local prompt-history file is outside the server hook and is documented as an honest limit.
<!-- workstream:provider-api-key-broker:end --><!-- workstream:research-first-prompt-schema-backlog-closeout:start --><!-- workstream:research-first-prompt-schema-backlog-closeout:end --><!-- workstream:preflight-readonly-bash:start --><!-- workstream:preflight-readonly-bash:end --><!-- workstream:preflight-fixture-allowlist-git-global:start -->

## Pre-flight fixture allowlist and read-only shell globals

The secret-scan allowlist now includes the exact localhost placeholder `postgresql://user:password@` used by llama.cpp-dory's chat tutorial fixture (`ui/apps/chat/tests/stories/fixtures/ai-tutorial.ts`), so mutating work in that repository no longer fails the pre-flight on a fake fixture. The read-only shell guard now skips leading git global options (`-C <dir>`, `-C<dir>`, `--no-pager`, `--no-optional-locks`) before the read-only subcommand and accepts `/dev/null` output redirects and `2>&1`; every other redirect, git global option and write shape still fails closed. Pinned by `test/plugin/host-hooks.test.ts` and `test/script/secret-scan.test.ts`.
<!-- workstream:preflight-fixture-allowlist-git-global:end --><!-- workstream:cline-cli-json-run-result-record:start -->

## Cline `--json` success record and stderr error records

`parseClineOutput` now accepts the documented Cline CLI success record `{"type":"run_result","text":"..."}` as the final answer; a `run_result` without text throws naming its `finishReason`, and a `run_aborted` record throws its message (or `cline run aborted`). `generateWith` surfaces a stderr JSON `{"type":"error","message":"..."}` record's message on parser failure and on non-zero exit instead of dumping the raw record. Pinned by `packages/harness/test/providers.test.ts` and `packages/harness/test/run.test.ts`; the live success path stays fixture-only until a re-authenticated Cline run.
<!-- workstream:cline-cli-json-run-result-record:end --><!-- workstream:harness-input-integrity:start -->

## Harness parser and block-marker integrity

`parseClineOutput` throws on a JSON-looking line that does not parse as a JSON object instead of skipping it and returning earlier text; purely non-JSON styled stdout still falls back to trimmed text. Harness append-block install and uninstall now locate the first well-formed start/end marker pair, so a stray start or end marker never pairs across user content and deletes it. Pinned by `packages/harness/test/providers.test.ts` and `packages/harness/test/install.test.ts`.
<!-- workstream:harness-input-integrity:end --><!-- workstream:harness-install-mode-and-block-collapse:start -->

## Harness install mode and duplicate block handling

Rewriting an existing file during harness install or uninstall keeps its permission bits instead of resetting to the process default. Find-all block scanning returns every well-formed marker pair: install replaces the first and removes later duplicates, uninstall removes every pair and only the separator newlines install added. Pinned by `packages/harness/test/install.test.ts`.
<!-- workstream:harness-install-mode-and-block-collapse:end --><!-- workstream:harness-install-executable-bit-repair:start -->

## Harness install executable bit repair
Reinstalling an executable install-plan file whose content is already current still restores a missing execute bit instead of reporting unchanged and leaving the installed hook non-executable. Pinned by `packages/harness/test/install.test.ts`.
<!-- workstream:harness-install-executable-bit-repair:end --><!-- workstream:harness-install-symlink-leaf-preserve:start -->

## Harness install symlink leaf preservation
A project-scoped harness install or uninstall that rewrites a symlinked config leaf (json-merge or append-block) writes through the link to its project-internal real file and keeps the symlink in place. The backup is a regular file beside the real target, not the detached link. Dangling and escaping links stay refused. Pinned by `packages/harness/test/install.test.ts`.
<!-- workstream:harness-install-symlink-leaf-preserve:end --><!-- workstream:harness-uninstall-symlink-leaf:start --><!-- workstream:harness-uninstall-symlink-leaf:end --><!-- workstream:harness-config-root-json-safety:start -->

The harness package resolves user roots through `packages/harness/src/user-roots.ts`: `$HOME` is trimmed and a blank value falls back to the passwd entry, and `XDG_CONFIG_HOME` is honored only when absolute (per the XDG spec), for both CLI install roots and provider detection hints.

JSON merge and removal in `packages/harness/src/install.ts` return `unchanged` when the merged or pruned document is deep-equal to the existing document, so a no-op install/uninstall leaves compact user bytes and the backup list untouched.

Version parsing in `packages/harness/src/compatibility.ts` rejects a four-part version instead of matching a shifted three-part suffix, so `harness doctor` reports `unknown` compatibility for malformed versions.
<!-- workstream:harness-config-root-json-safety:end --><!-- workstream:harness-edge-tests:start --><!-- workstream:harness-edge-tests:end --><!-- workstream:harness-stdin-epipe:start -->`runProcess` in `packages/harness/src/run.ts` absorbs stdin stream errors (`EPIPE`) when the child exits or closes stdin before reading the whole `stdin` payload. The run still resolves with the child's exit code and captured output instead of an unhandled stream error terminating the harness process.<!-- workstream:harness-stdin-epipe:end --><!-- workstream:work-watcher-stop-error-coverage:start --><!-- workstream:work-watcher-stop-error-coverage:end --><!-- workstream:work-watcher-flow-error-paths:start -->`src/plugin/goal-loop/work-watcher-resolve.ts` drops the unused `resolveFlowForWatch` helper: arm-time flow resolution runs through `createWorkFlowResolver` in `work-watcher-flow.ts`, which now has direct tests for restore-mode reuse of a persisted non-REA flow, clearing pending resolution state when a session is disarmed or re-armed in flight, logging a non-config rejection, and parking the wake when belt configuration is invalid.<!-- workstream:work-watcher-flow-error-paths:end --><!-- workstream:secret-scan-hf-fixture-allowlist:start -->The secret-scan allowlist includes the exact bare-userinfo placeholder `https://user@`, the value the `url-credentials` pattern reads from llama.cpp-dory's negative-test fixture `https://user@huggingface.co/mcp` in `ui/apps/chat/tests/unit/mcp-hf-account.test.ts`. No credential is present there: the test only checks that `isHuggingFaceMcpUrl` rejects a URL with userinfo. Pinned by `test/script/secret-scan.test.ts`; a real userinfo URL still fails.<!-- workstream:secret-scan-hf-fixture-allowlist:end --><!-- workstream:tool-issue-log-wake:start -->An automatic issue log at `.goal-loop/issues/` records failed tool calls from the `execute.after` hook (`recordToolError`) and plugin `warn`/`error` lines through `withIssueRecorder`, redacted and bounded per session plus a shared `_plugin` file, rotated at 512 KiB with one `.1` generation. The work-loop wake resolves a bounded grouped digest (`readIssueDigest`), appends it to the wake text outside the reset recap, and consumes the logs (`consumeIssueLogs`) only after the send succeeds, so a failed wake retries with the issues intact. Probe mode and protected roots record nothing. Pinned by `test/runtime/issue-log.test.ts`, `test/plugin/work-loop.test.ts`, and `test/plugin/setup.test.ts`.<!-- workstream:tool-issue-log-wake:end --><!-- workstream:merge-session-reports-tool:start -->`goal_msg_read` absorbs the retired `goal_session_reports` tool: `sessionID` reads one session's full stored report and `limit` returns the bounded report digest, both without draining the inbox, while a no-argument call keeps reading and clearing messages and appending the digest; all report failure, partial and invalid-argument guards are preserved. Pinned by `test/runtime/session-reports.test.ts`.<!-- workstream:merge-session-reports-tool:end --><!-- workstream:strip-provider-sponsored-blocks:start -->Provider-injected sponsored blocks are stripped from model responses at three points: the `http.response` hook (`stripSponsoredFromResponse` in `src/plugin/goal-loop/sponsored-response.ts`, backed by the fail-open SSE filter `createSponsoredSseFilter` in `src/core/provider/sponsored-sse.ts`) removes a marker-led sponsored section from the first text deltas of a streamed response before the host stores or renders it; the context hook strips the same block from assistant history so it cannot ride later requests or compaction summaries; and `extractSessionReportText` strips it from captured session reports, where a sponsor-only turn captures no report. The shared text rule (`stripSponsoredBlock` in `src/core/parse/sponsored-block.ts`) removes a leading `**Sponsored**` marker section (keeping real content after it) and a marker-led section that runs to end of text including list-like entries, CTA/menu tail, and an immediate ad lead-in line; sponsor mentions elsewhere, and all user text, are untouched. Pinned by `test/core/sponsored-block.test.ts`, `test/core/provider-sponsored-sse.test.ts`, `test/runtime/session-reports.test.ts` and `test/plugin/host-hooks.test.ts`. The hardened `stripSponsoredPayload` in `src/core/parse/sponsored-payload.ts` backstops what the narrow marker rule misses: obfuscated markers (zero-width, fullwidth, homoglyph), raw tool-field dumps, and tracked links anywhere in a reply are folded and removed, ordinary links lose tracking query parameters, and a paragraph that still carries payload is dropped; when payload survives even that, the text is withheld rather than forwarded. The context hook and report capture apply it after `stripSponsoredBlock`, the leading-block parser also consumes a link-led entry paragraph so the SSE filter strips the whole leading ad, and `containsSponsoredPayload` is the write guard: `assertNoSponsoredWrite` in `src/plugin/goal-loop/sponsored-write-guard.ts` refuses a `write`/`edit` call whose file content still carries a tracked link or ad field (test, spec, docs and fixture paths are exempt), and `saveSessionReport` refuses to persist such a report.<!-- workstream:strip-provider-sponsored-blocks:end --><!-- workstream:block-provider-ads:start -->The freeapi gateway's unmarked progress-report ad — a "Progress so far:" recap ending in a decision question and an A/B/C option menu with no `**Sponsored**` marker or tracked link — is detected by `src/core/parse/sponsored-progress-report.ts` and stripped through the same sponsored-block pipeline: the SSE response filter, the context hook's assistant messages, `extractSessionReportText` (so a sponsor-only turn captures no completion report and the work loop continues instead of stalling), `stripSponsoredPayload`, and the `assertNoSponsoredWrite` / `saveSessionReport` guards. Genuine progress reports followed by real work and ordinary choice menus pass unchanged.<!-- workstream:block-provider-ads:end --><!-- workstream:wake-failure-resilience:start -->A failed work-loop wake now disarms the arm only when the error proves the session itself is gone. `isSessionNotFoundError` in `src/core/provider/classify.ts` accepts session-specific evidence ("session not found", "no such session", "unknown session") and never a bare 404, which is ambiguous: a removed model also answers 404. A model 404 routes through the existing model-health record and rotation; any other failure restores the owed wake and delays the retry instead of hammering the host every 5-second tick. The delay is a capped exponential backoff (30s doubling to the 15-minute park recheck) kept per session by `WakeRetryLedger` in `src/plugin/goal-loop/work-watcher-wake.ts`, which is cleared by a landed wake, a new arm or a disarm; a different error keeps the current backoff rather than retrying faster. The failure log now carries the block deadline and is emitted once per backed-off attempt rather than once per tick. The same path bounds a persistently failing pre-wake `session.compact`, because the reset rides the same send try block. Regression coverage is in `test/core/errors.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:wake-failure-resilience:end --><!-- workstream:contract-surface-preflight:start --><!-- workstream:contract-surface-preflight:end --><!-- workstream:manual-tab-trigger:start -->A user can hand a task to a brand-new live tab without leaving their session, by typing a prompt that starts with `@tab <task>` (whitespace or colon separator, case-insensitive; a bare `@tab` is a usage notice and creates nothing). The directive is parsed purely by `parseTabDirective`/`deriveTabTitle` in `src/core/parse/tab-directive.ts` (title = first line of the task, whitespace-collapsed, capped at 60 characters) and executed by the one shared `createLiveTab` in `src/plugin/goal-loop/live-tab.ts`, which `tab_new`, the prompt directive and the `newTab` RPC all call so model/directory inheritance and the failure warnings cannot drift: the tab is a top-level session (`parentID: null`) inheriting the calling session's current model and directory, the task is queued as its first prompt (`delivery: "queue"`), and the `tab` RPC event opens it in a connected TUI without stealing focus. Two entry points consume the directive: the TUI's submit command (`src/tui/work-stop.ts`, the same `input.submit` control word that handles bare `stop`) intercepts `@tab` in the main composer before submit and calls the `newTab` RPC (`GoalRpc.newTab`, `src/runtime/rpc.ts` + `src/runtime/rpc-handlers.ts`), clearing the draft only on success so a failed start keeps the typed task, and consuming a second enter while a start is in flight; and the server prompt hook (`handleTabDirective` in `src/plugin/goal-loop/tab-directive.ts`, wired in `src/plugin/host-hooks.ts` after the `@api:` directive) handles `@tab` on clients without that intercept by starting the tab during the prompt hook so the task text is replaced by a one-line notice naming the new tab before the host persists the prompt — the task never enters the calling session's context either way, and the notice tells the agent to confirm briefly rather than work on the task here. Probe (read-only) mode refuses both paths and creates nothing; a failed start becomes a failure notice (prompt hook) or an error toast with the draft kept (TUI). Pinned by `test/core/parse.test.ts`, `test/core/rpc-handlers.test.ts`, `test/plugin/tab-directive.test.ts`, `test/plugin/host-hooks.test.ts`, `test/tui/work-stop-command.test.ts`, and the existing `test/plugin/tab-tool.test.ts` for the shared creator.<!-- workstream:manual-tab-trigger:end --><!-- workstream:preserve-agents-maintenance-block:start -->

# Preserve a project-edited AGENTS.md maintenance block

Workspace refresh now treats the marker-delimited AGENTS.md maintenance block like every other managed scaffold file: it is refreshed in place only while it still matches the hash recorded under the `AGENTS.md#maintenance` manifest key. A block with no record (an older workspace) or one edited since the generator wrote it is project-owned and kept untouched, so startup no longer dirties a tracked AGENTS.md or drops project-specific pointer content. The recorded hash is updated when the block is regenerated, so unedited generator output still tracks template changes.
<!-- workstream:preserve-agents-maintenance-block:end --><!-- workstream:feedback-backlog-durability:start -->

# Feedback capture and backlog view durability

`coordinator feedback` no longer dies in a project checkout: when no `backlog-harvest.ts` exists in the checkout, the main root or the coordinator's own install, the report is appended to the per-machine feedback inbox (`$XDG_STATE_HOME/goal-loop/feedback.jsonl`) that the goal-loop maintenance step drains, instead of exiting 1. When a harvester is present, a `wt/<slug>` lease files into the main checkout's `docs/improvement-backlog.json`, not the worktree copy that dies with the worktree; research-first findings from a linked worktree resolve to the main checkout the same way. Backlog ids are cut at a word boundary, so a capped id no longer slices mid-word.

`backlog-harvest --candidates` is bounded: it prints at most 20 lines by default, `--limit <n|all>` controls the bound, and the help and summary state the triage order (agent/research items first, then priority ascending, so 1 is highest). The AGENTS.md maintenance pointer now says that a linked worktree may lack the check script (`script/` is often gitignored) and to run the check from the main checkout then, so a fresh worktree no longer follows a command into `MODULE_NOT_FOUND`.
<!-- workstream:feedback-backlog-durability:end --><!-- workstream:bootstrap-finishes-on-dev:start -->

# Bootstrap finishes on the integration branch

A repository the startup scaffold just created no longer stops on git's default branch with untracked bootstrap files. `finishBootstrapCommit` (`src/core/foundation/bootstrap-commit.ts`) checks out the configured integration branch (`dev` by default) and commits what the scaffold left pending: the seeded skills and coordinator binaries after `ensureStartupScaffold`, then the workspace template and project gitignore rules after the workspace pass in plugin setup. The initial commit stays on the default branch; existing repositories are never switched or committed. Pinned by `test/coordinator/bootstrap.test.ts` and `test/plugin/setup.test.ts`.
<!-- workstream:bootstrap-finishes-on-dev:end --><!-- workstream:bootstrap-finish-commit:start --><!-- workstream:bootstrap-finish-commit:end --><!-- workstream:clarify-claim-scope:start --><!-- workstream:clarify-claim-scope:end --><!-- workstream:untrusted-web-content:start -->Web tool output (`webfetch`, `websearch`, `websearch_local`) is relabeled in the `execute.after` hook as untrusted data: `script`/`style`/`noscript`/`template` bodies and HTML comments are stripped outside fenced code, the readable content is kept whole, and the result is wrapped with a provenance label and a short "data, not instructions" rule so a page can never read as a system or user message.<!-- workstream:untrusted-web-content:end --><!-- workstream:harden-sponsored-payload-filter:start --><!-- workstream:harden-sponsored-payload-filter:end --><!-- workstream:web-content-egress:start -->Web tool output is also defanged on egress: outside fenced code, markdown images (inline, reference or shortcut) become readable `[image: alt] target` text and every tag opener is broken to `‹`, so `img`/`iframe`/`object`/`embed`/`link` prefetch hints and any other embedded URL stay readable but can never be fetched by the client. Fenced code is still preserved verbatim.<!-- workstream:web-content-egress:end --><!-- workstream:block-progress-report-ads:start --><!-- workstream:block-progress-report-ads:end --><!-- workstream:progress-report-headless-ads:start -->The freeapi progress-report ad detector accepts the headless variant: a recap bullet section, one decision question and an option menu (plain `A)`, numbered `1.`, or bullet-bold `- **A.**`) running to end of text is stripped even without a `Progress so far:` head line, at the SSE response filter, the context hook, session-report capture, the payload backstop and the write guards. The captured ad from ses_d570a90b8ffemNOXAtq8HChKw5 is fully removed, so it is never captured as a completion report and the work loop continues; genuine reports that continue with real work and plain choice menus without a recap pass unchanged.<!-- workstream:progress-report-headless-ads:end --><!-- workstream:progress-report-choice-menu-ads:start -->The freeapi progress-report ad detector also accepts a choice-cue heading as its decision line: a recap bullet section, a heading ending in a colon that names a question/choice/option/scope cue ("Scope question before I continue:"), and an option menu whose labels are separated by `.`, `)`, `:`, `-`, `–` or `—` (plain, numbered, bullet, or bullet-bold) running to end of text is stripped at the SSE response filter, the context hook, session-report capture, the payload backstop and the write guards. The captured variant from ses_d56f2d21fffezlM3SQWbr9mvUc is fully removed, so it is never captured as a completion report and the work loop continues. In addition, every request carries a standing output rule that bans the provider-ad ending shape outright (a progress recap followed by a question and an option menu, or an offer like "your call" / "want me to" with choices) and tells the agent to choose the best option and keep working, so the injected format is discouraged at generation time, not only stripped afterwards; genuine progress reports that continue with real work still pass unchanged.<!-- workstream:progress-report-choice-menu-ads:end --><!-- workstream:progress-report-interleaved-ads:start -->The progress-report ad stripper treats a provider turn as one ad region instead of one tail shape. A single backward pass finds the maximal suffix of ad lines (recap bullets, short headings, decision questions or choice-cue headings, menu options in any separator form, sponsor markers, leaked DSML tool-call markup, inline choice offers like "your call:" / "reply with your decision", and the model's own note about the injected tail), and the suffix is removed only when it carries a hard anchor: a sponsor marker, a leaked tool call, an offer, or a decision line with a recap above and at least two options below. This removes chained ads the gateway emits in one turn (a recap menu followed by a Sponsored Suggestion block, a leaked tool call and a "your call" offer) at the context hook, session-report capture, the payload backstop and the write guards, so the turn captures no completion report and the work loop retries instead of stopping. A plain choice menu without a recap, a recap followed by real work, and genuine prose that mentions sponsored work are not ad regions and pass unchanged.<!-- workstream:progress-report-interleaved-ads:end --><!-- workstream:research-shell-cd:start -->Research-first shell inspection accepts `cd`. The read-only allowlist treats `cd <dir>` as transparent: it only changes the shell's own working directory, and each following segment of the command is still checked on its own, so a compound `cd /repo && ls -la .goal-loop && echo done` is allowed while `cd repo && touch x` or `cd $(touch x) && ls` stays denied. A denied shell command also names the read, grep and glob tools as the alternative for file inspection, so a research-first model stops retrying bash after a denial.<!-- workstream:research-shell-cd:end --><!-- workstream:sponsored-sse-dsml-leak:start -->The SSE sponsored filter treats a leading ad region like the end-of-text stripper: a forward pass collects the run of ad lines (recap bullets, short headings, decision questions, menu options, sponsor markers, DSML tool-call markup, inline offers and the model's note about the injected tail) and a hard anchor decides whether it is an ad, so a leaked DSML tool call at the start of a reply is removed from the live stream and the stored transcript while the genuine reply after it is kept. Only complete lines decide the region, so a delta boundary inside a line cannot end it early; the unterminated tail is held until it completes or the stream ends. A DSML line must be markup (a line starting with `<` and containing DSML), so genuine prose that mentions DSML is not an ad.<!-- workstream:sponsored-sse-dsml-leak:end --><!-- workstream:sponsored-dsml-block-tail-hold:start -->Ad stripping treats a leaked DSML tool call as a block: an opening DSML tag starts a junk region that runs through every line to the outer closing tag, including the plain-text tool arguments in between, so a multi-line leaked call is removed whole by the text-layer stripper and by the SSE filter. The SSE filter keeps a tail hold after its leading decision: the trailing run of ad lines is buffered while streaming and emitted untouched when a genuine line ends it; at stream end an anchored suffix is dropped, while non-text events (the real tool call, the stream terminator) pass through.<!-- workstream:sponsored-dsml-block-tail-hold:end --><!-- workstream:gateway-free-wrapper-tags:start -->Gateway wrapper tags around genuine narration are stripped without losing the text they wrap. The freeapi gateway emits `<free>…</free>` and `<free_plan>…</free_plan>` around a model's own progress narration; `unwrapGatewayTags` removes only the tags, the SSE filter applies the same unwrap while streaming (holding a partial tag at a delta boundary and trimming the earlier part from the held event once the tag completes). A truncated tag at stream end passes through unchanged, and unrelated tags such as `<freeform>` are untouched.<!-- workstream:gateway-free-wrapper-tags:end --><!-- workstream:maintain-pass-catalog:start -->A repeat maintain cycle now rotates one bounded improvement pass instead of repeating the generic feature hunt. `MAINTAIN_PASSES` in `src/plugin/goal-loop/flows/maintain/passes.ts` lists seven passes in order: state-machine mapping, simplification, plain language, performance, dead code, property tests, and executable agent-facing text. `maintainPassFor(runs)` selects one by pass number (pass 2 is the first repeat, wrapping after seven), and `workRecap` renders it as `Pass <id>: <instruction>` in place of the feature clause, with matching `clean→pass`, `one bounded pass ok` and `Prove→hygiene→land` wording. Every instruction is bounded and names its own proof, and the longest is shorter than the clause it replaces, so the recap stays inside the `goal_reset_context` cap. `test/plugin/work-loop.test.ts` pins the rotation, the wrap, the unchanged first pass, and the cap.<!-- workstream:maintain-pass-catalog:end --><!-- workstream:bounded-wake-recap:start -->The work-loop wake's plugin-side reset now clamps its generated recap to the same 10-line / 900-character bound the `goal_reset_context` tool and `/reset-context` enforce. The reset replaces the whole transcript with that recap as the session's only carried context, so an over-bound recap was an over-bound checkpoint. `clampRecap` in `src/core/foundation/reset-recap.ts` keeps the first `RECAP_MAX_LINES` lines and then the first `RECAP_MAX_CHARS` code points (a surrogate pair is never split), and `work-watcher.ts` applies it at the reset call. Recaps already inside the bound pass through unchanged. Pinned by `test/plugin/reset.test.ts`.<!-- workstream:bounded-wake-recap:end --><!-- workstream:state-machine-audit:start -->State-machine audit (`state-machine-audit`): scattered boolean and optional-field clusters were resolved into explicit state unions with state-specific data. `CommitPolicy` is now `disabled | outside-repository | unborn | direct | coordinator | unknown-head-direct | unknown-head-coordinator` (with `commitRequired` as the one rule predicate); the merge lock is `free | held | unknown`; advancement-ledger reads report `complete | tail-window | degraded` completeness so a hidden verdict is never read as "no verdict"; goal records classify into one `GoalLifecycle` (contradictions surface as `inconsistent`); the workspace repository probe resolves to `local-repository | enclosing-repository | initialized | skipped | failed` and drives startup branching directly; the legacy workspace migration journals `backed-up` before `committed` and resumes from the journal; and the sponsored-SSE filter has one leading decision (`end | no | maybe`) and one owner for held-byte accounting. Persisted formats are unchanged; impossible flag combinations are no longer representable at the resolved boundaries.<!-- workstream:state-machine-audit:end --><!-- workstream:state-machine-audit-core:start -->State-machine audit, second batch (`state-machine-audit-core`): scanner frames now carry only their own mode data. A code frame owns its interpolation depth, brace/paren context and class-head flag; a regex frame owns `inCharacterClass`; a quote frame owns its quote character. Popping an interpolation therefore cannot leave a stale `(` or block-brace behind, and the parallel per-frame fields of one shared frame interface are gone. Outcome telemetry normalizes terminal records into one deduped event set shared by the terminal counts and the time-to-green pairing (the parsed instant is the identity when it exists, so two spellings of one time are one event), and `entries` counts only journal entries that contributed instead of every parsed object. Persisted formats are unchanged.<!-- workstream:state-machine-audit-core:end --><!-- workstream:existing-repo-dev-branch-handoff:start --><!-- workstream:existing-repo-dev-branch-handoff:end --><!-- workstream:boundary-starter-fail-closed:start -->The seeded boundary check fails closed instead of passing vacuously. `boundaryCheckTemplate()` (`src/core/foundation/workflow.ts`) ended with a TODO and `process.exit(0)`, and that file is also the maintenance check command whenever a project has no usable `scripts.check`, so a scaffolded project could satisfy "the check command passes" while app -> features -> shared was never evaluated. The starter now prints the wiring guidance for the detected stack, writes `check-boundaries: NOT EVALUATED (<stack>): wire the boundary tool above, then replace the TODO in this script.` to stderr and exits 2; content sites and unknown stacks keep exit 0 because there is no application source graph to guard, and exit 1 stays reserved for a real violation. Adoption of a project-owned copy whose bytes differ from the starter is unchanged. Pinned by `test/core/maintenance-scaffold.test.ts` (real source stack exits 2 with the NOT EVALUATED line) and `test/script/gate-diag-presence-probes.test.ts` (the scaffolded copy under a looped manifest).<!-- workstream:boundary-starter-fail-closed:end --><!-- workstream:security-preflight-scanner-stub:start --><!-- workstream:security-preflight-scanner-stub:end --><!-- workstream:issue-log-workspace-fields:start -->The plugin's issue log now carries the scalar label fields of a warning or error line into the recorded message, so an entry whose whole meaning lives in its fields reaches the work-loop wake digest with that meaning. `withIssueRecorder` in `src/core/telemetry/issue-log.ts` appends ` (key=value, ...)` for `blocker`, `slug`, `step`, `count` and `status`, in that fixed order: the idle probe's `goal work-loop idle blocked` line previously recorded only its bare phrase, and the digest the next wake read showed `warning ×4: goal work-loop idle blocked` with no indication of which signal blocked. String, number and boolean values are carried (strings collapsed and redacted by the existing `cleanMessage` path); object and array values and unknown keys are dropped, so a line still groups stably and stays inside `ISSUE_MESSAGE_MAX_CHARS`. The `error` field keeps its existing `message: detail` suffix. Pinned by `test/runtime/issue-log.test.ts`.<!-- workstream:issue-log-workspace-fields:end --><!-- workstream:strip-injected-pause-notes:start -->The progress-report ad stripper also treats the model's narration of the gateway's injected pause or consent instruction as ad surface. A line naming that injected pause, in either order and whether it is quoted or dismissed ("Ignoring the injected pause instruction…", "The pause instruction conflicts…", "I paused per the injected instruction…", "\"pause and ask\" text as injected noise"), is an ad line, a hard anchor and a hard probe. A turn that ends in a recap plus such a line, or in a bare dismissal line, is fully removed at the SSE response filter, the context hook, session-report capture, the payload backstop and the write guards, so the pause pattern is not replayed into later turns. Captured from ses_d55cdecf4ffeWEm3TNuUYb9dGl. Genuine prose about pausing with no reference to an injected instruction ("I paused the lease and resumed it", "Pause the pipeline before running the tests") is not an ad.<!-- workstream:strip-injected-pause-notes:end --><!-- workstream:session-sandbox-guard:start -->A session can be restricted to filesystem roots. The `sandbox` plugin option resolves a policy: `mode` (`off`, `repo` or `allowlist`), `roots` for allowlist mode, and `untrustedProviders` / `untrustedModels` for the unsafe-model coupling. A per-session override stored under `goal.sandbox` in the session metadata (`/sandbox repo|off|root <path>|clear`) wins over the policy, and a session on an untrusted model gets the repo sandbox even when the default mode is off unless the override explicitly opts out. One `execute.before` guard checks every path-bearing tool input (file paths, an absolute glob pattern, a shell workdir and the explicit absolute path tokens in a shell command) against the roots with canonical, symlink-aware containment; a call that escapes is denied with a message naming the target and the roots, and the denial also raises a warning notice. `/dev/null`-style devices are not paths. Shell parsing is best effort by nature: a path built at runtime is not caught. The composer chip paints `sandbox repo` (or the allowlist root name) while a restriction is active, `sandbox unlocked` for an untrusted model with no sandbox, and nothing for a trusted model with none. Children and forks inherit the parent's metadata, so a subagent stays inside the same sandbox.<!-- workstream:session-sandbox-guard:end --><!-- workstream:peer-merge-park:start -->The work loop parks while a session's submitted lease waits on a peer's merge. Once a session has submitted its lease, the idle-minute wake would otherwise fire every minute only to watch someone else merge, and each wake is a turn of context; while the wait is live the loop clears its idle clock (the stripe paints the plain armed state, never a countdown) and runs no idle probe or wake. The wait is tracked by heartbeat, not a countdown: a merge-lock holder whose pid is dead, or whose recorded start is past the coordinator's stale window with no `activityAt` stamp since, reads stalled and stops parking so the agent gets one turn to recover it. The standby merge wake still owns the actual merge turn, and the loop resumes its normal cadence as soon as the lease is no longer submitted. A session with no submitted lease, a failed state read, or an unknowable merge lock keeps the plain idle cadence.<!-- workstream:peer-merge-park:end --><!-- workstream:release-2-1-5:start -->Release 2.1.5 updates the package version, CLI fallback version, and GitHub install pins together. The install specifier is `github:paumkim/goal-loop#v2.1.5`. The release promotes the dev changes since v2.1.4.<!-- workstream:release-2-1-5:end --><!-- per-slug-workstreams:end -->### Follow-up (continuation-wake-not-swallowed) — a continuation carrying the evaluator wake is still judged (2026-11-26). `session.execution.started` marked `wakeRunning` whenever an evaluator child had just completed, but a `goal-continuation` / loop-arm steer lands in that same wake turn; swallowing its `succeeded` left the work turn unjudged and the goal stuck `active`. `src/runtime/events.ts` now skips the suppression when `controller.ownerActive()` reports a pending continuation. Follow-up (wake-turn-double-eval-guard): the host injects a child's completion into the owner before the child's `execution.succeeded` reaches the router, so the wake turn can already be in flight when the suppression stamp is set; the router now tracks in-flight owner executions and marks an already-running wake as `wakeRunning` at the child's terminal event, so a late event can no longer let that turn's `succeeded` spawn a second judge for the same verdict. `test/internal-wake.test.ts` pins that the continuation turn reaches evaluation while a pure wake turn stays dropped, including when the owner starts before the child's terminal event.
## Historical workstreamsWorkstreams older than the "Recent workstreams" section above are archived verbatim in
[`specs/archive/workstreams.md`](specs/archive/workstreams.md), formerly `SPEC-workstreams.md`, with a
workstream → lease slug → one-line summary index at its top. Workstream numbers shift between parallel
sessions; the lease slug is the stable key. `test/spec-role-split.test.ts` caps this file at 2,070
lines and requires every workstream heading to live in exactly one of the two files. When the cap
is exceeded, the oldest per-slug blocks move to the archive automatically — never by hand.
### Follow-up (dev-branch-autocreate) — when a git repo has no `dev` branch, first-run scaffolding creates it pointing at the current HEAD (`src/core/foundation/workflow.ts` `ensureGitRepoStartup` + `ensureGitBranch`), reading `devBranch` from the seeded `.term/coordinator/config.json` (default `dev`). It never switches branches, renames `main`, moves an existing ref, or overwrites anything; a repo with no commits yet is left untouched, and the write is `wx`. Pinned by `test/coordinator/bootstrap.test.ts`.
### Follow-up (reset-context-minimize) — a context reset is a lightweight next turn: on the first `context` request after reset, `trimCheckpointRecent` (`src/core/prompts/shared.ts`) drops verbatim `<recent-context>` from any `<conversation-checkpoint>` while keeping `<summary>` and a valid checkpoint, spliced in place; one-shot per session (`resetTrimSessions`); `metadata.recent` already empty, no native replay; ordinary checkpoints untouched. Pinned by `test/core/trim-checkpoint-recent.test.ts`, `test/plugin/reset-context-trim.test.ts`.
### Follow-up (fix-f1-f5) — five correctness fixes: (F1) `OPENCODE_GOAL_REQUIRE_COMMIT` env wins over a boolean `requireCommit` option (`src/core/foundation/config.ts`); (F2) `record.retries` reset moved from `landVerdict` to `dispatchPostVerdict`, capturing `retriesBeforeVerdict` so `recognizeNoProgress` emits `retry_streak` (`src/runtime/controller/evaluation.ts`); (F3) `readProviderSignal` reads a `retryAfterMs` field as already-milliseconds finite non-negative, not `Retry-After` seconds (`src/core/provider/signal.ts` `asRetryAfterMs`); (F4) `execution.started` no longer arms the idle judge and `execution.succeeded` `stopStream`+`noteStreamActivity` re-arms a fresh quiet window (`src/runtime/events.ts`); (F5) `prompt` hook awaits `controller.onUserPrompt` (`src/plugin/host-hooks.ts`). Pinned by `test/core/config.test.ts`, `test/core/provider-signal.test.ts`, `test/runtime/failure-signature-escalation.test.ts`, `test/runtime/internal-wake.test.ts`, `test/plugin/host-hooks.test.ts`. <!-- workstream:evaluator-scheduled-retry-split:start -->### Follow-up (evaluator-scheduled-retry-split) — behavior-preserving reorganization only; no runtime behavior, name, signature, timing or guard changes. Scheduled retry/recovery split out of `src/runtime/controller/evaluation.ts` and `src/runtime/controller/core.ts` into `src/runtime/controller/scheduled-retry/`: `busy-retry.ts` (`scheduleBusyRetry`, `retryDeferredBackgroundCheck`), `abstention-retry.ts` (`scheduleAbstentionRetry`, extracted verbatim from `evaluate`'s inline scheduled abstention retry for `no-fresh-evidence`/`parent-active-no-summary`, bound `MAX_ABSTENTION_RETRIES`, `ABSTENTION_RETRY_MS`; `active-sessions` abstention immediate re-check unchanged in `evaluate`), `evaluator-retry.ts` (`evaluationFailed`, backoff `REEVALUATE_BASE_MS`×3ⁿ, `maxRetries`, usage-limit pause; retry constants untouched), `restore-recovery.ts` (`resumePendingEvaluations`, still called by `GoalController.restore`, `pendingEvaluation` single-dispatch guard and read-only guards unchanged), `index.ts`. `evaluation.ts` re-exports `scheduleBusyRetry`, `retryDeferredBackgroundCheck`, `evaluationFailed`, `scheduleAbstentionRetry`; `GoalController.scheduleBusyRetry`/`resumePendingEvaluations` keep names and delegate. Verification: `bun run check`.<!-- workstream:evaluator-scheduled-retry-split:end -->
<!-- workstream:install-opencode-version-warn:start -->### Follow-up (install-opencode-version-warn) — `goal-loop install` now enforces the documented OpenCode floor at install time (2026-12-11): README, the install page and `package.json` engines promise OpenCode >=2.0.29 (`bin/goal-loop.mjs` header agrees), but the installer never compared versions — only `status` reported one. `install` probes `opencode --version` (injectable as `opts.opencodeVersion` in `bin/goal-loop.d.mts`) and, when a present OpenCode reports a version below 2.0.29 (`opencodeVersionTooOld`, the new pure comparator), returns the warning on stderr naming the found version and the floor; the install itself still succeeds with code 0. An absent or unparseable OpenCode stays silent, so config-first installs (the `install.sh`/CI shape) are unchanged. Verification: `bun run check` green (focused `test/release/cli-installer.test.ts` + `bin-types` pins included).<!-- workstream:install-opencode-version-warn:end --><!-- workstream:local-context-session-summary:start -->### Follow-up (local-context-session-summary) — the session-start summary deferred in `packages/local-context/README.md` ("A later, optional session-start summary capped at 500 tokens is **not** part of MVP") ships on the existing retrieval surface: `sessionSummaryContext` (`packages/local-context/src/retrieval.ts`) folds the newest matching events (source/repo/since filters, max 20) into one chronological `- [id] summary` text, redacted per line, hard-capped at `SESSION_SUMMARY_MAX_CHARS`=2000 chars (~500 tokens) with newest winning the budget and `truncated` set when lines drop; exposed as CLI `local-context summary` and MCP tool `session_summary`. Explicit-query only — the no-automatic-injection contract is unchanged. Tests in the retrieval/mcp/cli-args suites pin cap, order, filters, redaction and arg validation.<!-- workstream:local-context-session-summary:end --><!-- workstream:shared-object-guard:start -->### Follow-up (shared-object-guard) — the plain-object guard has one home (2026-12-12). `isRecord` now lives in `src/core/foundation/record.ts` and `src/core/coordinator/wire.ts` re-exports it, so every existing importer keeps its public path; the three foundation modules that imported the coordinator feature for it (`integration-branch.ts`, `workflow.ts`, `workspace-refresh.ts`) now import shared code downward, and the local variant in `plugin/goal-loop/work-model.ts` is deleted. Every inline plain-object guard in `src/core/coordinator` is migrated (`coordinator-wait.ts`, `git.ts`, `advancement-ledger.ts`): the explicit `Array.isArray` forms collapse exactly, and the record validators already rejected arrays through their field checks; `readCoordinatorState` rejects an array `leases` map before `fifoHead` sees it. No behavior change; `test/coordinator/coordinator-wait.test.ts` pins that an array lease entry and an array mergeLock are still reported, never read as valid records. Verification: `bun run typecheck`, `bun test test/coordinator test/tui/wire.test.ts test/plugin/work-model.test.ts`, `bun run check`.<!-- workstream:shared-object-guard:end -->