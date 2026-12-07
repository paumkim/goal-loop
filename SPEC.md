# SPEC — current behavior of goal-loop
<!-- naming:start -->
**Canonical names.** The product, the package, the plugin and the CLI are `goal-loop`: `package.json` `name`
`goal-loop`, CLI `bin/goal-loop.mjs`, server plugin id `goal-loop`, TUI plugin id `goal-loop.tui`, mirror
`<tmpdir>/goal-loop-mirror`. The host is OpenCode, and the GitHub repository is `paumkim/goal-loop`, so the
install specifier is `github:paumkim/goal-loop#v<version>`.

**Pre-rename names are historical.** Every workstream before LXXVIII names the identity as it then was; that
text is kept verbatim and read through this map: `bin/opencode-goal.mjs` → `bin/goal-loop.mjs`; server plugin id
`opencode-goal` → `goal-loop`; TUI plugin id `opencode-goal.tui` → `goal-loop.tui`; mirror directory
`opencode-goal-mirror` → `goal-loop-mirror`; package `opencode-goalv2` → `goal-loop`; repository slug
`github:paumkim/opencode-goalv2` → `github:paumkim/goal-loop`.

**Legacy names that are still current by design:** the `opencode-goal` bin alias (same executable),
`PLUGIN_PACKAGE = "opencode-goalv2"` (older installers wrote it), configs carrying the pre-rename
`github:paumkim/opencode-goalv2#v…` specifier (`install` migrates the entry, `uninstall` removes it, `status`
reports it), and the `OPENCODE_GOAL_*` environment prefix (the documented configuration surface).
`test/name-fields.test.ts` pins this declaration, the fields, and the code that carries them.
**Evaluator vocabulary (internal names).** The agent and the per-turn scorer are the `evaluator` (agent id
`evaluator`, display name `Evaluator`, class `Evaluator`). `judge` appears only as a prose verb — never as a noun
or identifier. `checking` is the literal TUI label only; the state flag is `evaluating` and the process is
`evaluation`, whose result is a `verdict` (`met` / `not_met` / `impossible`). Internal identifiers follow the
agent: `evaluatorChildren`, `pluginEvaluatorIDs`, `spawnEvaluator`, `evaluatorGenerate`, `asEvaluatorError`; the
arm-time planner's replayed scope field is `armPlanScope`; the arm-time plan is a generation kind tagged `PLAN_COMPLETION_KIND`, not a second agent, and only `evaluator` is registered. A worker-delegated report is a "native evaluator
report" and a plugin-spawned child is an "evaluator child"; the opt-in `consensus: 2` second vote is the
"second evaluator child". `subagent` is the delegation mechanism, `delegate` the verb, `task` only the host
tool name. `turn` is one worker attempt; `resume` is post-restart recovery only. `checkin*` (code) / "check-in" (prose) is the idle nudge, unrelated to evaluation.
<!-- naming:end -->

Status: current as of v1.2.0. The goal TUI renders natively in three zoom levels. (a) An ambient pill:
a compact segment painted on the empty left side of the host's jump-to-latest row (the 1-row strip directly
above the input prompt, claimed through the host's `session.composer.top` slot with a zero-flow absolute box;
its leading icon begins the line at cell 0 — one left rail with the card's hanging bar and the composer's own
left bar);
left click toggles the card, right click opens the detail view; when the condition is pinned (card `pin` button
or `p` in the dialog) the pill appends the condition truncated to the remaining width so it stays visible while
the conversation scrolls; a slow breathing dot marks a live, working goal — it swells through `◦ ○ ◎ ○` on a
2.4s cycle while the goal is alive, rests hollow (`◯`) when waiting, bars-static (`‖`) when paused and solid
(`●`) when a stuck-retrying goal executes nothing, and never runs when reduced motion is requested
(NO_COLOR, TERM=dumb), where the resting face and weight carry the state (see Workstream XII); (b) A compact HUD card: a composer-grammar card painted above the jump row (absolute box, 1-cell left accent border, theme tokens only) with the condition (click
to copy), the state row (live or terminal), the spend row when the server can estimate it (same
`formatSpend` grammar and the same omit-when-unknown contract as the detail view's spend row — tokens in
flow plus outflow plus cost), the last verdict, failure-first-class remediation when the goal is stuck, failed or paused,
and — for a freshly armed goal, before the first turn lands — one teaching line (`hint  the evaluator reads
only the transcript`): the evaluator never runs commands or reads files, so the condition must be provable from
the conversation; the row disappears forever after turn 1. The card also answers right-click: anywhere on it
toggles an in-card context menu (five fixed rows, appended below the permanent actions row so the absolute-mount
anchor grows with it — `hudCardRows(goal, contextOpen)`): `copy condition`, `copy evaluator reason` (inert and
faint when the snapshot carries no `reason`), `copy dossier` and `save dossier file` (both inert until the record
carries a dossier), and `clear goal` (warning tone). Menu rows share the button hover grammar (raised background, weight under
mono); inert rows never light up and swallow the click; any action collapses the menu; Esc or another
right-click toggles it shut. (c) The `/goal` detail view: a

host dialog (`ui.dialog.show` chrome: backdrop, Esc dismissal, xlarge centered sizing) with wrapped fields, a
clickable condition row, the same remediation block, the same teaching line (`hint  the evaluator reads only the
transcript — it cannot run commands; prove the condition with visible output`) while the goal is fresh, one more
one-click copy affordance (each carries an always-mounted faint `copy` cell that brightens on hover, like the condition row — the text itself never changes on hover): the `evaluator`/`reason` row
copies the raw evaluator text — the text a user most wants verbatim when pasting into a follow-up prompt; it is
omitted (rendered plain) when the caller does not wire the callback. Copying from inside the dialog acknowledges in place — host toasts do not render above
the modal, so each row (condition, evaluator/reason) flips its always-mounted affordance cell to `✓ copied` for ~1.6s and nothing else on the row changes — the same grammar as the footer's copy button (the host clipboard/OSC52 call still fires; the
host toast, where visible, still fires). Clickable `copy condition` / `pin condition` / `clear
goal` footer buttons (`p` toggles the pin, `c` copies the condition — host toasts do not render above the
modal, so the copy button acknowledges with a transient `✓ copied` label instead). The pin button keeps its
object noun across states at the roomy tier — `pin condition` ↔ `unpin condition` (`footerPinLabel`) — so the
mouse target does not shrink mid-toggle; compact tiers render bare `pin` ↔ `unpin`. The footer degrades in two
steps so it never clips mid-word: above
140 columns the full key hint (`up/down scroll · pgup/pgdn · home/end · p pin · c copy · x older`, sized to the host dialog's real inner width — the centered dialog leaves the hint ~59 cells at a 160-cell terminal (the hint itself is 64 cells, measured), so a longer hint clips mid-word) plus full button labels; above 96 the short hint (`up/down scroll · p pin · c copy · x older`, Esc stays visible in the host dialog chrome) with full labels; below that, compact button labels
(`copy` / `pin` / `clear`) — the 80-column
floor always fits. No tier repeats the Esc chord: it stays in the host dialog chrome, and the full hint documents
the plugin chords (`p pin · c copy · x older`) the short hint does, plus paging. The same env guard governs color as motion: under `NO_COLOR` (or `TERM=dumb`) every
chromatic accent is dropped from the plugin's own surfaces — the pill, card, dialog and history render with
neutral tokens only, hover becomes weight instead of a background fill, and status words, verdict
glyphs (✓ / ⊘ / ○) and weight (bold) carry all meaning; meaning never depended on color alone. The host's
own chrome is out of scope (opencode renders full color regardless of `NO_COLOR`). The dialog's state word carries the same accents as the HUD card in terminal states so the
header never reads muted-gray on an outcome: `achieved` in feedback.info, `impossible` / `paused` in
feedback.warning, `failed` in feedback.error (falling back to warning where the theme has no error token). The dialog renders a `context` row when the server can estimate the
prompt size: a 16-cell bar against the selected model's usable window (`contextLimit`, OpenCode v2's
`inputWindow(model.limit)`; the row shows only the bare `~N tokens` estimate when the window is unknown),
`~N of M · P%` where P is unclamped — the warning tone at ≥80% of the window, so the dial is visible before the
goal runs hot. The estimate rides only the `get` RPC (like `spend`); `changed` event snapshots carry the last
known value forward (`preserveCarriedFields` in `src/core/telemetry/entries.ts`) instead of flickering the row to unknown — the same carry-forward covers `spend`, so the card's spend row and the dialog's `spend` row no longer vanish on every background `changed` event; spend is cumulative-since-baseline and monotone within a goal run, so the carried figure is a lower bound, never a lie, The final-spend re-save at `finish` (`src/runtime/controller.ts`) emits one extra `changed` snapshot carrying the settled spend vs baseline: terminal goals are never re-pulled by the TUI's stale-chrome guard, so that event is the only push an open card/dialog gets with the settled figure. Under reduced motion the pill paints its static resting face and weight carries state; no phase advances. Every hard cap on rendered text (the pill's appended condition, the card's 42-cell condition, rail summaries, history lines) truncates by terminal cells between graphemes — CJK costs 2 cells, an emoji 2, a combining mark 0 — never by code unit, so a boundary never leaks half an emoji or splits a flag; the ellipsis always fits the budget and never leaves a dangling space. The same first-class
treatment covers a goal whose turns all keep failing: `retries` (automatic turns retried since the last success)
reaching 3 swaps the ambient pill's state word `active` → `stuck` and appends `· retry N` in the same amber
warning family; the HUD card mirrors it (the `now` row reads `stuck` in amber and the card border joins the
amber family), and the `fix` row names
the exact exits (`check provider quota or settings · else /goal clear`) on the card and in the dialog — a
stuck-retrying goal is first in the remediation order, because nothing executes at all.
A paused goal is the same class of screen: the record carries a machine-readable `pauseCause` (`cap` /
`stall` / `user`, set at the pause site, cleared on resume and on finish; records persisted before the
field existed restore without it), and the `fix` row names the exact exit — `turn cap reached · /goal
clear or set a new goal — a message will not extend it` at the turn cap, `no tool use for N turns · send
a message to resume, or /goal clear` for the stall guard, `interrupted · send a message to resume` for a
user abort; legacy paused records without a cause fall back to `paused · send a message to resume, or
/goal clear`. A failed goal gets the same treatment: the record carries the classifier's short `failureLabel` (set only at the fatal-failure site, additive and absent on legacy records), and the `fix` row names the cause — `authentication failure — /goal clear to reset` — instead of a bare state word; legacy failed records fall back to `goal failed — /goal clear to reset`. A paused goal outranks a stuck retry loop in the remediation order. Only a real user prompt resumes it: the prompt hook filters harness-owned child prompts and injected wakes (`isInjectedPrompt` in `src/index.ts`), so a child completion report or synthetic steer arriving while the parent session is moving cannot silently resume a paused goal or reset its stall/retry counters. When a goal goes live→terminal (achieved / impossible / failed, never
`cleared`) the pill would otherwise blink out; instead it acknowledges the outcome for 45s
(`● goal achieved · 12m · 4 turns`), holding the same click
wiring (left click card, right click dialog) and the card renders the terminal state truthfully (state word,
title row and remediation row all reflect the outcome). `cleared` stays silent — a deliberate reset is not
an announcement. State transitions also surface as host toasts; outcome toasts
(`achieved` / `impossible` / `failed`) open with the story — turns, wall time and the reason
(`34 turns · 12m 05s · <reason>`). The
exceptions to "host-owned layout" are the two absolute boxes (pill, card) of the slot claim; toasts, dialog
chrome and sizing stay the host's.
Hovered chrome never changes. Every click-to-copy/clickable row the plugin paints — the HUD card's
condition and why rows, the dialog's condition/evaluator/verify/dossier/save/sweep rows, the dossier's
elsewhere and fold rows, and the history rail's verdict rows — carries an always-mounted
affordance cell (idle faint, fixed width; brightens on hover, weight under mono). Hovering never mounts,
unmounts or resizes anything, and no text on a hovered row changes attributes, so nothing rewraps, nothing
reflows and rows never flicker under the mouse; a click flips the cell to `✓ copied` for ~1.6s and nothing
else changes. Buttons and context-menu rows keep the composer's raised-background hover grammar (weight
under mono) — they are controls, not text rows.

The project `opencode.json` points at the local checkout.

This file is the acceptance spec for the plugin as it ships today. The how and why live in README.md and
`docs/`; this file only states what must hold, so regressions are visible.

## Acceptance criteria

1. `/goal <condition>` sets the goal and starts work immediately; `/goal` with no arguments shows status;
   `/goal clear` (aliases `stop`, `off`, `reset`, `none`, `cancel`) ends it. Any other text is the condition
   (`src/core/parse.ts`, `src/core/foundation/types.ts` `CLEAR_ALIASES`).
2. After every turn an evaluator answers `met` / `not_met` / `impossible`. `not_met` starts the next turn
   with a synthetic steer prompt; `met` / `impossible` end the goal. The turn cap (default 0 = off) and the
   stall guard (default 0 = off; turns without tool use) are opt-in plain-goal stops; the live queue loop owns its own `maxLoops` cap. Fatal errors can also end the goal
   (`src/runtime/controller.ts`).
3. Finished work must be committed before the goal counts as met, inside a git repository, on branch `dev`
   by default; coordinator repositories use the `wt/<slug>` + submit flow. Outside a git repository the rule
   is off; `requireCommit: false` turns it off everywhere (`src/core/coordinator/git.ts`, `src/core/prompts.ts`).
4. The plugin never runs git itself. It reads `.git`, `HEAD`, `refs/heads/*` and `packed-refs`, and directs
   the agent; the evaluator judges only what is visible in the conversation.
5. Live goals survive a restart: on setup the plugin restores `active`/`paused` records for its directory
   and resets turn count, stall, retries and the spend baseline (`src/runtime/controller.ts` `restore`).
6. Docs in `README.md`, `docs/*.html`, `AGENTS.md` and this file match the code. Every option, default, env
   var, NoticeKind and status value named there exists in `src/core/foundation/config.ts`, `src/core/foundation/types.ts` or
   `src/core/parse.ts`. `bun run check` passes.
7. The TUI renders through host chrome: the active/paused indicator claims the host's
   `session.composer.top` slot (append) and paints one zero-flow absolute 1-row box on the empty left side
   of the host's jump-to-latest row (the full-width strip above the input prompt, which the host renders with
   the pill flush right); the detail view renders through `ui.dialog.show` host chrome (Esc and
   ctrl+c dismiss it, backdrop and focus owned by the host), transitions use `ui.toast.show` with the host's
   variants, and every color/border/font comes from `context.theme` tokens (no hardcoded RGBA, no custom
   borders). Layout of the strip itself stays with the host; the indicator never adds a row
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
> `startQueueLoop` (`src/plugin/goal-loop/queue-adapter.ts`), which resets `.term/loop/queue.jsonl`,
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
- Manual: `opencode plugin add github:paumkim/goal-loop#v1.2.0` (specifier updated at the BA rename; the `@el4cteo/opencode-goal` form predates it), then `/goal bun test passes` in a scratch repo and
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
    size; no build debris (e.g. logs, caches, .term/) leaks in.
18. The coordinator lease bookkeeping (`.term/coordinator/state.json`) carries the merge-next entry for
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
    i.e. including `src/runtime/rpc-handlers.ts`) with no `.github/`, `worktree/`, `.term/` or log debris in the tarball.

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
    trim/cap) and `test/store.test.ts` (`sameDirectory` normalization, `loadLive` directory
    filtering, malformed records skipped, empty restore). 200 tests total, all green.
28. Docs line references point at the real definitions at the time of writing (`docs/config.html`: `prompts.ts`
    `coordinatorFlow` `:65`, `commitStatusSuffix` `:83`, `rubric` `:312`, `facts` `:337`,
    `git.ts:146`; `docs/index.html`: steer refs `src/runtime/controller/evaluation.ts:244`, `src/core/prompts/planner.ts:219`). References were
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
    `dev` on a throwaway `merge-check-<slug>-<pid>` branch (created from `dev` and checked out), runs
    `bun run check` on that merged result, and only then moves `dev` onto it via `merge --ff-only`.
    A failing merged result aborts with `dev` untouched (no merge commit, no lease marked done).
    Scratch branches from interrupted runs are pruned best-effort on every run.
35. The main checkout must be clean for the merge, with the coordinator's own
    `.term/coordinator/state.json` exempt (claim/submit leave it dirty by design).
    A tracked, non-exempt modification aborts the merge before any branch is created. The exempt dirt
    is stashed to `.term/coordinator/.state-stash.*` for the duration of the trial merge and restored
    afterwards (or by the exit trap on failure), so a wt branch that records only `.term/coordinator/state.json`
    lease bookkeeping merges cleanly through the gate, and the submitted lease record survives any
    outcome of the merge (restored before the lease is flipped `done`, or by the trap on failure).
36. `test/coordinator.test.ts` proves the paths in a throwaway git repo: a merge that is the fix
    for the gate succeeds and lands (lease `done`); a merged result that fails the check aborts with
    `dev` and the lease untouched; a normal green merge lands; a dirty (non-exempt) main checkout is
    refused; a branch recording only `.term/coordinator/state.json` bookkeeping merges cleanly and the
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

41. The RPC handlers are built by `createRpcHandlers` (`src/runtime/rpc-handlers.ts`) and are total: every
    handler catches any failure and returns a benign fallback matching the `GoalRpc` contract —
    `get` → `{ goal: null }`, `list` → `{ goals: [] }`, `status` → `{}`, `clear` → `{ cleared: false }`.
    `get` performs the storage peek (`peekSnapshot`) inside its own guarded path, and a failure
    there or inside `peekSnapshot`/`spend` still yields `goal: null`, never an exception.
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
    `.term/coordinator/state.json` with the committed copy (lease keys from both, live bus wins per key,
    `mergeLock` reset to null) and auto-commits the result on `dev` as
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
- An argv-based verifier (skip `bash -c`) for hosts without a shell; quoting bugs in complex verifyCommands.
- spec-check enforcing tarball size bands, and SPEC counts beyond the marker (per-workstream historical claims).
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
- `src/core/evidence/verify-matrix.ts · parseGoalDeclaredChecks` reads `verify:` directives strictly one per line
  (an optional leading backtick is the only inline tolerance); duplicate ids keep the first entry, so
  configured/legacy checks win over goal-declared repeats.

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
hand-resolved conflict. When this file exceeds 2,070 lines, the oldest per-slug blocks archive automatically
to `specs/archive/workstreams.md` (`spec-anchors` locally, merge-next's `docs-auto` on the merged tree) — never
by hand. Counts are not stored here —
`script/gate/spec-check.ts` derives them at gate time.

<!-- per-slug-workstreams:start -->
<!-- workstream:raw-kickoff-waits-for-planner:start -->
The arm-time planner has no countdown: planGoal releases the caller only on the evaluator child's own terminal event (succeeded / failed / interrupted), re-subscribing if the event stream drops; plugin teardown is the only abort. No 30s budget or 5-minute ceiling cancels the child prompt or warns mid-plan, so a slow generation yields its full summary report and the raw /goal kickoff cannot land before it. Stale terminal events from a reused child are ignored until a started/delta event proves this generation is live. A /goal opening mid-check-in re-checks the planning window after the busy check, and no continuation steer is dispatched while planning is active. While `runtime.planning` is true the parent is parked: its own `session.execution.succeeded` does not start a verdict on the shared evaluator child either — `resolveBackgroundAndEvaluate` skips `evaluate`, matching `continueWith`'s second check — so a completion arriving during the planning window (e.g. the evaluator's own summary folded back to the parent, or the `/goal` command turn ending) cannot spawn a sub-evaluator before the kickoff lands. `endPlanning` lifts it and the first real work turn after the kickoff is judged as before. A failed or interrupted generation settles with its partial text plus a failure marker; planGoal treats the marker as failure, emits the warning and leaves the raw goal body as the armed condition — a partial fragment is never armed as a distilled condition. When the host refuses the planner prompt, the observer is aborted as well as failed so its subscription does not outlive the generation.
<!-- workstream:raw-kickoff-waits-for-planner:end -->
<!-- workstream:fix-over-engineering-findings:start -->
### Follow-up (fix-over-engineering-findings) — all audit findings fixed: shared host-child lifecycle, slim server setup, split dossier/controller/TUI hot spots, factored coordinator merge phases. Rendered dossier output is byte-identical; full `bun run check` green.
<!-- workstream:fix-over-engineering-findings:end -->
<!-- workstream:remove-nested-headless-evaluator:start -->
### remove-nested-headless-evaluator — one judge, owned by the live terminal (2026-11-25)

A nested `opencode-headless` child can share its goal owner's working directory and plugin storage. Arming a goal there started a second evaluator on the same work: the judge ran with a different system prefix and a different digest, so the live TUI could rule `met` while the headless child ruled `not_met`, and each harness-child completion report woke the owner into another turn and another verdict. `isNestedHeadless` detects the driver's `OPENCODE_HEADLESS_DEPTH >= 1` marker. Nested workers no longer arm a goal from a `/goal` command or a raw `/loop` directive — the directive becomes plain work text — and `nativeVerdict` abstains for an adopted record so no judge or planner child is spawned there. Top-level headless runs (the driver, e2e) are unchanged; their goals and evaluators still work as before. The `nested-headless` abstention settles no goal state.
<!-- workstream:remove-nested-headless-evaluator:end -->
<!-- workstream:proactive-parent-messaging:start -->
Workers now surface `goal_msg_send` / `goal_msg_read` proactively when another parent session is alive. `BackgroundTracker.otherParentAddresses()` derives distinct peer parent ids from immutable `session.created` links (in-memory, read-only) and the context hook injects one static line — no message bodies, no peer ids, no storage scan. `goal_msg_send` wakes the recipient parent with a one-line `ctx.session.prompt` steer on every real message, including while a turn is executing or background work is active, so the message is delivered immediately instead of waiting for the turn to end; ack-only mail stays inert and a refused wake is retried. Durable per-parent inboxes and probe read-only behavior are unchanged.
<!-- workstream:proactive-parent-messaging:end -->
<!-- workstream:universal-improvement-pass:start -->
### universal-improvement-pass — consistency and a measured hot path (2026-11-25)

Import style is unified across the touched modules: imports sit at the top of `format.ts` and `learning-log.ts`, same-module imports are adjacent in `outcome-telemetry.ts`, and the two semicolon-joined imports in `controller.ts` are separate statements. No behavior changes from the import edits. `stripControls` now short-circuits when the text has none of the bytes its replacements act on (tab and LF are deliberately excluded because the chain preserves them); a clean subprocess tail skips five regex passes and five allocations. A 24 KB clean tail measured 28,119 ns/op before and 11,185 ns/op after (2.5x), with 2,000 fuzz cases byte-identical to the old chain; the new `stripControls` tests lock the clean-text identity and the legacy behavior.
<!-- workstream:universal-improvement-pass:end -->
<!-- workstream:skip-internal-wake-evaluation:start -->
### skip-internal-wake-evaluation — a harness child's completion wake is not a new turn (2026-11-25)

The evaluator and arm-time planner run as parent-linked children of the goal owner. When either finishes, OpenCode injects a `<background-result kind="subagent">` into the owner and wakes its execution unconditionally. That wake turn carries no fresh work, yet its `session.execution.succeeded` ran `onExecutionSucceeded` and spawned a second verdict after the first had already landed, plus a continuation steer. The event router now caches `session.created` parent links synchronously and, when a harness-owned child completes, marks its owner as expecting an internal wake. The owner's next `session.execution.started` consumes that mark inside a five-second window; its succeeded is then dropped (background draining still runs). A failed or interrupted wake clears the mark so the next genuine user turn is judged. Real worker completions are unaffected: their wake turns still reach evaluation.
<!-- workstream:skip-internal-wake-evaluation:end -->
<!-- workstream:subagent-report-idle-delivery:start -->
### subagent-report-idle-delivery — keep children's reports in a plain worker session (2026-11-25)

The `context` hook used to strip every injected `<background-result kind="subagent">` from a session with no *live* goal. That also hit subagents that never armed a goal: their children's completion reports are the evidence they need to assemble a final report for their own parent, so an idle worker woke, saw nothing new, and went quiet. With `subagent-one-trip` enabled the loss was total — its `<subagents>` block still carries the inner tags the filter matched. The hook now admits reports when a goal is live **or the session never had one**, and strips only for a session whose goal ended (`GoalController.hasRecord()` reads memory, then storage). Dedupe keys on every child id in a folded block, so a later block with one more finished child is fresh; an unchanged block stays stale. Harness-child reports remain hidden by the same full id set.

Verification: `test/plugin.test.ts` and `test/notes.test.ts` regressions; full `bun run check` green.
<!-- workstream:subagent-report-idle-delivery:end -->
<!-- workstream:coordinator-wait-wake:start -->
### coordinator-wait-wake — standby after submit, wake on merge turn (2026-11-25)

A submitted agent no longer drains the coordinator queue inside its own turn. The submitting agent runs `submit` and `merge-next --wait` in one uninterrupted flow in its own turn; no `goal_standby` tool parks it. A cheap background tick in the plugin reads the coordinator's state file; when a submitted lease becomes the FIFO head and no merge holds the lock, the watcher sends the agent one message through the existing functional message/session system and steers the session back into its merge turn with the slug and the `merge-next --wait --target` step. The wake is skipped while a turn is executing, and a failed activity/storage probe never produces a wake. `fifoHead` and `isMergeTurn` in `src/core/coordinator/coordinator-wait.ts` mirror the coordinator's own FIFO key (`submittedAt // createdAt`), so the wake happens exactly when `merge-next` would accept the lease. A parked session is not a stale session: `withStandbyActivity` adds one virtual worker to the controller's activity port while the wait is live, so `isActive` stays true and the evaluator abstains until the merge lands. Coordinator agent prompts tell submitting agents to land in that same submit + `merge-next --wait` flow instead of polling `merge-status`; the watcher's recovery sweep and durable merge-obligation re-wake cover a session that goes idle while its lease is still unmerged. Follow-up (merge-turn-wake-main-root): `coordinatorRoot` in `src/core/coordinator/git.ts` resolves a linked worktree to the main checkout that owns `.term/coordinator/state.json`, matching the CLI's `find_main_root`; the plugin now anchors both state reads and the coordinator binary there. Previously a session moved into `wt/<slug>` read the worktree's stale committed state copy, saw its own submitted lease as absent, parked forever, and never received a wake — the agent had to be nudged manually to land its merge. The watcher now steers the parked session and falls back to its parent address when the host refuses to resume it, so the durable merge message still wakes an owner whose worker session ended. `test/git.test.ts` pins worktree-to-main resolution; `test/plugin.test.ts` pins the head-is-ready case, the wake from a worktree session, and the refused-wake fallback.
<!-- workstream:coordinator-wait-wake:end -->
<!-- workstream:coordinator-standby-autopark:start -->
### coordinator-standby-autopark — a successful submit parks the worker without a second tool call (2026-11-25)

Retired by audit-cuts: the explicit `goal_standby` tool and this automatic submit-output parking path (`parkStandby`, `standbySlugFromSubmitOutput`) had no production caller — submitting agents land via `submit` + `merge-next --wait` in one uninterrupted flow, and the watcher's recovery sweep plus durable merge-obligation re-wake cover an idle submitted lease. Legacy standby records already in storage still deliver through the watcher; no new standby record is created on submit.
<!-- workstream:coordinator-standby-autopark:end -->
<!-- workstream:fix-delegating-pill-icon:start -->
### fix-delegating-pill-icon — the pill keeps the delegation badge through a heartbeating wait (2026-11-26)

The parent's `waiting` pill flag follows its heartbeats: any tool call flips it to `active` while delegated workers are still pending. `waitingOnSubagents` gated on that flag, so the pill fell back to the generic active breath mid-wait and a just-returned subagent tool's transient `done` notice supplied the badge — exactly the frame where four workers were outstanding but the pill read `done · active`. The predicate now keys off the persisted `waitingSubagents` count, which `defer()` writes and `clearDeferred()` drops, so it stays true for the whole wait regardless of heartbeats (and yields to a checking, paused or terminal state). The TUI derives one pill intent from it and uses that single value for the glyph, the activity word, the accent and the cell budget, the same path a plain active goal uses for a live tool. The goal's state word stays live `active` while the parent works; shell-only and count-less legacy waits keep the hollow ring. Verdict, check-in and loop advance are unchanged.

Verification: `test/intent-icons.test.ts` pins the count-based predicate, the badge-out-ranks-a-stale-`done` contract, the shared intent derivation and the width-neutral single-cell swap; full `bun run check` green.
<!-- workstream:fix-delegating-pill-icon:end -->
<!-- workstream:skip-merge-wake-when-head:start -->
### skip-merge-wake-when-head — no generic merge-turn wake for a lease that is already next (2026-11-26)

Retired by audit-cuts (see the audit-cuts workstream above): the `goal_standby` creation path and its `needsStandby` head check were removed with no production caller; submitting agents land via `submit` + `merge-next --wait`, and the watcher's recovery sweep plus durable obligation re-wake cover an idle submitted lease. The predicate in `test/coordinator/coordinator-wait.test.ts` remains only as a fixture mirror.
<!-- workstream:skip-merge-wake-when-head:end -->
<!-- workstream:isolate-evaluator-child-context:start -->
### isolate-evaluator-child-context — judging and planning stay inside the evaluator session (2026-11-26)

OpenCode delivers a finished child session's entire final answer into its parent and wakes a turn there. The harness had been prompting the evaluator child directly with the full rubric, so every verdict landed in the working session: the parent spent context and a turn re-reading the judge's clause-by-clause answer. The arm-time planner had the same shape for the raw plan.

The harness now creates one evaluator session parented to the goal owner — it must stay in the Build primary agent's quota identity, because a detached root session burns the free allowance on its own. Its judge and planner children are spawned *inside* that evaluator session (host `experimental.subagent_depth` must be at least 2; `opencode.json.example` sets it). Verdicts, loop summaries and next-condition generations all run on the judge child, and the arm-time planner is a child of the evaluator session, so the complete judging and planning content is delivered only into the evaluator's live TUI. The harness still reads verdict and plan text from each child's event stream, never from a completion report, and the evaluator itself never generates — so no rubric answer is injected into the working session, which receives only the loop-continuation steer with the next concrete step.

Verification: `test/plugin.test.ts` pins the Build-parented evaluator container, the nested judge/planner parent links and the absence of owner-directed completion prompts; full `bun run check` green.
<!-- workstream:isolate-evaluator-child-context:end -->
<!-- workstream:evaluator-backoff-active-parent:start -->

### evaluator-backoff-active-parent — the judge backs off while the owner is mid-turn without a report (2026-11-26)

The verdict gate's active-session signal only counted delegated subagents and shells; it never looked at the goal-owning session itself. A mid-turn evaluation — a busy-check retry fallback, a drain re-check, or a restored pending step landing while the worker was executing again — therefore saw a condition plus tool output and no active workers, spawned the judge, and settled a verdict while the parent was still working through the current goal. In `/loop` this surfaced as an "Evaluator finished" notice while the pill still showed `active` on the current iteration, before the worker had written the turn's report.

`src/core/judging/evaluation-gate.ts` gains one more abstention, `parent-active-no-summary`, with the operator-facing reason "evaluator backoff: parent session is still active and has not reported a summary". The gate now takes `parentActive` and `summaryReported`; after the existing condition/evidence/worker checks it defers only when the owner is still in its window and has not written a report. `GoalController.ownerActive()` exposes the owner's own execution state (`running.has` or a pending continuation steer), and `hasParentReport()` in `core/transcript.ts` distinguishes an assistant text reply from tool output or an injected note. `nativeVerdict` passes both signals at the earliest point, so the judge child is never spawned on an incomplete request; the controller's abstain path settles no goal state and arms no deferral, leaving the real turn end to produce the verdict.

`/goal` and genuine report-bearing turns keep the exact prompt, reason and state transitions. Verification: `test/evaluation-gate.test.ts` pins the new predicate and reason, `test/core.test.ts` pins `hasParentReport`, `test/controller.test.ts` pins `ownerActive` and zero goal-state mutation on the new abstention; full `bun run check` green.

Follow-up (`bug-regression-audit`, 2026-11-26): the abstention above was dead code. `onExecutionSucceeded` clears `running` before evaluation and `awaitingExecution` is only set when dispatching a continuation steer after a verdict, so `ownerActive()` was false at every gate read. The owner-in-flight signal is now an explicit `EvaluationRequest.ownerInFlight`, supplied by `GoalController.evaluate` (false at a genuine turn end; true on busy-check fallback, deferred retry, background drain and restore), forwarded by `Evaluator.evaluate` into `nativeVerdict`, and used as the gate's `parentActive`. The gate no longer re-reads controller state the turn end already cleared. Verification: `test/controller.test.ts` pins the trigger values, `test/evaluator.test.ts` pins the hand-off into `nativeVerdict`; full `bun run check` green.
<!-- workstream:evaluator-backoff-active-parent:end -->
<!-- workstream:goal-loop-flow-fix:start -->
### goal-loop-flow-fix — single-level evaluator and planner children (2026-11-26)

The `isolate-evaluator-child-context` design nested the judge and the arm-time planner inside one evaluator session parented to the worker. That container made the evaluator a wrapper rather than a judge: the planner's distilled condition landed in the evaluator session, the parent received only a synthesized directive in place of the user's own message, and the nesting required `experimental.subagent_depth >= 2`. This workstream supersedes that nesting; the container is gone.

Both harness children are now ordinary subagents of the goal-owning worker. The arm-time planner is spawned with `parentID` = the worker, so the host delivers its completion to the parent as a normal `<background-result kind="subagent">` summary. The evaluator child is likewise a direct child of the worker and **is** the judge — one generation, no second-level judge spawn — so `judgeChildBySession` and the depth-2 host setting are removed (`opencode.json.example` no longer carries `experimental`). The harness still reads verdict and plan text from each child's own event stream; the context hook still excludes those reports from the judge's evidence digest, but keeps them in the worker's model-bound transcript like any other delegated work.

The kickoff preserves the requester's own words: the command path arms the planner's condition while sending the raw body as `kickoffText`, and the prompt-hook path sends the raw objective instead of the synthesized directive. Planner failure falls back to the raw text. The evaluator's identity prompt and per-turn contract now describe one short fill-in-the-blank report (`Condition`, `Verdict`, `Evidence`, `Reason`, `Next`); the harness reads the machine-readable `Verdict:` line, with JSON verdicts still accepted, and the parent sees that report as a normal subagent summary.

Verification: `test/plugin.test.ts` pins the single-level parent links, the raw-body kickoff, the planner report surviving in the parent transcript, and the absence of a depth-2 setting; full `bun run check` green.
<!-- workstream:goal-loop-flow-fix:end -->
<!-- workstream:todo-marker-backlog-feeder:start -->
### todo-marker-backlog-feeder — opt-in marker candidates feed the planner hint (2026-11-26)

The backlog claimed TODO/FIXME feeding but the honest limits recorded it was out of scope. This ships the smallest end-to-end slice: a read-only classifier plus an opt-in planner hint; verification, commit gates and arming are unchanged.

`src/core/telemetry/todo-candidates.ts` splits pure `classifyTodoCandidates` from the only I/O boundary (`collectTrackedTextFiles`, git `ls-files` plus tracked text reads). It reports raw word-boundary marker matches (before) and actionable marker comments (after), rejecting Roman-numeral workstream labels, `mktemp` `.XXXXXX`, base64 hashes, lockfiles, binaries and task-definition paths (SPEC/changelog/backlog/triage/prompts/checklist). `script/diag/todo-triage-audit.ts` prints counts, rejection reasons and candidate JSON without writing.

The ledger gains optional `todoFeed.enabled`, off when absent or false. When enabled, `selectBacklogSuggestion` de-duplicates candidates against ledger ids/dedupe keys and completed conditions/history via `normalizeDedupeKey`, caps the hint at eight, and attaches it to the planner's `BacklogSuggestion`; `backlogBlock` renders hints only. A non-git directory fails closed to no candidates, so planning never breaks.

Verification: `test/todo-candidates.test.ts` pins classification, rejection reasons, ids, dedupe and binary/path collection; `test/loop.test.ts` pins enabled, disabled and already-done planner paths; `test/improvement-backlog.test.ts` pins the config. Full `bun run check` green.
<!-- workstream:todo-marker-backlog-feeder:end -->
<!-- workstream:evaluator-report-dedup-fix:start -->
### Follow-up (evaluator-report-dedup-fix) — reused harness children deliver every generation's summary (2026-11-26)
Report dedup keyed only on the reused child `sessionID`, so after the first generation every later evaluator summary — including the "Iteration complete…" report the parent needs — was stripped as stale, leaving a met verdict with no delivered summary and a loop stuck `active`. `src/core/prompts.ts` adds `backgroundReportKeys` (child id + body digest); `src/plugin/host-hooks.ts` dedupes on it, admitting each distinct report once while exact replays stay stale. A second cause is fixed too: the injected wake after that report bumped the epoch and `invalidate()` erased the loop-advance retry timer, so `src/runtime/controller.ts` now carries `loopRecovery` across wakes. Verdict/plan generation is unchanged. `test/plugin.test.ts` and `test/loop.test.ts` pin fresh reports, stale replays and wake-safe recovery.
<!-- workstream:evaluator-report-dedup-fix:end -->
### Follow-up (parent-summary-reaches-judge) — the parent's final report now rides beside tool evidence into the judge (2026-11-26). `renderParentSummary` kept tool output but dropped every text block whenever the turn ran tools, so the parent's final answer — the only place it says which lease a merge landed — never reached the judge; ambiguous tool output was read as a failed condition. The final assistant report is now kept beside tool evidence as `[parent report]`, while narration from earlier assistant messages stays dropped so prior conditions cannot be re-imported. `test/core.test.ts` pins both the new delivery and the retained stale-narration guard.
<!-- workstream:report-body-digest-dedup:start -->
### Follow-up (report-body-digest-dedup) — a stale report stays stale when the host re-frames it (2026-11-26)

`backgroundReportKeys` keyed each injected `<background-result kind="subagent">` on the child id plus a digest of the *whole message text*. The host re-frames an injected report between requests — other context, a user line, or a fold with sibling child reports — so the same stale report body got a new digest on every frame and was admitted again as fresh, re-arming the no-op wake cycle the dedupe was meant to stop. The key now digests each report's own tag and body, so a re-framed or folded replay of that report stays stale while a genuinely new generation from the reused evaluator/planner child still lands once. `test/notes.test.ts` pins the per-report key semantics (reframe, fold, distinct generation) and `test/plugin.test.ts` pins the context hook stripping a re-framed stale report.
<!-- workstream:report-body-digest-dedup:end -->
<!-- workstream:tool-only-final-report:start -->
### Follow-up (tool-only-final-report) — the judge keeps the parent's report when the turn ends on a tool-only assistant message (2026-11-26)

`renderParentSummary` attached `[parent report]` only to the last assistant message. A turn can end on an assistant message that only calls a tool (a final check), leaving the closing interpretation in the previous assistant message; the judge then saw only tool output and could read ambiguous evidence (a merge-next against a different lease) as a failed condition. The digest now locates the newest text-bearing assistant message and keeps its report beside the tool evidence; earlier narration stays dropped so prior conditions cannot be re-imported. `test/core.test.ts` pins the tool-only-final-message case alongside the existing final-report and stale-narration guards.
<!-- workstream:tool-only-final-report:end -->
<!-- workstream:wake-running-stale-arm-turn:start -->
### Follow-up (wake-running-stale-arm-turn) — a lost wake cannot swallow the armed next iteration's first turn (2026-11-26)

The event router marked `wakeRunning` when an evaluator child's completion woke the owner. If that wake turn's `succeeded` was lost (reconnect), the flag lingered: the next `execution.started` — the kickoff the loop planner just armed for the next version — had no pending wake, so the flag was never cleared and its `succeeded` was swallowed as if it were still the wake turn. The just-armed goal then stayed `active` with no evaluation. A new execution without a pending wake now clears any stale `wakeRunning` flag, so the armed iteration's work is judged and the loop keeps advancing. `test/internal-wake.test.ts` pins the lost-wake-then-armed-turn sequence alongside the existing wake and continuation cases.
<!-- workstream:wake-running-stale-arm-turn:end -->
<!-- workstream:lost-continuation-start-recovery:start -->
### Follow-up (lost-continuation-start-recovery) — a continuation's own turn is judged when its start event is lost (2026-11-26)

`awaitingExecution` marks a dispatched steer so a late `succeeded` from the previous turn is dropped as a straggler, and `execution.started` clears it. When that started event is lost (restart/reconnect), the mark stayed set and every later `succeeded` was dropped — the armed next goal never got judged and stayed `active`. The controller now records the tool-call count at dispatch; new tool work after it proves the `succeeded` belongs to the continuation's own turn, so that turn is evaluated with only its own tools while genuine pre-start stragglers are still dropped. `test/controller.test.ts` pins both sides.
<!-- workstream:lost-continuation-start-recovery:end -->
<!-- workstream:planner-reuses-evaluator-child:start -->
### Follow-up (planner-reuses-evaluator-child) — arm-time planning runs on the reused subagent child (2026-11-26)

The arm-time planner created its own `plannerChildBySession` child session, separate from the reused evaluator subagent child that serves verdicts and loop steps. Planning a new goal therefore opened a second session instead of continuing on the child that already holds the goal's work. `planGoal` now spawns on `evaluatorChildBySession` with the evaluator identity, and `planGoalRequest` carries the planner role and JSON contract so the shared child produces the plan; `plannerChildBySession` is gone. `test/plugin.test.ts` pins one child create for both the arm plan and the verdict, and `test/core.test.ts` pins the self-contained plan request.
<!-- workstream:planner-reuses-evaluator-child:end -->
<!-- workstream:hot-reload-no-stale-writes:start -->
### Follow-up (hot-reload-no-stale-writes) — a disposed plugin instance cannot overwrite a restored goal (2026-11-26)
A hot reload leaves in-flight events and async completions aimed at the old instance after the new one has restored the same durable goal. `commit`, `emit` and `notify` had no `disposed` guard, so those late events could persist stale in-memory state and repaint the pill, breaking the new instance silently. Writes and notices now stop at dispose; only the pending spend/prune writes the dispose itself awaits may land before its storage flush. `test/controller.test.ts` pins that late prompts and interrupts on a disposed controller leave storage and notices unchanged.
<!-- workstream:hot-reload-no-stale-writes:end -->
<!-- workstream:fix-goal-msg-delivery-session-owner:start -->
### Follow-up (fix-goal-msg-delivery-session-owner) — a message to a session id reaches the agent that owns that id (2026-11-26)

`goal_msg_send` stored a message under the literal `to` id, but `goal_msg_read` and the unread hint drain
`agentIdFor(sessionID)` — the recipient's parent address. A message addressed to a worker session id therefore sat
in an inbox no one read, and a failed or deferred wake left it unread indefinitely. Send now resolves `to` through
the same address function, steers a wake into the recipient's running turn (`delivery: "steer"`) instead of queueing it for turn end, falls back to the
owner session when the addressed session refuses the wake, retries a refused wake on the next message to that
address with a three-attempt cap, and reports `wake failed` when no session accepted it. `test/plugin.test.ts` pins
worker-id routing, immediate steered wakes (including while the recipient is executing), the owner fallback and the retry.
<!-- workstream:fix-goal-msg-delivery-session-owner:end -->
<!-- workstream:one-evaluator-flow:start -->
### Follow-up (one-evaluator-flow) — one nesting flow for harness children (2026-11-26)

There were two ways of placing the harness's evaluator child: nested under its worker with a `parentID` (the older flow, with wake-suppression in `src/runtime/events.ts`), or spawned with no parent link (introduced in `e1f9e25` to stop completion wakes). Keeping both left the suppression machinery dead and produced top-level orphan evaluator sessions (`parent_id = NULL` in the host DB) instead of children in the worker's tree. There is now one flow: `spawnHostChild` is called with `parentID: sessionID` for both the verdict/evaluator and arm-time planner children, so each lives under its worker. The event router's `childParents`/`wakePending`/`wakeRunning` suppression is live again and drops the plumbing wake, so a completion does not become an extra judged owner turn. Verdict/plan text is still read from the child's own event stream. `test/plugin.test.ts` pins the nested `parentID` for both children; `test/internal-wake.test.ts` pins the wake suppression.
<!-- workstream:one-evaluator-flow:end -->
<!-- workstream:one-clean-judge-flow:start -->
### Follow-up (one-clean-judge-flow) — one judge flow, one dispatch point (2026-11-26)

`docs/judge-flow.md` is now the source of truth for the judge (evaluator) subagent: one native child per worker (`parentID = worker`), deny-all with no tools, reused for verdicts, loop steps, arm-time planning and message replies. All judge text passes through one classifier, `src/core/judging/judge-dispatch.ts:classifyJudgeText`: a verdict request yields only a verdict (parsed by `verdictFromNativeReport`, so the authoritative-field / foreign-contract / stale-echo checks stay in one parser), a message request yields only a chat reply, and unreadable text is one fail-closed outcome that pauses the goal with one diagnostic notice. `src/harness.ts:nativeVerdict` now dispatches through the classifier instead of calling the verdict parser directly. A message addressed to a judge child is prompted directly with `judgeMessageRequest` (plain text, no tool-calling wake) and its classified reply is delivered back via `messaging.send`; the general worker-to-worker `MESSAGE_WAKE_TEXT` path is unchanged. Regression tests: `test/judge-dispatch.test.ts` pins the two outcomes and the no-crossing rule; `test/plugin.test.ts` foreign/unreadable test still fails closed.
<!-- workstream:one-clean-judge-flow:end -->
<!-- workstream:repo-cleanup-dedupe:start -->
### Follow-up (repo-cleanup-dedupe) — one abortable sleep, one error-message helper (2026-11-26)
Repo tidy-up, no behavior change. `src/core/foundation/abort-sleep.ts` is now the single abortable delay: the plugin entry point (`src/index.ts`) and the RPC reconnect pump (`src/core/ui/rpc-pump.ts`) both import it instead of carrying byte-equivalent local copies. `src/core/errors/index.ts:errorMessage` is now the single error-to-message renderer: `src/core/ui/rpc-pump.ts`, `src/core/telemetry/improvement-backlog.ts`, `src/core/evidence/verify-matrix.ts` and `src/core/judging/judge-dispatch.ts` import it instead of repeating `error instanceof Error ? error.message : String(error)`. The canonical helper is a superset (it also unwraps thrown `{message}` objects), so diagnostics only improve. Three one-off audit/plan files with no live references were removed: `docs/dependency-dedupe-audit.md`, `docs/evaluator-subagent-trigger-plan.md`, `checklist/tui-polish-pass-1.md`.
<!-- workstream:repo-cleanup-dedupe:end -->
### Follow-up (goal-flow-e2e-reliability) — the arm-time planner tags its reused child as the planner for that generation, so the router no longer mistakes its completion for an evaluator wake and drops the first /goal work turn; the no-new-gap gate now compares distinctive tokens after removing shared instruction scaffolding, so different artifacts in the same goal template are no longer refused as duplicates while exact and subset repeats still are.
<!-- workstream:ack-no-wake:start -->

### Follow-up (ack-no-wake) — acknowledgments no longer wake (2026-11-26)
`goal_msg_send` accepts an `ack: true` flag; `src/runtime/messaging.ts:AgentMessage` persists it as a structural marker, so an ack is stored and readable but suppressed at the wake guard in `src/index.ts` (`!probe && !ack && …`). A pending wake retry is left untouched by an ack, so a real follow-up message still retries it. `goal_msg_read` labels acks with `(ack)` so recipients can see that no reply is expected. This stops two sessions waking each other forever with bare acknowledgments; ordinary messages keep the immediate-steer / retry behavior, with no busy-queue delay.
<!-- workstream:ack-no-wake:end -->
### Follow-up (loop-recovery-survives-succeeded-epoch) — a `met` verdict's loop-advance retry now survives a second injected wake with an intervening execution.succeeded (2026-11-26). `invalidate()` carries the retry's epoch marker forward, but `onExecutionSucceeded()` bumps the epoch directly; the marker then lagged by one and the next wake's invalidate erased the timer, leaving the loop `active` on v1 with no version 2 planned. The direct bump now refreshes the marker too. `test/loop.test.ts` pins that version 2 is armed after the two-wake sequence.
<!-- workstream:controller-canpublish-guard:start -->

### Follow-up (controller-canpublish-guard) — behavior-preserving cleanup (2026-11-26). The three publish paths (commit, emit, notify) repeated the same `this.disposed && !this.draining` guard; one `canPublish()` predicate now owns that rule, so a future change to the drain exception is applied once. `test/controller.test.ts` pins one definition, three call sites and no leftover inline guards.
<!-- workstream:controller-canpublish-guard:end -->
<!-- workstream:coordinator-heartbeat-merge-nudge:start -->

### Follow-up (coordinator-heartbeat-merge-nudge) — the merge-turn heartbeat wakes the front of the queue per slug (2026-11-26)

The standby watcher keeps its one cheap 2s unref'd tick and single message/prompt wake, but a standby record is now keyed `goal/standby/v1/<sessionID>/<slug>` instead of by session alone, so one agent with several submitted leases no longer overwrites its earlier records. Restore and wake decode both parts from the key; legacy slash-less keys still yield the session id and fall back to the record's slug. A per-session reference count replaces the standby `Set`, so retiring one record leaves the session active on its other leases and only the last removal clears it. The watcher takes its `isMergeTurn` check and wake text from the key's slug, so a stale record body cannot target the wrong lease. `test/coordinator-wait.test.ts` pins key round-trip and legacy parsing; `test/plugin.test.ts` pins one session parking two leases, only the head being woken, and the session staying active until the second record retires.
<!-- workstream:coordinator-heartbeat-merge-nudge:end -->
<!-- workstream:dossier-fence-run-shared:start -->

### Follow-up (dossier-fence-run-shared) — behavior-preserving cleanup (2026-11-26). The identical `fenceRun(line)` helper in `src/core/evidence/dossier-outline.ts` and `src/core/evidence/dossier-view.ts` now lives once in `src/core/evidence/dossier.ts`; both modules import it. A regression test pins the run-length behavior and that neither consumer keeps a local copy.
<!-- workstream:dossier-fence-run-shared:end -->
<!-- workstream:verify-check-id-collision-guard:start -->

### Follow-up (verify-check-id-collision-guard) — generated verify ids avoid explicit ids (2026-11-27)
`parseVerifyChecks` in `src/core/foundation/config.ts` used `idRaw || \`${type}-${out.length + 1}\``, so an auto-generated id could collide with an explicit id supplied earlier. `resolveVerifyChecks` dedupes first-wins by id, silently dropping the later required check. Generated ids now advance their suffix until the id is unused (`usedIds` set, seeded by explicit ids and prior generated ids); a malformed check that is dropped does not consume an id. Regression test in `test/config-defaults.test.ts` parses a config with explicit `custom-2` followed by an id-less check, asserts ids `custom-2`/`custom-3`, and verifies both checks survive resolution.
<!-- workstream:verify-check-id-collision-guard:end -->
<!-- workstream:evaluator-timeout-no-terminal-pause:start -->

### Follow-up (evaluator-timeout-no-terminal-pause) — a hung judge is retried, not paused (2026-11-27). `src/runtime/evaluator.ts` wrapped the named `EvaluationTimeoutError` from `underBudget` in `EvaluatorVerdictError` inside `evaluate()`; the controller pauses on that type, so a slow or stuck judge ended the goal instead of taking its bounded-retry path. Timeouts now propagate with their original type (alongside caller aborts and quota errors). `test/evaluator.test.ts` pins that a hung native verdict rejects as `EvaluationTimeoutError`, settles within the budget, and leaves no generation fallback or in-flight state.
<!-- workstream:evaluator-timeout-no-terminal-pause:end -->
<!-- workstream:native-timeout-flow:start -->### Follow-up (native-timeout-flow) — fixed wall clocks replaced by the native session flow (2026-12-06). Auxiliary judge generations (model lookup, transcript read, consensus second vote) no longer race a default 120s `AbortSignal.timeout`: with `evaluator.timeoutMs: 0` (new default) `underBudget` waits on the reused evaluator child's terminal event exactly like the native verdict and arm-time plan paths, ending only on caller abort; the host provider layer owns silence detection (header/chunk timeouts) and reports it as execution failure. A positive `timeoutMs` remains an opt-in per-attempt ceiling. Verification runs replace the 600s wall-clock kill (and the duplicate `AbortSignal.timeout` in the verify matrix) with a silence window: `evaluator.verifyTimeoutMs` (new default 900000, the native provider `chunkTimeout`) is reset by every output chunk in `createVerifier`, so a long progressing command is never cut off and only a command quiet for the whole window is killed (`timedOut`); `0` disables and waits for exit. `test/runtime/evaluator.test.ts` pins a slow second vote completing under the native flow, `test/runtime/verifier.test.ts` pins steady output outliving the window and `0` disabling it, and `test/runtime/verify.test.ts` pins the new defaults. <!-- workstream:native-timeout-flow:end -->
<!-- workstream:changed-paths-no-prefix-loss:start -->
Follow-up (2026-11-27): `pathsOf` now names its producer, so bare `git diff --name-only` paths are never read as porcelain. The collector concatenated `git status --porcelain` lines with `git diff --name-only` lines and parsed all of them with the porcelain `XY path` heuristic; a real path such as `ab readme.md` matched that shape and was reported as `readme.md`, and a committed change could be silently attributed to the wrong path. `pathsOf(lines, "porcelain" | "name-only")` now declares the producer, `collectChangedPaths` parses each batch with its own mode and merges them, and rename/copy splitting finds the first ` -> ` outside C-style quotes (escaped quotes included) so a quoted path containing an arrow is kept whole. `test/changed-paths.test.ts` pins both prefix preservation (unit and real-git integration) and the outside-quotes rename separator. <!-- workstream:changed-paths-no-prefix-loss:end -->
<!-- workstream:goal-message-wake-durable:start -->

### Follow-up (goal-message-wake-durable) — every real message wakes its recipient (2026-11-27). `goal_msg_send` previously nudged only on an empty-to-non-empty inbox transition, so a wake lost to a host restart (or refused by the host) stranded the mailbox forever: every later message saw unread mail and skipped its own wake. Wake is now attempted on each non-ack message, and plugin setup replays a wake for every address that still holds one. Ack-only mail stays inert, so acks cannot ping-pong. `test/plugin.test.ts` pins both the later-message wake and the restart replay.
<!-- workstream:goal-message-wake-durable:end -->
<!-- workstream:dead-export-surface:start -->Follow-up (dead-export-surface) — behavior-preserving cleanup: dropped 33 unused `export` modifiers (20 in src/core, 13 elsewhere) from module-private types/constants, plus the stale `removePluginText` export and its `RemovePluginResult` declaration; a repo-wide whole-word scan found zero consumers outside each declaring file, and all declarations and internal uses are unchanged. <!-- workstream:dead-export-surface:end -->
<!-- workstream:mechanical-stress-hardening:start -->Follow-up (mechanical-stress-hardening) — stress hardening of the built-in mechanical logic: unlimited `/goal` parsing no longer allocates a code-point array (the finite path counts code points in place), the raw-prompt path counts once, background-drain sweeps coalesce concurrent triggers and run after turn-end background resolution, auto-compaction cooldowns are stamped after async context reads instead of before, and session-report pruning follows host storage pagination so the cap applies to every stored report. <!-- workstream:mechanical-stress-hardening:end -->
<!-- workstream:goal-msg-fail-closed:start -->Follow-up (goal-msg-fail-closed) — `AgentMessaging.load` no longer swallows storage read errors as an empty array: `send` can no longer overwrite a queued inbox with only the new message, `count`/`drain` never report a fake zero, and the context hook's bounded fail-closed retry is live in production instead of dead code. The judge-reply status no longer counts the sender's unrelated inbox to claim "delivered". Three regressions moved from failing to passing: before, a transient read dropped 100% of queued messages; now zero writes occur and the conservative nudge is shown. <!-- workstream:goal-msg-fail-closed:end -->
<!-- workstream:priority-one-backlog-fixes:start -->

### Follow-up (priority-one-backlog-fixes) — priority-1 backlog sweep (2026-11-27)

Addressed all 18 open priority-1 items from `docs/improvement-backlog.json`: 17 implemented, and the elision-hard-cap claim refuted against HEAD (the source already used one U+2026 marker with a matching budget; the literal three-dot change broke six `core.test.ts` pins and was reverted). Implemented: blank-env config precedence, one verification abort owner plus explicit evaluating-flag ownership, truthful `goal_msg_send` failure notices and a reentrancy-guarded standby watcher, goal-directory dossier actions and ordered TUI refresh, find-field-safe dialog binds, spawn/crash-robust review/recovery/driver, unique docs search id, correct backup base name, repo-root-scoped coordinator submit and in-marker changelog folding, read-only `build --check`, and dry-run-first cache clearing. Each item carries a focused regression test; the full `bun run check` gate is green.
<!-- workstream:priority-one-backlog-fixes:end -->
<!-- workstream:evaluator-idle-subagent-report:start -->

### Follow-up (evaluator-idle-subagent-report) — a child's report is not the idle parent's work (2026-11-27)
`nativeVerdict` built the judge digest from the whole session context, so a `<background-result>` report that woke an idle parent became fresh evidence and could be scored as that parent's finished turn. `src/core/judging/transcript.ts:withoutSubagentReports` now blanks report-bearing messages in place (turn-start indices stay valid), and `src/harness.ts:nativeVerdict` filters both the digest and the `summaryReported` gate signal through it. A report-only wake now abstains with `no-fresh-evidence` before any judge child spawns; a parent's own report beside a child report is still judged. Two focused suites pin the gate inputs and the no-spawn path, including a bug-proof against HEAD.
<!-- workstream:evaluator-idle-subagent-report:end -->
<!-- workstream:priority-two-backlog-fixes:start -->

### Follow-up (priority-two-backlog-fixes) — eight priority-2 backlog fixes (2026-11-27)
Balanced planner JSON extraction, full lenient-verdict scanning, wire validation for waitingSubagents/pendingEvaluation, byte-order FIFO comparison, per-iteration learning elapsed time, the configured transcript budget without a duplicated floor, read-only `channel --check`, and prerelease-aware newest-tag selection. Each carries a focused regression test; the full `bun run check` gate runs before landing.
<!-- workstream:priority-two-backlog-fixes:end -->
<!-- workstream:evaluator-restart-resilience:start -->

### Follow-up (evaluator-restart-resilience) — restart recovery judges from an idle owner (2026-11-27)
`resumePendingEvaluations` reported `ownerInFlight=true` for an evaluation interrupted by a crash. OpenCode replays the parent's context after a restart instead of keeping its turn in flight, so the gate's parent-active backoff treated the replay as an unfinished turn and dropped the owed verdict with its persisted marker. Restored evaluations now report the owner as idle; the replay still passes through the subagent-report evidence filter, so a child's wake report cannot stand in for the parent's work. `test/controller.test.ts` pins the flag on the resume path (and fails against the old source).
<!-- workstream:evaluator-restart-resilience:end -->
<!-- workstream:enforce-exact-loop-activation-count:start -->

### Follow-up (enforce-exact-loop-activation-count) — a counted loop lands every activation (2026-11-27)
`loopAdvance` used to close as achieved on the evaluator's `LOOP_COMPLETE`, an unusable or repeated next condition, or a missing planner, so a goal armed for five activations could close at v1 on an early `met`. Those decisions are now diagnostics: below the cap they arm a bounded deterministic delivery condition (`Deliver loop iteration k of N: …`) naming the objective, and only the N-iteration cap ends the loop cleanly. `test/loop.test.ts` pins 5/5 delivery with `LOOP_COMPLETE` on every version and the first-`met` no-close case.
<!-- workstream:enforce-exact-loop-activation-count:end -->
<!-- workstream:single-final-report-after-verdict:start -->

### Follow-up (single-final-report-after-verdict) — one final report after the verdict (2026-11-27)
A terminal verdict's judge-completion wake used to spend a turn on an acknowledgment, so the user saw a second thin report and the agent looped around. `settleTerminal` now arms a one-shot directive consumed by the `context` hook on the next working generation: it injects the final verdict into the SYSTEM part and instructs the agent to produce exactly ONE consolidated final report, then stop. A fresh `/goal` or a clear drops the pending directive, so no stale instruction rides a later user turn.
<!-- workstream:single-final-report-after-verdict:end -->
<!-- workstream:merge-wasted-turn-steps:start -->

### Follow-up (merge-wasted-turn-steps) — fewer per-turn round-trips, no repeated loop summary (2026-11-27)
The `context` hook used to await the goal-record read and the session-address lookup serially on every working request; both are independent, so they now run in one `Promise.all`. `goal_msg_send` batches its two address lookups and `goal_msg_read` batches its address lookup with the session-report load. A failed loop next-goal step retries the whole advance; its already-successful `summarize` generation is now cached per iteration and replayed on the retry instead of paying for an identical second child turn (only successes are cached, so a failed summarizer is still retried). Judge/planner children keep their no-mailbox path. Regressions pin one address lookup per worker request, zero for children, and one summarize call across a retry.
<!-- workstream:merge-wasted-turn-steps:end -->
<!-- workstream:atomic-tui-artifact-publish:start -->

### Follow-up (atomic-tui-artifact-publish) — publish the TUI artifact by rename (2026-11-27)
`bun run compile` used to build straight into `dist/tui.js`, so the committed artifact briefly vanished on every rebuild. The host reconciles plugins by reading that file; the ENOENT surfaced in the TUI as "Plugin failed: /home/pauk/Projects/goal-loop" until the next build landed. The build now runs in a scratch directory and publishes both `dist/tui.js` and `dist/tui.d.ts` through a staged file plus `renameSync`, so a reader sees either the old bytes or the new bytes, never a missing or half-written artifact. The `--check` gate stays read-only. Regressions pin the rename publish, byte-identical output, and no scratch leftovers.
<!-- workstream:atomic-tui-artifact-publish:end -->
<!-- workstream:advance-loop-next-goal-on-met:start -->

### Follow-up (advance-loop-next-goal-on-met) — a met loop plans and delivers the next goal in-session (2026-11-27)
Before the required activation count was reached, a next-goal planner reply of `LOOP_COMPLETE` armed a fixed `Deliver loop iteration N of M` restatement, so the worker spent the wake on another completion report instead of new work. `loopAdvance` now passes the exact counted-loop context (`landed`, `maxLoops`) into `nextGoal`; the session and independent prompt builders append a `<required-count-override>` after the normal contract, refusing `LOOP_COMPLETE` and demanding one concrete, verifiable next condition (or a concrete audit/verification step when no feature gap remains). One met verdict still produces one planning generation, one arm and one delivered continuation. Regressions pin the override in both prompt modes, its forwarding through the evaluator, and the single met → single next-goal arm.
<!-- workstream:advance-loop-next-goal-on-met:end -->
<!-- workstream:evaluator-session-plan-hook:start -->

### Follow-up (evaluator-session-plan-hook) — fixed loop report + evaluator-session auto-plan (2026-11-27)
The evaluator child emits one fixed report (`Condition`, `Verdict`, `Evidence`, `Reason`, `Next`); the loop variant adds that a `met` auto-plans the next goal, and both share one template with the agent identity prompt — scoped to the evaluator child session only. On a goal-loop `met` the harness auto-triggers a nested planner child with its own session parented to the evaluator session (OpenCode's built-in `plan` is primary-mode and cannot be a subagent), parks the verdict wait until that plan lands, and arms the returned condition: one met verdict, one nested plan, one delivered goal, no extra evaluator completion turn.
<!-- workstream:evaluator-session-plan-hook:end -->
<!-- workstream:simplify-duplicated-loop-logic:start -->

### Follow-up (simplify-duplicated-loop-logic) — one guarded verdict parse; shared helpers (2026-11-27)
The evaluator terminal event parses the verdict once with the armed condition and that guarded result drives both the `met` auto-plan trigger and the controller, so a stale/cached verdict from another goal cannot trigger the nested planner. The resolved model is reused for the auto-plan, backlog/learning reads run only on the fallback path, and two identical arm-continuation builders are one. One authoritative-verdict regex, one subagent-report predicate, and one central internal-child registration (with the arm-time planner tag override) replace duplicates; hooks reuse the worker flag and strip-tools helper, a judge message skips an unused recipient lookup, and a fully refused standby wake restores its lease for a later retry.
<!-- workstream:simplify-duplicated-loop-logic:end -->
<!-- workstream:delete-logged-goal-records:start -->### Follow-up (delete-logged-goal-records) — terminal records deleted once their outcome is journaled (2026-11-27)
Terminal goal records used to accumulate at plugin storage under the 30-day/50-per-directory caps even though the durable outcome already lived in the learning journal. `readLoggedTerminalGoalIDs` now reads the whole journal for goal IDs with a `goal_terminal` or `session_outcome` entry (an armed marker or a single verdict does not count); `restore()` passes a per-directory, memoized resolver into `GoalStore.pruneAllDirectories`, which deletes those terminal records regardless of age/count and keeps unlogged ones on the existing caps. Deletion is gated on the journal's actual contents, not on an in-process write signal: a failed or disabled journal write leaves no outcome ID, so the record is kept and nothing is lost to both stores. The just-finished record stays available for this process (snapshots, spend, `hasRecord`); cleanup runs at the next restore. Reports gain `droppedLogged`; live records are never deleted. `test/learning-log.test.ts` pins the ID reader, `test/store.test.ts` the logged-vs-unlogged selection, and `test/controller.test.ts` the finish-then-restore path, the fail-closed path and the backlog cleanup. <!-- workstream:delete-logged-goal-records:end -->
<!-- workstream:remove-headless-session-tracking:start -->### Follow-up (remove-headless-session-tracking) — goal-loop rides the native OpenCode session; no headless session tracking (2026-11-30)
All headless-session machinery is removed: the `execute.after`/`prompt` hook parsers for `headless_run`/`headless_prompt`/`headless_wait`/`headless_stop`, the per-owner pending-name map folded into `BackgroundTracker.busy()`, and the settled-report drain through `onBackgroundDrained()`. Goal-loop runs in the OpenCode session and creates no headless sessions of its own, so `busy()` counts only real descendant subagents and shells; the verdict gate, idle check-in, HUD waiting state and compactor guard read the host's own session family. The separate nested-headless guard (`OPENCODE_HEADLESS_DEPTH`) is unchanged — a nested external headless instance still leaves the verdict to the live owner. `test/runtime/headless-background.test.ts` is deleted; worker-count pins remain in `test/runtime/controller.test.ts`. <!-- workstream:remove-headless-session-tracking:end -->
<!-- workstream:fix-rubric-29-flaws:start -->### Follow-up (fix-rubric-29-flaws) — all 29 evaluator-flagged backlog flaws fixed (2026-11-27): singular tallies, blank-error fallthrough, required-check denominator, bounded hashing, pre-exclusion counts, dead-code removal, shared constants, awaited resume commit, idempotent standby counting, event-keyed report capture, surfaced write failures, collision-free history keys, CLI/bin fixes, doctor/lock checks, bench=0 teardown and one stale-window constant; verifyMet decomposed, backlog items done, behavior tests in test/rubric-*.test.ts.<!-- workstream:fix-rubric-29-flaws:end --><!-- workstream:recover-stale-loop-verdict:start -->### Follow-up (recover-stale-loop-verdict) — a judge verdict that lands after an injected wake bumped the epoch is no longer dropped: src/runtime/controller/evaluation.ts:244 (post-verdict) and src/runtime/controller/evaluation.ts:292 (post-verify) now re-land the already-computed verdict under a fresh epoch when the record is still ours and active, so a met loop arms its next iteration instead of staying active with a stale not_met. landVerdict shares the write path; test/loop.test.ts pins the wake-in-verdict-window regression.<!-- workstream:recover-stale-loop-verdict:end --> <!-- workstream:evaluator-report-only-in-evaluator-session:start -->### Follow-up (evaluator-report-only-in-evaluator-session) — a `/loop` met verdict stays in the evaluator session (2026-11-27). OpenCode folds a parented child's final answer into its parent's transcript, so the shared evaluator child (created with `parentID` = worker) delivered every verdict — including a loop `met` — into the working session as an `↳ Evaluator finished` report; the router's `wakePending`/`wakeRunning` guard only dropped the wake, not the visible report. **Superseded by `evaluator-child-no-headless` and `evaluator-parent-required`:** `spawnEvaluator` and `planGoal` create the shared child with `parentID` (the worker session); `docs/judge-flow.md` is the sole source of truth. The nested loop planner still has its own session parented to the evaluator child, so its report lands there too. The nested loop planner still has its own session parented to the evaluator child, so its report lands there too. `docs/judge-flow.md` is updated as the source of truth; the router guard stays as a defensive path for any parented evaluator child. Verdict text is still read from the child's own event stream, so parsing and loop advance are unchanged; a terminal goal's outcome still surfaces through its toast, HUD pill and durable record, and a loop's next iteration through the synthetic continuation steer. `test/plugin.test.ts` pins the parentless child for the verdict, arm plan and loop-met planner, and `test/evaluator-session-plan.test.ts` pins the nested planner under the evaluator session. <!-- workstream:evaluator-report-only-in-evaluator-session:end --><!-- workstream:over-engineering-fixes-iter4:start -->### Follow-up (over-engineering-fixes-iter4) — remaining over-engineering findings cleared (2026-11-27): one shared dialog/keymap error boundary, one shared compaction gate (loop-flag guard still at its entry point), one unique-path helper, one serialiser, one session-report scan, named timing/memo/threshold constants, a debug level for best-effort failures, dead options/methods/helpers removed, status-dialog tabs and TUI timer bookkeeping factored, and stale comments/docs corrected. Tests stay intact and the checklist records every disposition. `evaluatorGenerate` stays because this naming declaration pins it. <!-- workstream:over-engineering-fixes-iter4:end --><!-- workstream:over-engineering-residuals:start -->### Follow-up (over-engineering-residuals) — the two residuals recorded by the iteration-5 handoff are closed: in-modal failure acknowledgments replace the ten silent best-effort catches in the status dialog (resting frames unchanged), and the dead `ancestorsOf` port method, implementation and forwarding are removed with the test rewritten to assert the `busy` behavior that matters. Safety checks and coverage stay intact. <!-- workstream:over-engineering-residuals:end --><!-- workstream:regression-audit-recent:start -->### Follow-up (regression-audit-recent) — three regressions introduced by the over-engineering cleanup are fixed with focused tests: `loadConfig` keeps the bootstrap file's settings when it relocates `configFile` (a missing target no longer silently resets config to defaults); the boundary compaction cooldown is judged after the async busy check again; and the status dialog mounts one shared history block outside the view gates so a tab flip cannot clear its in-modal acknowledgments. No safety check or existing test coverage is removed. <!-- workstream:regression-audit-recent:end --><!-- workstream:evaluator-child-no-headless:start -->### Follow-up (evaluator-child-no-headless) — the evaluator judge is a parented child session again (2026-11-27). Supersedes `evaluator-report-only-in-evaluator-session` and every parentless branch behind it: `spawnEvaluator` and `planGoal` pass `parentID: sessionID`, so the judge lives in the worker's session family and appears in the terminal's subagents view instead of accumulating top-level standalone sessions. Nested-headless workers still abstain from judging, so the judge never runs headless. The folded completion stays internal plumbing: `childParents`/`wakePending`/`wakeRunning` drop the wake turn and the digest filters child reports. `docs/judge-flow.md` is the source of truth and now documents one parented design only; a source-guard test fails if a harness child is created without `parentID`. <!-- workstream:evaluator-child-no-headless:end --><!-- workstream:evaluator-parent-required:start -->### Follow-up (evaluator-parent-required) — a standalone judge is now structurally impossible (2026-11-28). `spawnHostChild` takes `parentID: string` as a required parameter and passes it directly to `session.create`; the optional field and conditional parent spread are removed, so TypeScript rejects any harness child without a parent and there is no parentless branch left for a future change to reuse. All three call sites already pass the working or evaluator session id. `docs/judge-flow.md` states the compile-time invariant and `test/plugin.test.ts` pins the required signature and the absence of a conditional spread. Nested-headless worker abstention is kept because it prevents a headless judge; verdict, planning and wake suppression are unchanged. <!-- workstream:evaluator-parent-required:end --><!-- workstream:harness-automation-audit:start -->### Follow-up (harness-automation-audit) — mechanical harness steps are enforced in code, not agent memory (2026-11-28). `claim`/`submit` print the merge recommendation and stamp a heartbeat note; `submit` waits out a live merge; the plugin registers the session on a successful claim via the coordinator's own `identify` command, with the argv contract pinned by a unit test and the hook path by an integration test. `GOAL_INVARIANT_BASE` lets CI check a direct-push range, version pins come from `package.json` via `release:prepare`/`check:version`, and `check:shell` pins coordinator syntax. `script/README.md` and `docs/README.md` group the automation surface. Acceptance: the coordinator self-reports merge state, submit drains a live merge, claim/submit stamp the roster, the plugin registers the session id on claim, release pins derive from package.json, and the automation surface is catalogued. Verification: `bun run check` plus focused coordinator, protocol, changed-path and version-pin tests. Agent intent remains for goal choice, scope, implementation and the wake-time `merge-next`. <!-- workstream:harness-automation-audit:end --><!-- workstream:message-wake-steer:start -->### Follow-up (message-wake-steer) — `goal_msg_send` wakes are delivered immediately (2026-11-28). `deliverMessageWake` used `delivery: "queue"` whenever the recipient was executing or had background work, so the one-line nudge sat invisible in the host inbox until that turn ended (or never); the screenshot showed two such queued wakes. Every real message now uses `delivery: "steer"`, injecting the nudge into the running turn so the agent can call `goal_msg_read` at once. The active-session probe is gone from the wake path, which also makes delivery faster. Preserved: the durable inbox remains the source of truth for the body, `goal_msg_read` drains it, ack-only mail stays inert, refused wakes retry up to three times, and the owner fallback still fires when the addressed session ended. `test/plugin.test.ts` pins the executing-recipient steer plus standby wakes; `test/rubric-controller.test.ts` pins the standby-restore wake. Acceptance and historical references updated in this file, `docs/changelog.html` and `AGENTS.md`. Verification: `bun run check` green (2803 pass, 0 fail). <!-- workstream:message-wake-steer:end --><!-- workstream:drop-headless-driver-guidance:start -->### Follow-up (drop-headless-driver-guidance) — the `<opencode-cli>` first-turn guide no longer points agents at the opencode-headless plugin (2026-11-28). Steps 5 and 6 smoke-test the installed binary directly in a scratch directory (`opencode --version`, `opencode run`) and keep binary string extraction as the host-truth route; the external driver, its install command and its tool list are gone, with tmux `capture-pane -p` kept as the zero-install fallback. `test/opencode-cli.test.ts` replaces the positive headless pins with negative ones, and `docs/core.html` matches. The plugin's passive headless child tracking is unchanged. <!-- workstream:drop-headless-driver-guidance:end --> <!-- workstream:goal-loop-next-planning-src-core-prompts-ts-test-evaluator-session-plan-test-ts-test-loop-test-ts-spec-md-docs-changelog-html:start -->### Follow-up (goal-loop-next-planning-src-core-prompts-ts-test-evaluator-session-plan-test-ts-test-loop-test-ts-spec-md-docs-changelog-html) — no-gap output is not a next goal; fresh planner receives goal 1 On counted `/loop` v1 `met`, v2 is still planned first. Evaluator `Next: none` means no evaluator-side gap, not a next condition. `Prompt.parseNextCondition` rejects `next: none` / `next:none`, `n/a`, blank `next:`, and standalone `none`, case-insensitively; no-gap text is not armed as iteration 2, and existing no-new-gap/counted-loop fallback applies. Concrete `next:`-prefixed output is armed as the condition without its label. Because the nested planner has a fresh session, `spawnEvaluator` passes the exact met verdict to `onMet`; `nextGoalInSession` adds `Condition just achieved`, `Latest met verdict` (bounded to 4000 characters), `Next`, prior history, parent-work summary, required count, and completed-condition constraints so goal 1 can produce the next concrete plan. `test/evaluator-session-plan.test.ts` pins the prompt; `test/loop.test.ts` pins no-gap parsing and no `next: none` arm. Verification: focused tests, `bun run typecheck`, full `bun run check`. <!-- workstream:goal-loop-next-planning-src-core-prompts-ts-test-evaluator-session-plan-test-ts-test-loop-test-ts-spec-md-docs-changelog-html:end --><!-- workstream:arm-time-planner-kicker:start -->### Follow-up (arm-time-planner-kicker) — the distilled planner text is now the only arming authority (2026-11-28). The command path used to arm the planner's JSON `condition` while delivering the user's raw body as `kickoffText`, and the hook path did the same with the raw objective; the parent then spent its first turns re-interpreting the request. `PlannedGoal` is now `{ text, scope }`: the child returns one plain condition line plus a `SCOPE:` tag, parsed by `parsePlanReply`; `needsDistillation` arms short, single-line goals directly with no child or event-stream wait. One `arm()` helper in `src/harness.ts` distils, then uses the same text for the synthetic kickoff and the armed condition; the raw words survive only as one bounded provenance line. `command`/`set` take `provenance` instead of `kickoffText`, and the hook passes the kickoff through `setKickoff` before arming. The nested loop planner uses the same plain parser and no longer needs the JSON output-contract override. The planner child keeps its `internalAgent` tag and terminal-event re-subscribe: removing either reintroduces the dropped-first-work-turn and stranded-kickoff regressions pinned by earlier workstreams. Verification: `bun run typecheck`, focused planner/plugin/wake suites, full `bun run check`. <!-- workstream:arm-time-planner-kicker:end --><!-- workstream:judge-parenting-doc-truth:start -->### Follow-up (judge-parenting-doc-truth) — the published docs said the judge was "created with no parent link" and the wake guard was only defensive (2026-11-28). The tree requires parentID on every harness child (src/plugin/host-child.ts) and uses childParents/wakePending/wakeRunning on the primary verdict path (src/runtime/events.ts); docs/judge-flow.md is the source of truth. docs/runtime.html and the pending internal-child-no-parent-wake changelog row now describe the parented child and primary-path guard. Only the stale docs side changed; source and behavior are untouched. <!-- workstream:judge-parenting-doc-truth:end --><!-- workstream:drop-dead-gitignore-reexport:start -->### Follow-up (drop-dead-gitignore-reexport) — `RUNTIME_GITIGNORE_RULES` was re-exported from src/core/foundation/bootstrap.ts with no importer (definition and sole use stay in src/core/foundation/workflow.ts; no test, doc or SPEC consumer). The unused re-export is deleted; startup scaffolding and its tested exports are unchanged. Verification: `bun run typecheck`, `test/bootstrap.test.ts`, full `bun run check`. <!-- workstream:drop-dead-gitignore-reexport:end --><!-- workstream:compact-backstop-truth:start -->### Follow-up (compact-backstop-truth) — the 4-miss compaction backstop warning said re-requests "drop to a trickle" at that arm, but the trickle had already begun at the forced 2-miss re-request and the 3rd arm; it also omitted the manual-compact hint carried by the sibling 2-miss warning. The backstop now says re-requests "continue every 3rd arm" and gives the same actionable hint. `test/loop.test.ts` pins the sharper text while keeping the one-warning-per-crossing contract. Verification: focused loop test, `bun run typecheck`, full `bun run check`. <!-- workstream:compact-backstop-truth:end --><!-- workstream:doctor-inert-lease-path:start -->### Follow-up (doctor-inert-lease-path) — `doctor` stayed red forever on a historical done lease whose recorded worktree path did not match its slug, even though no directory existed and doctor touches no path. A done lease cannot be acted on, so the health check now reports such a record as a `legacy-lease-path` warning and stays green; live leases with a non-canonical path still fail `unsafe-lease-worktree`, and every command that would touch a worktree still refuses it through `contained_worktree_rel`. Two coordinator regressions pin both sides. Verification: focused coordinator tests, `bun run check:shell`, full `bun run check`. <!-- workstream:doctor-inert-lease-path:end --><!-- workstream:met-v2-planner:start -->### Follow-up (met-v2-planner) — a nested next-goal planner replying with a bare "no" had that literal token armed as iteration 2: `parseNextCondition` rejected only `next: none` / `n/a`, so the required-count fallback never fired. Plain no-gap declines (`no`, `no next`, `no next condition`, `no next goal`, `no new gap`, with optional `next:`, case and punctuation) are now unusable replies, while a real imperative beginning with "No" still arms. Tests cover the parser, the nested-planner path and the concrete-`Next:` planner assertion. Verification: `bun run typecheck`, focused loop/evaluator-session-plan suites, full `bun run check`.<!-- workstream:met-v2-planner:end --><!-- workstream:met-v2-declines:start -->### Follow-up (met-v2-declines) — review tightened the no-gap guard: sentence-shaped declines (`no new gaps remain`, `nothing else to do`, `no, there is no next condition`, `none left`) were still parsed as literal v2 conditions. They now join the exact sentinels in two named, anchored patterns, while concrete imperatives beginning with "No" still arm. Verification: focused loop suite, `bun run typecheck`, full `bun run check`.<!-- workstream:met-v2-declines:end --><!-- workstream:verdict-no-timer:start -->### Follow-up (verdict-no-timer) — the native verdict no longer runs under the 120s generation budget: the harness parks the wait on the judge child terminal event and, for a loop `met`, on the nested planner summary, so an alarm could no longer cut the planner off and drop the verdict. Only caller abort (interrupt/teardown) ends that wait; other generation steps keep their budgets. The verdict stream also lost its five-drop retry ceiling, so a flapping bus can no longer settle on partial text and strand the planner report. Tests cover a slow planner finishing past a 50ms budget, a hung verdict releasing on caller abort, and seven stream drops still landing the plan. Verification: focused evaluator/evaluator-session-plan suites, `bun run typecheck`, full `bun run check`.<!-- workstream:verdict-no-timer:end --><!-- workstream:snowball-contract-fix:start -->### Follow-up (snowball-contract-fix) — the no-gap contract converges at the protocol boundary instead of growing an English whitelist (2026-11-28). The nested next-goal planner's free-form `nextGoalInSession` contract now offers an explicit single-line `NO_GAP` sentinel: when no concrete ABSENT-at-HEAD gap exists but the bounded completion condition does not hold, it emits `NO_GAP` and nothing else; `parseNextCondition` recognizes it (case-insensitive, optional `next:` carrier, optional punctuation) and returns undefined, which drives the existing required-count fallback. The legacy `NO_GAP_TOKEN`/`NO_GAP_DECLINE` patterns stay as an unextended fallback — new declines are handled by prompt adherence, never a new regex alternative. `next: LOOP_COMPLETE` is now recognized by `isLoopComplete` instead of being armed verbatim, and the `next:` carrier is stripped before the length/junk checks so a max-length condition is accepted and `next:.` is rejected. `Evaluator.evaluate` rechecks the caller's signal after the verdict await, so a `met` verdict that resolves after an abort can no longer be returned with a plannedCondition. Tests pin the sentinel equivalence class, that concrete `No ...` imperatives still arm, cap-after-strip, and the post-abort verdict rejection. Verification: `bun run typecheck`, focused loop/evaluator suites, full `bun run check`.<!-- workstream:snowball-contract-fix:end --><!-- workstream:repo-reorg-code:start -->

### Follow-up (repo-reorg-code) — the oversized plugin modules are split behind facades and tests are grouped by domain (2026-11-28). `src/runtime/controller.ts`, `src/core/prompts.ts`, `src/tui.tsx`, `src/status-dialog.tsx`, `src/index.ts`, `src/core/ui/hud.ts`, `src/hud-card.tsx` and `src/harness.ts` keep their old paths as explicit re-export facades while implementations live under `src/runtime/controller/`, `src/core/prompts/`, `src/tui/`, `src/hud/` and `src/plugin/`. `test/` is grouped into core/runtime/tui/coordinator/script. SPEC Appendix A line citations follow the new module paths and the moved controller test; docs inline citations, name-field pins and wiring-audit pattern homes were retargeted. Verification: `bun run typecheck`, focused source-contract suites, full `bun run check`.
<!-- workstream:repo-reorg-code:end -->
<!-- workstream:post-audit-fixes-tui:start -->

### Follow-up (post-audit-fixes-tui) — review fixes from the full 2026-11-28 audit plus six parallel bug-hunt groups, landed 2026-11-28. Coordinator: fail closed when a merged tree drops `scripts.check`, prove `merge-done` landed before marking done, carry the gated verdict into stale-verdict recovery (a wake can no longer bypass verification), check every `shift 2` option's arity, refuse `--force` over submitted/done leases, validate the lease's branch ref, restore the live state snapshot before preflight, and treat a state-only merge lock with no live holder as clear. Source: the nested next-goal planner and arm-time planner now re-subscribe on a dropped stream instead of settling on partial text or polling forever; `clear()` drops a one-shot final-report directive after a terminal verdict; `spawnJudge`/`JUDGE_*` identifiers follow the evaluator naming declaration. CLI: a manually pinned dev/SHA ref now reports and keeps its channel; equal stable versions compare equal; tab roster counts failed tabs separately, filters to this cwd and preserves `--` prompt tokens. TUI: hidden workflow state is visible at every zoom level — inline `judge`/`compact` badges on the card, `work` and persistent `signals` rows in the dialog, a shared activity word across pill/card/dialog/history, an in-flight guard for late re-pulls, and other-session error notices no longer dropped. Tooling: `tsconfig.json` includes `script/`, `bunfig.toml` preloads the Solid transform so headless render repros work, and docs/spec citations and release pins match the merged tree. Verification: `bun run check` green (2846 pass, 0 fail, 38/38 wiring); focused coordinator, loop, updates, TUI and name-field suites green.
<!-- workstream:post-audit-fixes-tui:end -->
<!-- workstream:loop-planner-layering:start -->

### Follow-up (loop-planner-layering) — `/loop` now plans the next iteration with a loop-specific agent instead of the arm-time distiller's identity (2026-11-29). The nested planner is registered as `loop-planner` with a role prompt that leaves the per-generation `nextGoalInSession` contract authoritative; its completion reports are internal plumbing, and its context turns are not mistaken for worker turns. The shared evaluator report contract now permits a concrete `Next:` pointer on `met` instead of hard-coding `none`, and the loop continuation steer explicitly tells the worker that a folded `Next: none` is not a stop instruction. The fallback planner receives the achieved condition and the met verdict through `NextGoalRequest`, so a nested-planner failure no longer plans from a summary alone. Verification: focused evaluator-session, plugin, loop and core suites; full `bun run check`.
<!-- workstream:loop-planner-layering:end -->
<!-- workstream:agent-authored-intake:start -->

### Follow-up (agent-authored-intake) — the autonomy backlog is no longer human-authored only (2026-11-29). The loop's `propose` command accepts JSON candidates on stdin or harvests open `docs/improvement-backlog.json` items, renders them as ordinary checkbox lines with a compact `intake` key/severity/source marker, dedupes by stable key, and stays a dry run until `--apply` (12 per run by default, `--limit=0` for all, with the remaining count reported). Harvest elides long detail at a word boundary, refuses repos outside `allowedRepos`, aborts on backlog drift before writing, and fails loudly on a malformed ledger. Marker parsing strips provenance from the dispatched objective and keeps it through status rewrites, so a task's goal condition never carries bookkeeping. `selectNextTask` now ranks P1 before P2 before P3 before unranked before P4 with file order as the tie-break, so evidence-backed findings win over handwritten placeholders while the ledger's lowest-priority items never outrank a human line. The human review gate, budgets and kill switches are unchanged: agents propose work, the human still decides what lands. Verification: `bun run typecheck`, focused intake/backlog/CLI suites, full `bun run check`.
<!-- workstream:agent-authored-intake:end -->
<!-- workstream:loop-planner-prompt:start -->

### Follow-up (loop-planner-prompt) — the loop planner now lives under the goal owner, not the evaluator session, so its next-condition report folds directly into the owner and is never judged as a new goal turn; the event router suppresses loop-planner wakes alongside evaluator wakes. The planner's system prompt now explicitly forbids evaluator-style `Condition/Verdict/Reason/Next` reports and requires exactly one concrete, imperative next condition that advances the constant objective and is absent at HEAD. Verification: focused evaluator-session, plugin and internal-wake suites; full `bun run check`.
<!-- workstream:loop-planner-prompt:end -->
<!-- workstream:loop-v2-arm-retry:start -->

### Follow-up (loop-v2-arm-retry) — the post-commit arm tail no longer swallows the v2 kickoff when a wake owns the window (2026-11-29). `recoverPostArmContinuation` now parks the dispatch on the loop-recovery timer instead of returning early, and a single `armDispatched` flag prevents a second `goal-loop · arming vN` steer when several stale checks fire after the same commit. The retry waits only for a turn that is actually executing; a queued `awaitingExecution` steer (typically the wake's own "no new work" continuation) is superseded by the arm's kickoff, so the next iteration starts with its own condition rather than the wake's reason. Verification: focused loop suite and full `bun run check`.
<!-- workstream:loop-v2-arm-retry:end -->
<!-- workstream:reset-context-recap-handoff:start -->

### Follow-up (reset-context-recap-handoff) — `/reset-context` can now carry a real handoff (2026-11-29). The command takes an optional recap argument (the five-field STATE/DIAGNOSIS/MODEL/ACTION/NEXT contract loaded from `prompts/handoff/recap.md` into its description), capped at the same 10 lines / 600 chars as the `goal_reset_context` tool, and copies it into the one-shot cold checkpoint instead of an empty string. The no-argument path still installs an empty summary, and an oversized recap is refused before any mark or compact, so a retry cannot leave a stale reset pending. Verification: focused plugin `/reset-context` suite, `bun run typecheck`, full `bun run check`.
<!-- workstream:reset-context-recap-handoff:end -->
<!-- workstream:coordinator-wake-recovery:start -->

### Follow-up (coordinator-wake-recovery) — a missed merge wake no longer stalls a submitted lease (2026-11-29)
The standby watcher used to delete a parked record before sending the merge-turn wake and re-add it only when the message or steer failed. A wake that looked delivered but was ignored, lost to a finished turn or missed entirely left the submitted FIFO head with no record and no retry, so the lease could never land. Delivery now promotes the wait to a durable merge obligation (`goal/merge-obligation/v1/`) that keeps the session counted as active work, re-wakes the still-unmerged head after a quiet period and is retired only when the lease is no longer submitted. A recovery sweep reads the coordinator state itself and re-queues a submitted head that has no wait or obligation record, using only the session id registered on the lease by `coordinator identify`; a live merge lock or an already-executing owner defers the wake. `coordinator recover [--json]` exposes that sweep read-only with the exact `merge-next --wait --target <slug>` command. Acceptance: an unmerged head stays woken until its lease is done, a lost wake is re-queued without a manual re-park, and no path in the plugin or CLI runs `merge-next` or commits to dev on the agent's behalf. Verification: `bun run check`, plus focused coordinator wait, wake-recovery and plugin suites.
<!-- workstream:coordinator-wake-recovery:end -->
<!-- workstream:context-governance-threshold:start -->

### Follow-up (context-governance-threshold) — threshold compaction is on by default and missing usage can no longer bypass it (2026-11-29). `DEFAULTS.compactAtTokens` moves from `0` (opt-in) to `60000`; `0` remains the explicit opt-out through `OPENCODE_GOAL_COMPACT_AT_TOKENS`. `src/core/judging/context-size.ts` gains `estimateContextTokensWithFallback`: the threshold path keeps the newest assistant `input + cache.read + cache.write` when present, and after two usage-less assistant rows falls back to a bounded byte estimate of the post-compaction window (200 messages, 4 chars/token), so schema drift or a tokenless row cannot let context grow unbounded. The honest single-row post-landing window still returns `undefined` and is skipped; the loop-boundary path stays exact, so an unmeasurable context is never a miss. The config comment, `README.md` and `docs/config.html` carry the new default; `test/core/context-size.test.ts` and `test/runtime/compactor.test.ts` pin the fallback and the default. This supersedes Workstream T item 91's "compactAtTokens stays opt-in" note. ### Follow-up (compact-reused-sessions-only) — enabling the threshold by default exposed a latent over-broad trigger: `src/runtime/events.ts` called `compactor.maybeCompact(sessionID)` on every `session.execution.succeeded`, including one-shot subagent children whose only output is a captured summary report. A child session is gone after that report and is never reused, so compacting it is wasted work. The router now gates the threshold call on `await controller.hasRecord(sessionID)` — the durable discriminator whose contract is that a plain subagent has no goal record — so only reused goal-owning sessions compact; the loop-boundary path and `estimateContextTokens` are untouched. The async guard keeps the router's fail-safe error reporting. `test/runtime/controller.test.ts` pins that a parented child's terminal turn requests no compaction while the goal-owning session's turn still does.
<!-- workstream:context-governance-threshold:end -->
<!-- workstream:report-feed-wake-delivery:start -->

### Follow-up (report-feed-wake-delivery) — a captured session report now wakes its owner (2026-11-29). The feed was pull-only: `saveSessionReport` stored a worker's final text, but no wake reached a parent that was not already about to call `goal_msg_read`, so a report could sit unread until an unrelated nudge. `captureSessionReport` now awaits the context read, save and wake inside the event pump instead of a fire-and-forget `void` IIFE, and steers one `MESSAGE_WAKE_TEXT` prompt into the worker's owner after a successful save. Replays cannot loop: the wake is bounded by the same per-turn dedupe as the report (one wake per terminal-event identity), and is skipped for a root session (no distinct owner), a harness child (the host already wakes its owner) and a turn with no event identity. The dedup mark moved from before the save to after it, so a transient storage failure no longer suppresses the turn forever — a replay of the same terminal event can capture and wake. Regression tests pin the owner wake, the no-owner silence, the replay dedupe and the transient-failure retry. Verification: `bun run typecheck`, focused session-report and internal-wake suites, full `bun run check`.
<!-- workstream:report-feed-wake-delivery:end -->
<!-- workstream:drop-report-feed-wake:start -->

### Follow-up (drop-report-feed-wake) — `captureSessionReport` no longer steers `MESSAGE_WAKE_TEXT` into a captured child's owner (2026-11-29). OpenCode already folds a finished child's `<background-result kind="subagent">` into the parent's next request, so the extra steer duplicated that notification and surfaced as one "goal-loop: a new agent message arrived for you" line per subagent (once per plugin instance). Capture stays storage-only: the report is still saved, deduped per terminal-event id, and pullable through `goal_msg_read` / `goal_session_reports`; only the wake and its cross-instance claim are removed. Regression tests pin no wake for a parented child, across two plugin instances, for a root session, and after a transient-storage replay. Verification: scratch-pad repro before/after, focused session-report suite, full `bun run check`.
<!-- workstream:drop-report-feed-wake:end -->
<!-- workstream:full-codebase-optimization:start -->

### Follow-up (full-codebase-optimization) — three hot-path optimizations landed (2026-11-29). (1) `normalizeReason` now memoizes on the trimmed reason, so padded variants of the same recurring failure theme share one bounded entry instead of two; `memoizeBounded` exposes `size()`/`clear()` so the cache-key contract is testable. (2) `selectBacklogSuggestion` is async and reads the ledger through an injectable `BacklogReader` with the default on `node:fs/promises`, so the loop-advance fallback never blocks the event loop on the growing backlog file; the caller awaits it. (3) the status dialog's dossier memo depends only on the goal snapshot and samples `nowMs` untracked, so a 15s tick with an unchanged record no longer rebuilds the document, line split, outline and match counts. Selection semantics, backlog ranking and dossier bytes are unchanged; only repeat work is avoided. Verification: focused telemetry, backlog-reader and status-dialog suites plus full `bun run check`.
<!-- workstream:full-codebase-optimization:end -->
<!-- workstream:abstention-rearm:start -->

### Follow-up (abstention-rearm) — a judge-gate abstention can no longer strand a goal on `active` (2026-11-29). A finished turn whose last reply landed just after the gate's short settle window abstained with `no-fresh-evidence` (or `parent-active-no-summary`), and the controller deleted the pending marker and dropped the turn with no timer, no wake and no state change — the goal stayed `active` forever until a new user prompt arrived. The evidence abstentions now re-read the transcript on a short bounded timer (1.5s, at most four re-reads) and land the verdict once the report is present; `empty-condition` and `nested-headless` remain deliberate permanent abstentions. No turn, history, verdict or waiting state is mutated on the abstain path itself, and a new turn or a landed verdict clears the retry budget. `test/runtime/controller.test.ts` pins the re-judgment and the bound; reverting the branch leaves the goal `active`.
<!-- workstream:abstention-rearm:end -->
<!-- workstream:separate-goal-goal-loop:start -->

### Follow-up (separate-goal-goal-loop) — `/goal` and `/loop` now own separate files (2026-11-29). Command behavior moved into `src/plugin/goal/` and `src/plugin/goal-loop/`; `src/plugin/commands.ts` is a registration facade and `src/plugin/commands/shared.ts` holds the one shared arming kernel. Parsers moved into `src/core/parse/goal.ts` and `src/core/parse/loop.ts`, re-exported by the `src/core/parse.ts` facade, and the raw directive handler moved out of `src/plugin/host-hooks.ts` into the loop folder. Both commands still arm the same state machine, but a change to one command's behavior no longer edits the other's file. `test/command-separation.test.ts` pins the folder ownership and the no-cross-import rule. Verification: `bun run typecheck`, focused parser/plugin suites, full `bun run check`.
<!-- workstream:separate-goal-goal-loop:end -->
<!-- workstream:repo-folder-structure-human-readable:start -->
### Follow-up (repo-folder-structure-human-readable) — the test tree is now self-describing (2026-11-29). The 34 loose `test/*.test.ts` files moved into named topic folders: `core/`, `docs/`, `plugin/`, `release/`, `rubric/`, `runtime/`, `script/` and `spec/`. No test file sits at the root of `test/` any more. Relative imports, `import.meta.dir` depths and three `file.ts:N` citations in this file were retargeted; `STRUCTURE.md` was added as the plain-language tree map and linked from `README.md` and `AGENTS.md`. Loose files at the root of `src/` and root-level docs stay put because build scripts and gates pin those paths. Verification: `bun run typecheck`, full `bun run check` (2901 tests, 0 fail, docs freshness ok, invariant-sweep ok, spec-check ok, wiring-audit 38/38).
<!-- workstream:repo-folder-structure-human-readable:end -->
<!-- workstream:retire-goal-loop-command:start -->
### Follow-up (retire-goal-loop-command) — `/loop` is retired as a registered command; `/loop` is the only loop command (2026-11-29). `registerCommands` now registers `goal`, `loop` and `reset-context`; the loop handler, its folder, the `/loop-<N>` directive parser and every persisted loop field are unchanged. Command help and the HUD card name `/loop` instead of the retired command, and the wiring-audit command checks pin `/loop` rather than the retired name. Verification: `bun run typecheck`, focused plugin/TUI suites, full `bun run check` (38/38 wiring).
<!-- workstream:retire-goal-loop-command:end -->
<!-- workstream:hud-context-limit-from-model:start -->
### Follow-up (hud-context-limit-from-model) — the HUD context meter now reads against the model's real window (2026-11-29). The card and status dialog used `compactAtTokens` (default 60k) as the meter's denominator, so `~27k of 60k` compared the host's estimate to the plugin's own compact threshold rather than to the model's context window. `src/core/judging/context-size.ts` gains `inputWindow(limit)`, mirroring OpenCode v2's helper in `packages/core/src/session/compaction.ts`: `min(input, context)` when both are reported (a catalog `input > context` cannot be used in full), otherwise `input || context`. `src/plugin/setup.ts` resolves the session's selected model from `ctx.session.get` and the host catalog via `ctx.model.list`, then applies that rule; the value rides `GoalSnapshot.contextLimit` through the controller's best-effort figures and the `goal/get` RPC. The meter uses `contextLimit` as capacity and keeps `compactAtTokens` only as a fallback when the model window is unknown; compaction and the compact threshold are otherwise unchanged. Verification: focused context-size, rpc-handler and TUI context-render suites plus full `bun run check`.
<!-- workstream:hud-context-limit-from-model:end -->
<!-- workstream:remove-plugin-threshold-compaction:start -->
### Follow-up (remove-plugin-threshold-compaction) — the plugin no longer runs its own token-threshold compaction (2026-11-29). `compactAtTokens` (default 60000), its `OPENCODE_GOAL_COMPACT_AT_TOKENS` override, `AutoCompactor.maybeCompact`, the per-turn trigger in `src/runtime/events.ts`, `estimateContextTokensWithFallback` and the byte-fallback helpers are all removed, along with `GoalSnapshot.compactAtTokens` and the TUI's capacity fallback. The host's own `compaction.auto` / `compaction.buffer` owns context-window compaction; goal-loop only requests a compaction at a `/loop` iteration boundary (`compactAtBoundary`, `compactOnLoopIteration`), which is unchanged. The meter keeps its host-measured numerator (`contextSize`) and its model-window capacity (`contextLimit`); with no known window it paints only the bare `~N tokens` count. This supersedes the `context-governance-threshold` and `compact-reused-sessions-only` notes and item 91's "compactAtTokens stays opt-in". Verification: focused compactor, context-size, config-defaults, controller, TUI and docs suites plus full `bun run check`.
<!-- workstream:remove-plugin-threshold-compaction:end -->
<!-- workstream:drop-dead-controller-exports:start -->### Follow-up (drop-dead-controller-exports) — behavior-preserving cleanup: deleted `src/runtime/controller/rpc.ts` (a six-line `GoalController` re-export with zero importers) and the unused 11-constant re-export block in `src/runtime/controller/state.ts`; narrowed seven module-private exports in `src/core` to file-local visibility (`BoundedMemo`, `GoalCommand`, `GoalLoopDirective`, `ModelLimit`, `IdentifySpawn`, `identifyArgs`, dossier-attest `Verdict`). No runtime value or consumer import path changed; the deliberate compatibility re-export in `src/runtime/ports.ts` stays. Verification: `bun run typecheck`, full suite, `check:spec`, `check:wiring`, `check:dist`. <!-- workstream:drop-dead-controller-exports:end -->
<!-- workstream:legacy-loop-removal:start -->
### Follow-up (legacy-loop-removal) — the dead judge-driven `/loop` state machine is gone from `src/` (2026-11-29). Both admission paths (`src/plugin/goal-loop/command.ts`, `raw-directive.ts`) call `startQueueLoop`; the evaluator-driven loop had no live caller. Removed: `GoalController.loopAdvance` and its loop branches, `Evaluator.nextGoal`/`summarize`, the `nextGoal*`/`parseNextCondition`/`loopContinuation`/`loopReanchor` prompt contracts and `LOOP_PLANNER` agent, every `GoalRecord.loop*` field and its HUD/TUI/dossier consumers, the nested loop-planner child, the boundary-compaction API (`compactAtBoundary` and the re-anchor constants), and config `compactOnLoopIteration`/`maxLoopSummaryTokens`. `/goal` arming, the arm-time planner, the verdict/verifier path, `contextSize`/`contextLimit`, the `/goal` dossier, `maxLoops` and `NoticeKind: "loop"` are unchanged; `packages/loop/` is untouched. Workstream B items 11–18 rotated into `specs/archive/workstreams.md` verbatim. Verification: focused runtime/core/TUI/plugin suites plus full `bun run check`.
<!-- workstream:legacy-loop-removal:end -->
<!-- workstream:coordinator-detect-worktree-root:start -->
### Follow-up (coordinator-detect-worktree-root) — `resolveCommitPolicy` now detects coordinator state from `coordinatorRoot(repository)` instead of the repository root (2026-11-29). Inside a linked worktree the repository root is the `wt/<slug>` directory, whose `.term/coordinator/` is only a stale committed snapshot: detection silently failed, so the commit rule fell back to `direct` mode, losing `devBranch` and `worktreeDir`. The main checkout is the CLI's `find_main_root` and already holds the live config/state; `src/index.ts` anchors there too. `test/coordinator/git.test.ts` builds a linked worktree whose main checkout alone carries the coordinator markers and asserts `coordinator` mode with the configured branch and worktree directory; reverting the line makes the test fail with `direct` mode. Verification: focused git suite plus full `bun run check`.
<!-- workstream:coordinator-detect-worktree-root:end -->
<!-- workstream:doctor-json-tsv-framing:start -->
### Follow-up (doctor-json-tsv-framing) — `doctor --json` now frames each check with `jq --arg` and combines JSON-lines records with `jq -s` instead of splitting a TSV log (2026-11-29). A check message with a tab or a newline — for example an orphan merge lock's holder text — used to be truncated at the tab and split into a second check with `level: null` and `message: null`, so machine consumers could not trust the names, levels or failure count. Human-mode output is unchanged. `test/coordinator/coordinator.test.ts` injects a holder with both characters and pins one intact `merge-lock-orphan` check plus well-formed fields for every check; reverting the framing fails that test. Verification: focused coordinator suite, `bun run check:shell`, full `bun run check`.
<!-- workstream:doctor-json-tsv-framing:end -->
<!-- workstream:install-tmp-bun-leak-and-empty-home:start -->
### Follow-up (install-tmp-bun-leak-and-empty-home) — `install.sh` now cleans both temp files on interrupt and refuses to guess a bin directory when HOME is empty (2026-11-29). The bun shebang rewrite writes `$TMP.bun`, but the trap only removed `$TMP`; an interrupt between the sed redirect and the move stranded that file until the next reboot. The trap now owns both paths. With no `HOME` and no explicit `GOAL_LOOP_BIN_DIR`, the old default resolved to `/.local/bin` and the script tried to create it outside any user tree; it now fails with a clear message telling the caller to set one. Regression tests run the rewrite branch with a synthetic PATH and a fake `mv` that signals the installer, and assert the bin directory is left empty; a second test asserts the empty-HOME refusal. Reverting either fix fails its test. Verification: focused installer suite, `bun run check:shell`, full `bun run check`.
<!-- workstream:install-tmp-bun-leak-and-empty-home:end -->
<!-- workstream:docs-changelog-duplicate-footer:start -->
### Follow-up (docs-changelog-duplicate-footer) — the docs freshness gate now also asserts page structure: exactly one `<footer>` and no non-comment content after the closing `</html>` tag (2026-11-29). The changelog keeps its behavior-change log in comments after `</html>`, so a stray raw prose line there was served as visible text; it is now comment-wrapped, and the extra `</div>` after the footer is removed. `pageStructureVerdict` is a pure helper unit-tested for duplicate/missing footers, trailing prose, and allowed trailing comments, plus a spawn-based integration test; reverting either the HTML fix or the gate check fails. Verification: focused docs suites, `bun run check`.
<!-- workstream:docs-changelog-duplicate-footer:end -->
<!-- workstream:coordinator-bench-always-ok:start -->
### Follow-up (coordinator-bench-always-ok) — `script/diag/coordinator-bench.ts` now derives its `ok` flag from the exit statuses of the commands it timed and sets a non-zero process exit code when any command failed; previously it set `ok = true` unconditionally and always exited zero, so a benchmark whose coordinator binary was broken still reported green (2026-11-29). Integration tests stub the binary with a success stub, a failing stub and a signal-killed stub, asserting the reported statuses, `ok` flag and process code. Verification: `bun test test/script/coordinator-bench.test.ts`, `bun run check`.
<!-- workstream:coordinator-bench-always-ok:end -->
<!-- workstream:driver-token-count-partial:start -->
### Follow-up (driver-token-count-partial) — the driver's live token budget now counts all five UsageSnapshot categories (input, output, reasoning, cacheRead, cacheWrite) instead of only input+output; previously cache and reasoning tokens were ignored, so a task could exceed `maxTokens` while the live breach check still reported it under cap (2026-11-29). `extractResult` shares one `totalTokens` helper with the budget check, matching `format.ts`. Tests pin the full five-category sum and a record whose cache/reasoning tokens push it past the cap. Verification: focused driver suite, `bun run check`.
<!-- workstream:driver-token-count-partial:end -->
<!-- workstream:legacy-migration-drops-options:start -->
### Follow-up (legacy-migration-drops-options) — `goal-loop install` now rewrites a pre-rename plugin specifier in place instead of deleting the entry and appending a bare spec, so object-form entries keep their `options`; the bare `opencode-goalv2` name v1.1.0 wrote is also recognised as a migration rather than an existing install. A config carrying both a legacy and a current entry collapses to one (object form with options wins). Tests pin option/comment preservation, migration of the bare name, and idempotence after migration (2026-11-29). Verification: `bun test test/release/cli-installer.test.ts`, `bun run check`.
<!-- workstream:legacy-migration-drops-options:end -->
<!-- workstream:spec-anchors-inverted-region:start -->

### Follow-up (spec-anchors-inverted-region) — `script/diag/spec-anchors.ts` now reports inverted per-slug region markers and stops instead of validating an empty slice, and `appendAnchor` refuses slugs or marker pairs outside the writable region (with slug validation, matching `ensureAnchor`). A stray historical anchor with the same slug can no longer be overwritten. Tests pin out-of-region refusal, invalid/missing/inverted region rejection, and the inversion-only diagnostic (2026-11-29). Verification: `bun test test/spec/spec-anchors.test.ts`, `bun run check`.
<!-- workstream:spec-anchors-inverted-region:end -->
<!-- workstream:format-value-throws-on-nested-bigint:start -->

### Follow-up (format-value-throws-on-nested-bigint) — `src/core/errors/index.ts` `formatValue` now renders nested bigints with the same `n` suffix as a top-level bigint and falls back to safe text when `JSON.stringify` throws (circular structures, hostile `toJSON`) or `String` throws, honoring its never-throws contract. Tests pin nested bigint, circular, throwing `toJSON` and unprintable values (2026-11-29). Verification: `bun test test/core/core.test.ts`, `bun run check`.
<!-- workstream:format-value-throws-on-nested-bigint:end -->
<!-- workstream:branch-exists-matches-directory:start -->

### Follow-up (branch-exists-matches-directory) — `src/core/coordinator/git.ts` `branchExists` now requires the loose-ref probe to be a file, so a nested branch such as `refs/heads/a/b` no longer makes its parent directory look like branch `a`. Packed-refs detection is unchanged. Test pins the nested-branch case (2026-11-29). Verification: `bun test test/coordinator/git.test.ts`, `bun run check`.
<!-- workstream:branch-exists-matches-directory:end -->
<!-- workstream:format-wrap-lines-ignores-newlines:start -->

### Follow-up (format-wrap-lines-ignores-newlines) — `src/core/ui/format.ts` `wrapLines` now counts explicit newlines as forced rows, splits words on any whitespace run instead of only spaces, and clamps non-finite widths to the one-cell minimum so a corrupt width cannot silently collapse every comparison to one line. Existing single-space finite-width counts are unchanged. Tests pin newline, tab and NaN/Infinity width cases (2026-11-29). Verification: `bun test test/core/core.test.ts`, `bun run check`.
<!-- workstream:format-wrap-lines-ignores-newlines:end -->
<!-- workstream:dossier-short-sha-doc-drift:start -->

### Follow-up (dossier-short-sha-doc-drift) — `src/core/evidence/dossier.ts` `shortSha` now abbreviates only hex shas (8+ hex chars) to seven cells; non-hex labels print whole instead of being cut mid-name, matching its documented contract. Existing hex behavior is unchanged. Tests pin long/short non-hex labels and uppercase hex (2026-11-29). Verification: `bun test test/core/dossier.test.ts`, `bun run check`.
<!-- workstream:dossier-short-sha-doc-drift:end -->
<!-- workstream:outcome-telemetry-lower-median:start -->

### Follow-up (outcome-telemetry-lower-median) — `src/core/telemetry/outcome-telemetry.ts` now computes the true statistical median of time-to-green durations: for an even sample count it averages the two middle values instead of returning the upper one; odd samples and the empty case are unchanged. Tests pin the 2-, 3- and 4-duration cases (2026-11-29). Verification: `bun test test/runtime/outcome-telemetry.test.ts`, `bun run check`.
<!-- workstream:outcome-telemetry-lower-median:end -->
<!-- workstream:improvement-backlog-locale-tiebreak:start -->
### Follow-up (improvement-backlog-locale-tiebreak) — `src/core/telemetry/improvement-backlog.ts` `selectNextBacklogItem` now breaks final id ties by code-unit/byte order (`a.id < b.id ? -1 : a.id > b.id ? 1 : 0`) instead of `localeCompare`. ICU collation varies by locale and platform (e.g. lowercase "z" sorts before uppercase "Z" under en-US), which made planner selection non-reproducible across machines even though the documented order is a stable id order; byte order matches the sibling FIFO comparator in `coordinator-wait.ts`. Tests pin the "z"/"Z" tie in both input orders (2026-11-29). Verification: `bun test test/docs/improvement-backlog.test.ts`, `bun run check`.
<!-- workstream:improvement-backlog-locale-tiebreak:end -->
<!-- workstream:config-duplicate-explicit-verify-ids:start -->

### Follow-up (config-duplicate-explicit-verify-ids) — `src/core/foundation/config.ts` `parseVerifyChecks` now routes explicit check ids through the same collision guard as generated ids: an id already in use is suffixed (`same` -> `same-2`) instead of being pushed twice and silently dropped by `resolveVerifyChecks`' first-wins dedupe. The generated-id behavior is unchanged. Tests pin two explicit checks sharing an id, asserting both survive resolution (2026-11-29). Verification: `bun test test/core/config-defaults.test.ts`, `bun run check`.
<!-- workstream:config-duplicate-explicit-verify-ids:end -->
<!-- workstream:record-reason-explicit-undefined:start -->

### Follow-up (record-reason-explicit-undefined) — `src/runtime/controller/core.ts` `landVerdict` now assigns `record.reason` only when the verdict carries a reason and deletes the key otherwise, instead of setting it to `undefined` for an empty reason. Key-presence checks now agree with value checks on the in-memory record; snapshots were already stripping the undefined key. Tests pin that an achieved goal from a reasonless verdict has no own `reason` property (2026-11-29). Verification: `bun test test/runtime/controller.test.ts`, `bun run check`.
<!-- workstream:record-reason-explicit-undefined:end -->
<!-- workstream:hooks-evaluator-system-trim-failopen:start -->

### Follow-up (hooks-evaluator-system-trim-failopen) — `src/plugin/host-hooks.ts` now leaves the judge's system prefix untouched when no entry carries the evaluator identity marker, instead of splicing every entry away and sending the request with an empty `system` array. The normal third-party trim to the identity entry and the full-prefix opencode path are unchanged. Tests pin the no-marker shape against a copied fixture, so mutation of the passed array cannot mask the regression (2026-11-29). Verification: `bun test test/plugin/*.test.ts`, `bun run check`.
<!-- workstream:hooks-evaluator-system-trim-failopen:end -->
<!-- workstream:resolve-latest-ref-source-label:start -->

### Follow-up (resolve-latest-ref-source-label) — `bin/goal-loop.mjs` `resolveLatestRef` now sets the source label to `main manifest` when it falls back to `package.json` on main; previously it kept `latest release` from the failed release attempt and the status line falsely credited a Release. Tag and release labels are unchanged. The fallback test asserts the corrected source (2026-11-29). Verification: `bun test test/script/updates.test.ts`, `bun run check`.
<!-- workstream:resolve-latest-ref-source-label:end -->
<!-- workstream:hud-terminal-pill-turn-count:start -->

### Follow-up (hud-terminal-pill-turn-count) — `src/core/ui/hud.ts` `terminalPill` now formats its turn count with `currentTurnCount(goal)` instead of the raw `goal.turns`, matching the live pill. A restored/re-armed snapshot whose verdict trail leads its counter no longer shows a smaller number in the terminal acknowledgment than the live pill showed a moment earlier. Tests pin both pills agreeing at the trail-derived count (2026-11-29). Verification: `bun test test/spec/spec-intro-glyphs.test.ts`, `bun run check`.
<!-- workstream:hud-terminal-pill-turn-count:end -->
<!-- workstream:copy-flash-on-success:start -->
### Follow-up (copy-flash-on-success) — the status dialog's copy chords and the status card's copy button now flip the footer to "✓ copied" only when the clipboard write actually succeeds. `DialogStatusDeps.copy` returns a boolean, and `dialogStatusCommands` gates `flashCopied` on it; `src/tui/app.tsx` `copyToClipboard` returns the OSC52 result (false on refusal or throw), so a refused clipboard surfaces its own "copy unavailable" toast without also claiming success in the footer. Tests pin that a false copy attempts the write but never flashes (2026-11-30). Verification: `bun test test/tui/dialog-keys.test.ts`, `bun run check`.
<!-- workstream:copy-flash-on-success:end -->
<!-- workstream:agents-grouping-foreground-default:start -->

### Workstream (agents-grouping-foreground-default) — agent identity, prompts, host registration, the host-config reader and the opt-in foreground wrappers now live under `src/agents/`; every old path is a named re-export facade so existing imports, tests and SPEC refs keep working. `subagent.background` / `shell.background` keep stock v2 behavior unless the user explicitly sets `false`; only then do the `task`/`bash` wrappers wait for the child or force a foreground shell (2026-11-30). Verification: `bun test test/agents`, `bun run check`.
<!-- workstream:agents-grouping-foreground-default:end -->
<!-- workstream:agent-message-email-wake:start -->

### Follow-up (agent-message-email-wake) — an incoming goal-loop message now arrives as an email-like letter inside OpenCode's native steer-input box (2026-11-30). `formatMessageWake` in `src/core/prompts/mirror.ts` renders `From:`, `To:`, the body and a `— reply: goal_msg_send to <sender>` line; `deliverMessageWake` in `src/plugin/hooks/messaging.ts` peeks the recipient inbox, formats every non-ack message into one steer and, only after the host accepts that steer, drains exactly those delivered ids via `AgentMessaging.drainDelivered`. The receiving agent reads the body on the next turn with no `goal_msg_read` discovery call, and the delivered mail no longer reappears in the "N unread" context hint. The `ctx.session.prompt({ delivery: "steer" })` call, retry cap, owner fallback, wake-claim dedupe, probe behavior and inert acks are unchanged; `goal_msg_read` remains the manual fallback for mail that never woke a live session. No TUI component, config or host patch was added. Tests in `test/core/core.test.ts` pin the exact block and `test/plugin/*.test.ts` pins that the steer text carries the body, that the inbox is drained, that undelivered mail still shows the unread hint, and that the restart replay keeps the same format. Verification: `bun run check`.
<!-- workstream:agent-message-email-wake:end -->
<!-- workstream:agent-message-header-label:start -->

### Follow-up (agent-message-header-label) — an incoming agent-message wake now opens with the literal first line `[Agent Message]`, before `From:` (2026-11-30). OpenCode renders agent-to-agent wakes and user turns in the same native steer-input container; the leading label makes the provenance unambiguous at a glance. The rest of `formatMessageWake` is byte-for-byte unchanged: `From:`, `To:`, the body and `— reply: goal_msg_send to <sender>`; delivery still uses `ctx.session.prompt({ delivery: "steer" })`, drains only the delivered ids after the host accepts the steer, and leaves `goal_msg_read` as the manual fallback. Tests pin the first line and the unchanged remainder; the assertion is red on the tree before this change. Verification: `bun run check`.
<!-- workstream:agent-message-header-label:end -->
<!-- workstream:agent-message-role-clarity:start -->

### Follow-up (agent-message-role-clarity) — agent-message wakes now state their provenance in two places: a standing system rule on every worker session and a transport line in the steer itself (2026-11-30). `AGENT_MESSAGE_INTERPRETATION` in `src/core/prompts/mirror.ts` says a turn opening with `[Agent Message]` is an automated delivery whose body is peer information, not a user instruction or a reply to the last question, and directs any reply through `goal_msg_send` to the From id instead of the final answer; workstream `relayed-work-order-authority` adds the exception that a peer message explicitly saying it is a WORK ORDER relayed at the explicit request of the human user is a user-authorized work order the receiver may act on (lease, edit, commit, merge). `src/plugin/host-hooks.ts` installs it unconditionally in `event.system` for every worker request, before a wake can land — the host renders both `user` and `synthetic` messages as role `user` to the model, so no plugin API gives the wake a distinct role. `formatMessageWake` adds `Automated agent delivery — not from the user, not a reply to your last question.` after `To:`, answering the exact doubts that made a receiver ask whether the human pasted the text or whether it answered its own question. The `[Agent Message]` first line, body, reply line and steer delivery path are unchanged. Tests pin the rule's one-line shape and wording, its presence with and without a second parent, and the wake's transport line. Verification: `bun run check`.
<!-- workstream:agent-message-role-clarity:end -->
<!-- workstream:agent-message-wake-clean-format:start -->

### Follow-up (agent-message-wake-clean-format) — the agent-message steer returns to the clean email-like block: `[Agent Message]`, `From:`, `To:`, blank, body, blank, `— reply: goal_msg_send to <sender>` (2026-11-30). The `Automated agent delivery — not from the user, not a reply to your last question.` line added by agent-message-role-clarity is removed from `formatMessageWake` in `src/core/prompts/mirror.ts`; the `[Agent Message]` header and every other line are byte-for-byte unchanged. The removal is safe because `AGENT_MESSAGE_INTERPRETATION` already states the rule in every worker session's system prompt, before any wake lands — the wake needs only a one-line identity marker, as with OpenCode's delegated-task prefix. The interpretation constant and its host-hooks injection are untouched. Tests restore the exact clean-block assertion with the first-line pin and drop the steer transport-line assertion; the assertion is red on the tree before this change. Verification: `bun run check`.
<!-- workstream:agent-message-wake-clean-format:end -->
<!-- workstream:coordinator-merge-wake-gate:start -->

### Follow-up (coordinator-merge-wake-gate) — the coordinator gate now owns a one-shot merge-turn directive (2026-11-30). `mergeTurnWakeText` moves from `src/core/prompts/judge.ts` into the gate at `src/core/coordinator/coordinator-wait.ts` (the old prompt path stays as a re-export) and says "Merge now — no pre-checks": the resumed turn's first and only action is `coordinator merge-next --wait --target <slug>` from the main repo, with no branch/status pre-check, preamble Thought or spec re-read. `src/plugin/hooks/standby.ts` uses the gate-owned text for the steer, and `src/plugin/hooks/messaging.ts` passes a coordinator wake through verbatim instead of wrapping it as peer mail with a `goal_msg_send` reply line, so a re-read cannot restart orientation. `coordinator recover` help and human output carry the same merge-now wording. Four wiring-audit checks pin the one-shot directive, its consumer and its verbatim read path. Tests pin the directive in the gate suite and the delivered/read wake in the plugin suite. Verification: `bun run check`, `bun run test`.

### Follow-up (coordinator-merge-wake-gate, removed retired paths) — the old permissive landing prose in `src/agents/prompts/planner.ts` ("on that wake, run merge-next" beside "do not poll merge-status") is replaced by two hard branches: park immediately with `goal_standby` when not the merge head, or treat the wake as a command and hit `merge-next` as the first and only action, with no `git branch --show-current` or status re-read. The retired "drain the merge queue yourself" comment is deleted from `src/core/coordinator/coordinator-wait.ts`; a live `mergeLock` keeps `isMergeTurn` false, so the gate stays silent and the parked session never polls. Wiring-audit pins both the one-shot directive and the absence of those retired markers, and a gate test pins the busy-lock case. Verification: `bun run check`, `bun run test`.
<!-- workstream:coordinator-merge-wake-gate:end -->
<!-- workstream:single-evaluator-identity:start -->
### Follow-up (single-evaluator-identity) — one visible agent, `Evaluator`, both plans and judges (2026-11-30). The hidden arm-time planner registration and its id/title are removed; only `evaluator` is registered, visible, with a unified description. Planning is a generation kind, not an agent: it runs on the same Evaluator child and carries its contract in `planGoalRequest`. The plan generation is tagged with `PLAN_COMPLETION_KIND` (a completion kind, never an agent id) instead of `internalAgent: PLANNER_AGENT_ID`, so the wake guard no longer mistakes its completion for an evaluator wake and the owner's first `/goal` work turn still fires. `plannerChildren` is gone; one child set shapes both generations. `armPlanScope` and the worker ≠ judge boundary are unchanged. Tests pin the single registration, the non-agent marker, one child session, the kickoff wake and preserved scope. Verification: `bun run check`, `bun run test`.
<!-- workstream:single-evaluator-identity:end -->
<!-- workstream:fix-merge-wake-addressing:start -->### Follow-up (fix-merge-wake-addressing) — merge-turn wakes are addressed only to real `ses` session ids (2026-12-01). `parkStandby` stores the submitting `sessionID`, never a parent/room alias, and rejects non-`ses` session ids before shared kv is touched; recovery `mergeWakeAddress` reads `coordinator identify`'s `session` field (legacy `agent` only if it is itself a `ses` id) and drops non-`ses` values. `src/plugin/hooks/standby.ts` sends and steers `wake.sessionID`, removes invalid standby/obligation records, never falls back to a parent address, de-duplicates identical wake keys within a tick, and `src/plugin/hooks/messaging.ts` does not replay merge-turn wakes from durable mail as a second wake. Regression tests pin `ses` validation, no shared-kv poisoning, invalid-parent rejection, no duplicate standby+obligation wake, and no replay of merge wakes. Verification: `bun run typecheck`, per-package tests, `bun run check`.<!-- workstream:fix-merge-wake-addressing:end --><!-- workstream:auto-docs-on-merge:start --><!-- workstream:auto-docs-on-merge:end --><!-- workstream:clean-code-habits:start --><!-- workstream:clean-code-habits:end --><!-- workstream:feat-002-verify-indent:start -->FEAT-002 (`feat-002-verify-indent`): indentation-only cleanup in `src/runtime/controller/verify.ts`; no API/behavior change.<!-- workstream:feat-002-verify-indent:end --><!-- workstream:cleancode-hygiene:start --><!-- workstream:cleancode-hygiene:end --><!-- workstream:auto-merge-flow-src-test-docs-agents-md-spec-md:start --><!-- workstream:auto-merge-flow-src-test-docs-agents-md-spec-md:end --><!-- workstream:ignore-agents-tasks:start --><!-- workstream:ignore-agents-tasks:end --><!-- workstream:merge-wake-failed-checks:start --><!-- workstream:merge-wake-failed-checks:end --><!-- workstream:merge-done-abort-prefix-and-lock:start --><!-- workstream:merge-done-abort-prefix-and-lock:end --><!-- workstream:loop-stays-in-current-session:start --><!-- workstream:loop-stays-in-current-session:end --><!-- workstream:evaluator-cancel-converges:start -->### Follow-up (evaluator-cancel-converges) — cancelling the judge child no longer strands the goal on "checking" (2026-12-01). The verdict observer in `src/plugin/harness/index.ts` treated only `session.execution.succeeded`/`failed` as terminal for its own child; a user esc in the terminal's subagents view emits `session.execution.interrupted`, so the wait ignored it, re-subscribed on an open bus, and held `evaluating` forever (the pill read "goal checking" until restart). The observer now settles `session.execution.interrupted` and `session.deleted` with `EvaluationCancelledError` (`src/runtime/evaluator.ts`), the spawn retry passes a cancellation through instead of respawning a judge the user stopped, and `handleUnusableVerdict` (`src/runtime/controller/evaluation-failure.ts`) pauses the goal with `pauseCause: "user"`, releasing `evaluating` and clearing the persisted `pendingEvaluation` marker so a restart does not re-judge the cancelled turn. Trigger ordering and parking are unchanged: the judge still runs only after the parent turn streams idle, and the parent gets no continuation steer until a verdict lands. Pinned by `test/plugin/judge.test.ts`, `test/runtime/internal-wake.test.ts` and `test/runtime/controller-retry-failures.test.ts`; `docs/judge-flow.md` invariant 7 states the contract.<!-- workstream:evaluator-cancel-converges:end --><!-- workstream:merge-wake-idle-only:start -->### Follow-up (merge-wake-idle-only) — a merge-turn wake no longer lands in an actively merging session (2026-12-01). The standby watcher gated only on `GoalController.isExecuting`, which drops a turn 400ms after the last stream delta — the shape of a session blocked in its own `merge-next --wait` shell — so duplicate copies of the directive were steered in and surfaced after the merge returned. `src/plugin/hooks/standby.ts` now asks a new `isBusy` dep (raw `BackgroundTracker.busy`: live shells plus descendant subagents, wired in `src/plugin/setup.ts`) and wakes only when the session is idle; the standby, durable-obligation and recovery paths share that gate, and a failed activity read fails closed to silence for one tick. Pinned by `test/coordinator/coordinator-wake-recovery.test.ts`. The same lease folds the plugin logger in `src/plugin/setup.ts` into one level-dispatched writer (same tagged console output, including `debug`) so the touched file passes the changed-path hygiene check.<!-- workstream:merge-wake-idle-only:end --><!-- workstream:tab-new-inherit-session-model:start --><!-- workstream:tab-new-inherit-session-model:end --><!-- workstream:check-dist-symlinked-node-modules:start --><!-- workstream:check-dist-symlinked-node-modules:end --><!-- workstream:local-context-daemon:start --><!-- workstream:local-context-daemon:end --><!-- workstream:merge-wake-lock-calmdown:start -->### Follow-up (merge-wake-lock-calmdown) — a merge-turn wake no longer fires while a merge is actually in progress. `src/core/coordinator/coordinator-wait.ts` `readCoordinatorState` reports `mergeLock` when `state.json` records it OR when `merge-next` holds the on-disk merge lock under the coordinator data dir (`.merge-lock/holder`, legacy `.merge-lock-file`, matching `coordinator merge-status`); the CLI acquires that on-disk lock before mirroring `mergeLock`, so a transient null field no longer lets `isMergeTurn` steer a busy merging session with the annoying `goal-loop: it is your merge turn for lease ... merge-next ... first and only action` reminder. A recorded `mergeLock` wins; an absent/empty on-disk lock restores the wake. Pinned by `test/coordinator/coordinator-wait.test.ts`. Verification: `bun run typecheck`, `bun run check`.<!-- workstream:merge-wake-lock-calmdown:end --><!-- workstream:scaffold-wiring-clean-tree:start --><!-- workstream:scaffold-wiring-clean-tree:end --><!-- workstream:goal-review-hidden-failures-hygiene:start --><!-- workstream:goal-review-hidden-failures-hygiene:end --><!-- workstream:goal-review-findings:start --><!-- workstream:goal-review-findings:end --><!-- workstream:merge-wake-host-busy:start --><!-- workstream:merge-wake-host-busy:end --><!-- workstream:learning-log-repeats-history-lookup:start -->### Follow-up (learning-log-repeats-history-lookup) — `buildGoalTerminalLearningEntry` reads `record.history.at(-1)` once and reuses the last SHA for both the presence check and emitted `sha`; output is unchanged. Pinned by `test/runtime/learning-log.test.ts`.<!-- workstream:learning-log-repeats-history-lookup:end -->
<!-- workstream:merge-holder-field-sed-injection:start --><!-- workstream:merge-holder-field-sed-injection:end --><!-- workstream:queue-json-string-interpolation:start --><!-- workstream:queue-json-string-interpolation:end --><!-- workstream:planner-parent-handoff:start -->### Follow-up (planner-parent-handoff) — arm-time planning and verdict generations on the same goal owner no longer overlap: `src/plugin/host-child.ts` serializes `spawnHostChild` per owner session with the shared promise-chain helper, so a planner run cannot collect a judge run's text deltas or finish on its terminal event and hand the parent a verdict instead of a distilled condition; `test/plugin/planner.test.ts` pins that two concurrent runs on one child keep their own prompts and text. Verification: `bun run typecheck`, focused planner/judge/wake suites, full `bun run check` and `bun run test`.<!-- workstream:planner-parent-handoff:end --><!-- workstream:planner-failed-generation-fallback:start --><!-- workstream:planner-failed-generation-fallback:end --><!-- workstream:goal-always-plan-park:start --><!-- workstream:goal-always-plan-park:end --><!-- workstream:evaluator-not-during-planning:start --><!-- workstream:evaluator-not-during-planning:end --><!-- workstream:evaluator-scheduled-retry-split:start --><!-- workstream:evaluator-scheduled-retry-split:end --><!-- workstream:audit-cuts:start -->### Follow-up (audit-cuts) — phase 1 of the bloat audit cut plan: deleted `GOAL-REVIEW.md`, `docs/todo-comment-triage.md` and 35 of the 49 generated folder README indexes (hand-written `src/core/README.md`/`src/agents/README.md` kept; `STRUCTURE.md` mandate updated); deleted the absence-pinning tombstone tests and the vacuous one-shot-wake-single-path wiring check — then the merge advancement preserved gate (no test/gate file count shrink) required restoring the 14 counted test/gate README indexes and the three tombstone suites verbatim, offsetting the two legitimately deleted suites (goal-review, improvement-backlog) with a split todo-collect suite and a hand-written-README pin, so those restorations land with this lease; removed the dead `parkStandby` plumbing, its `ParkResult` type and `standbySlugFromSubmitOutput` (no production caller; recovery sweep and obligation re-wake kept, `CONTRIBUTING.md` and the coordinator-wait-wake/autopark prose corrected); deleted the improvement-backlog subsystem (`src/core/telemetry/improvement-backlog.ts`, planner-feed `dedupeCandidates`, `BacklogSuggestion` and its re-exports, its test; ledger archived to `specs/archive/improvement-backlog.json`). Steps 5-9 (facade codemod, coordinator surface prune, /loop admission merge, local-context split, spec/scaffold redesign) are deliberately untouched. Verification: `bun run typecheck`, focused touched-area suites and full `bun run check`.<!-- workstream:audit-cuts:end --><!-- workstream:preserved-count-source-only:start --><!-- workstream:preserved-count-source-only:end --><!-- workstream:prune-test-readme-indexes:start --><!-- workstream:prune-test-readme-indexes:end --><!-- workstream:dossier-attest-sha-dedupe-spelling:start --><!-- workstream:dossier-attest-sha-dedupe-spelling:end --><!-- workstream:work-loop-trigger:start -->### Follow-up (work-loop-trigger) — typing exactly `work` arms the work loop: `parseWorkTrigger` (`src/core/parse/work.ts`) exact-matches the typed word (trimmed, case-insensitive; `stop` disarms), and `handleWorkDirective` (`src/plugin/goal-loop/work-directive.ts`) rewrites the prompt in the host prompt hook to ensure a 1-minute idle-gated "Work Loop" host automation targets the session, call `goal_reset_context` with the bounded recap, and end the turn; each automation wake then runs one careful-agent cycle (`CARE_PROMPT`, kept in `src/core/parse/work.ts`) after the reset and repeats, while `stop` deletes the automation. Ordinary prompts containing the words and nested headless workers are untouched. Verification: `test/plugin/work-loop.test.ts`, `bun run typecheck`, full `bun run check`.<!-- workstream:work-loop-trigger:end --><!-- workstream:dialog-keys-doc-count:start -->### Follow-up (dialog-keys-doc-count) — the `dialogStatusCommands` doc in `src/core/ui/dialog-keys.ts` stated its command count self-contradictorily ("sixteen with both wired plus the view chord"), counting the `t` view chord twice. It now states the count once: ten core commands (pin, fold, copies, scroll ladder), sixteen with every wired extra (the four digit chords, `m`, `t`). `test/tui/dialog-keys.test.ts` pins both totals and the fully-wired bind order. Verification: focused dialog-keys suite, `bun run typecheck`, full `bun run check`.<!-- workstream:dialog-keys-doc-count:end --><!-- workstream:work-loop-no-wake-automation:start -->### Follow-up (work-loop-no-wake-automation) — the `work` trigger loop's 1-minute wake automation is removed: it fired while the session was still active, and its idle gate ("end the turn if active less than 1 minute ago") depended on the agent knowing how long it had been idle, which it cannot know. `handleWorkDirective` (`src/plugin/goal-loop/work-directive.ts`) now rewrites `work` to delete any legacy "Work Loop" automation, call `goal_reset_context` with `WORK_RECAP` (the careful-agent cycle distilled to fit the 600-char reset cap; the verbatim `CARE_PROMPT` export is deleted), and end the turn; the post-reset turn runs one cycle, and typing `work` again runs another. No automation wakes the session while it is active. `stop` still deletes any legacy automation. `WORK_WAKE_PROMPT` is deleted. Verification: `test/plugin/work-loop.test.ts`, `bun run typecheck`, full `bun run check`.<!-- workstream:work-loop-no-wake-automation:end --><!-- workstream:update-project-scope-fallback:start --><!-- workstream:update-project-scope-fallback:end --><!-- workstream:work-watcher-idle-loop:start -->### Follow-up (work-watcher-idle-loop) — the `work` loop now keeps going without retyping `work`, plugin-side: bare `work` arms `createWorkLoopWatcher` (`src/plugin/goal-loop/work-watcher.ts`, callbacks wired through `handleWorkDirective`/`host-hooks.ts`/`setup.ts`); bare `stop` disarms. The watcher's idle probe is standby's composition (controller executing flag + shared `hostSessionBusy` stamps + live shell/subagent tracker), so "idle" means completely idle — no execution, tool calls, or subagents. After 60s continuous complete idle it wakes the session once: a session-report captured since the last wake (event pump `onSessionReport`) re-runs the `work` trigger text (reset path, `workStartText`); no report sends `workRetryText`, which runs the cycle in the carried context with no reset. Failed sends retry next tick; activity restarts the idle clock. State is in-memory per plugin instance (a reload disarms until `work` is retyped). The recap WAKE line states this rule. Verification: `test/plugin/work-loop.test.ts` watcher suite, `bun run typecheck`, full `bun run check`.<!-- workstream:work-watcher-idle-loop:end --><!-- workstream:standby-tick-ignores-teardown:start --><!-- workstream:standby-tick-ignores-teardown:end --><!-- workstream:work-watcher-per-session-idle-clocks:start --><!-- workstream:work-watcher-per-session-idle-clocks:end --><!-- workstream:dialog-notice-stale-session:start --><!-- workstream:dialog-notice-stale-session:end --><!-- workstream:work-loop-wake-resume:start --><!-- workstream:work-loop-wake-resume:end --><!-- workstream:standby-tick-bounded-awaits:start --><!-- workstream:standby-tick-bounded-awaits:end --><!-- workstream:work-trigger-proactive:start --><!-- workstream:work-trigger-proactive:end --><!-- workstream:work-idle-timer-display:start -->### Follow-up (work-idle-timer-display) — the armed work loop is now visible on the jump row: `createWorkLoopWatcher.snapshot` (`src/plugin/goal-loop/work-watcher.ts`) exposes armed state, idle-start stamp and report flag; the new `work` RPC method (`src/runtime/rpc.ts`, handlers in `src/runtime/rpc-handlers.ts`, wired in `src/plugin/setup.ts` through a late-bound forwarder that adds the probe blocker) serves it as `WorkLoopSnapshot`; the TUI mount (`src/tui/mount.tsx`) polls it once a second and paints `workIdleText` (`src/core/ui/hud.ts`) — `work idle 0:37 / 1:00 · work|retry` while counting, `work · <blocker>` while blocked, `work armed` otherwise — appended to the goal pill row (its cells budgeted out of the pill label) or on the same row alone when no goal pill shows. A failed read keeps the last paint. Nothing armed paints nothing. Verification: `test/plugin/work-loop.test.ts` (snapshot + text), `test/core/rpc-handlers.test.ts` (work method fallbacks), `bun run typecheck`, full `bun run check`.<!-- workstream:work-idle-timer-display:end --><!-- workstream:sanitize-nested-tag-bound:start -->### Follow-up (sanitize-nested-tag-bound) — paired reasoning-tag removal in `src/core/ui/sanitize.ts` is now depth-aware: a stack records each completed opener span and overlapping spans merge before subtraction, so a block nested inside another ends at its own closer. Previously the non-greedy paired regex closed a nested block at the first closer and the stray-closer pass then dropped the visible text before it (`before <reasoning>outer <reasoning>inner</reasoning> tail</reasoning> after` read as `after`); it now reads as `before  after`. A balanced inner pair inside an unterminated outer block is removed whole, so the unterminated-opener pass owns the tail. Stray closers, unterminated openers and idempotence are unchanged. Pinned by `test/runtime/sanitize.test.ts`. Verification: focused sanitize suite, `bun run typecheck`, full `bun run check`.<!-- workstream:sanitize-nested-tag-bound:end --><!-- workstream:work-loop-persist-arm:start -->### Follow-up (work-loop-persist-arm) — the armed `work` loop now survives plugin reloads: `createWorkLoopWatcher` (`src/plugin/goal-loop/work-watcher.ts`) persists armed state to plugin storage (`work/v1/<sessionID>`: report flag, idle-since stamp, armed-at) with per-session chained writes, rehydrates its in-memory cache from storage on setup and at every tick (`hydrate`, wired in `src/plugin/setup.ts` with `storage: probe ? undefined : ctx.storage`), and claims a wake durably before sending it so a second instance ticking the same record cannot double-wake; a failed send rolls the claim back, and a send to a session that no longer exists disarms it instead of retrying forever. Root cause of the live failure: the arm was instance memory only, and the host reloads the plugin on project file changes — a work cycle ends by landing one, so the reload disposed the instance holding the arm before the idle timer could paint or the wake could fire. Probe mode stays memory-only. Verification: `test/plugin/work-loop.test.ts` (restart survival, durable stop, single cross-instance wake, failed-send rollback), `bun run typecheck`, full `bun run check`.<!-- workstream:work-loop-persist-arm:end --><!-- workstream:work-wake-lean-trigger:start -->### Follow-up (work-wake-lean-trigger) — the watcher's self-wake no longer repeats the one-time legacy-automation cleanup: `workStartText` (`src/plugin/goal-loop/work-directive.ts`) takes `legacyCleanup` (default true for the manual `work` arm, where a leftover "Work Loop" automation could still exist); the watcher passes `false`, so each self-wake is just the reset call plus an explicit stop — searching automation tools for a retired design every minute, forever, was churn in the hottest prompt in the system. The manual/retry/reset sequencing is otherwise unchanged ("stop there — do not start the cycle in this turn"), the recap's WAKE line now states the watcher re-triggers automatically after 1 minute idle (it previously read like the agent must type `work` again), and a nothing-safe cycle is bounded to a ≤3-line evidenced report ("never manufacture churn") instead of an unbounded essay each minute; recap re-trimmed to fit the 600-char reset cap (597). Verification: `test/plugin/work-loop.test.ts` (wake text has no legacy step, manual arm keeps it, recap cap + wording pins), `bun run typecheck`, full `bun run check`.<!-- workstream:work-wake-lean-trigger:end --><!-- workstream:coordinator-gnu-mv-portability:start --><!-- workstream:coordinator-gnu-mv-portability:end --><!-- workstream:docs-changelog-bare-prose-after-footer:start --><!-- workstream:docs-changelog-bare-prose-after-footer:end --><!-- workstream:intent-timers-and-activity-leak:start --><!-- workstream:intent-timers-and-activity-leak:end --><!-- workstream:coordinator-readme-merge-next-contract:start --><!-- workstream:coordinator-readme-merge-next-contract:end --><!-- workstream:verify-matrix-has-typed-scoped:start --><!-- workstream:verify-matrix-has-typed-scoped:end --><!-- workstream:invariant-sweep-narrow-scope:start --><!-- workstream:invariant-sweep-narrow-scope:end --><!-- workstream:host-child-orphan-sessions-fix:start --><!-- workstream:host-child-orphan-sessions-fix:end --><!-- workstream:keymap-empty-catch-blocks:start --><!-- workstream:keymap-empty-catch-blocks:end --><!-- workstream:mirror-remove-blocks-convergence:start --><!-- workstream:mirror-remove-blocks-convergence:end --><!-- workstream:e2e-poll-transient-retry:start --><!-- workstream:e2e-poll-transient-retry:end --><!-- workstream:e2e-os-free-port:start --><!-- workstream:e2e-os-free-port:end --><!-- workstream:e2e-signal-log-flush:start --><!-- workstream:e2e-signal-log-flush:end --><!-- workstream:session-maps-prune-on-delete:start -->session-maps-prune-on-delete: the event pump forgets its per-session report dedupe mark on `session.deleted` and notifies its wiring callback, which drops that session's entries from the background-report dedupe map and the pending message-wake retry map, so session-keyed maps no longer grow for the life of the plugin. Replay protection for sessions that still exist is unchanged. Pinned by `test/plugin/event-pump-prune.test.ts` (prune, keyed-by-session, throwing callback).<!-- workstream:session-maps-prune-on-delete:end --><!-- workstream:tui-activity-map-sweep:start -->### Follow-up (tui-activity-map-sweep) — an in-flight-only TUI activity entry whose session left the entries cache is swept on the tick: `pruneActivityMapToKnownSessions` (`src/tui/intent.ts`) drops activity keys absent from the known sessions, wired in the `src/tui/app.tsx` clock tick after terminal-entry expiry (`setActivity`). In-flight tools have no fade timer, so a dropped host terminal event stranded the entry and its pill icon for the life of the TUI; a session with no entries-cache entry can never paint an icon, so nothing paintable is lost and the next tool signal re-creates the entry. The sweep returns the same map reference when nothing is pruned. Pinned by `test/tui/intent-icons.test.ts`. Verification: focused intent-icons suite, `bun run typecheck`, full `bun run check`.<!-- workstream:tui-activity-map-sweep:end --><!-- workstream:dossier-attest-cr-normalize:start -->### Follow-up (dossier-attest-cr-normalize) — `parseAttestationAppendix` (`src/core/evidence/dossier-attest.ts`) now normalizes CRLF/CR line endings to LF before splitting, exactly like the sibling dossier parsers (`dossier-view`, `dossier-outline`). A CR-only sealed dossier was previously one unbroken line, so the `## Attestation` heading was never found and the file read back as `unsealed` instead of sealed; CRLF already parsed via the cell trims and now takes the same normalized path. Pinned by `test/core/dossier-attest.test.ts` (CRLF and CR-only fixtures deep-equal the LF parse). Verification: focused dossier-attest suite, `bun run typecheck`, full `bun run check`.<!-- workstream:dossier-attest-cr-normalize:end --><!-- workstream:deterministic-locale-tiebreaks:start -->### Follow-up (deterministic-locale-tiebreaks) — the equal-key tiebreaks in `sortedCounts` (`src/core/telemetry/outcome-telemetry.ts`) and `byNewest` (`src/runtime/session-reports.ts`) now use code-unit order (`<`/`>`) instead of `localeCompare`, mirroring `fifoHead` in `src/core/coordinator/coordinator-wait.ts`. ICU collation is locale-dependent (case, punctuation and accents rank differently per locale), so equal-count failure themes could order differently per machine, and equal-stamp session reports could order — and prune at the `saveSessionReport` cap — differently per machine. Pinned by `test/runtime/outcome-telemetry.test.ts` (equal-count `zebra failure` before `éclair failure`) and `test/runtime/session-reports.test.ts` (equal-stamp `ses_Z` before `ses_a`, and `ses_Z` survives the cap prune). Verification: focused session-reports + outcome-telemetry suites, `bun run typecheck`, full `bun run check`.<!-- workstream:deterministic-locale-tiebreaks:end --><!-- workstream:setup-maps-prune-on-delete:start -->### Follow-up (setup-maps-prune-on-delete) — the `onSessionDeleted` wiring callback in `src/plugin/setup.ts` now also drops `resetPending` and `resetTrimSessions` (the reset-context marks) and `workIdleBlockers` (the work-loop idle-probe blocker cache) for the deleted session, alongside the `seenBackgroundResults` and `pendingMessageWakes` entries it already pruned. All three maps are keyed by session in setup and their entries can never be consumed again once the session is gone, so they otherwise accumulate one entry per deleted session for the life of the plugin; a stale reset mark would also still install a cold checkpoint if the compaction hook ever ran for that id again. Pinned by `test/plugin/session-deleted-prune.test.ts` (deleted session's mark no longer installs a checkpoint and its trim mark no longer trims; deleting a different session leaves the mark intact). Verification: focused session-deleted-prune + event-pump-prune + reset suites, `bun run typecheck`, full `bun run check`.<!-- workstream:setup-maps-prune-on-delete:end --><!-- workstream:diag-summary-codeunit-tiebreak:start -->### Follow-up (diag-summary-codeunit-tiebreak) — the equal-count tiebreak in `tally` (`script/diag/diagnostics-summary.ts`) now uses code-unit order (`<`/`>`) instead of `localeCompare`, mirroring `sortedCounts` in `src/core/telemetry/outcome-telemetry.ts` and `byNewest` in `src/runtime/session-reports.ts`. ICU collation is locale-dependent (case ranks differently per locale), so equal-count kinds/signatures/conditions/reasons in the diagnostics report could order differently per machine; this was the last executable `localeCompare` sort in the tree. Pinned by `test/script/diagnostics-summary.test.ts` (equal-count `Zebra` before `apple`). Verification: focused diagnostics-summary suite, `bun run typecheck`, full `bun run check`.<!-- workstream:diag-summary-codeunit-tiebreak:end --><!-- workstream:loop-compact-zero-keep:start --><!-- workstream:loop-compact-zero-keep:end --><!-- workstream:harness-ctx-shadowing:start --><!-- workstream:harness-ctx-shadowing:end --><!-- workstream:loop-lock-timeout-unlink:start --><!-- workstream:loop-lock-timeout-unlink:end --><!-- workstream:store-load-live-tests-only:start -->### Follow-up (store-load-live-tests-only) — `GoalStore.loadLive(directory)` is deleted: its only callers were tests, and production restore (`src/runtime/controller/records.ts`) already reads `loadLiveAll()` and applies its own `sameDirectory` filter. The store tests now compose that same production path (the `liveIn` helper in `test/runtime/store.test.ts`; an inline filter in `test/runtime/session-directory.test.ts`), so the directory-filter and malformed-record pins cover the code production actually runs instead of a test-only seam that could drift. No behavior change. Verification: `bun run typecheck`, store + session-directory suites, full `bun run check`.<!-- workstream:store-load-live-tests-only:end --><!-- workstream:spec-auto-archive:start -->

### Follow-up (spec-auto-archive) — SPEC.md archiving is automatic, never manual (2026-12-06). Root cause of the recurring cap failure (2074/2070): `spec-anchors ensure` inserted a two-line empty anchor while merge-next's `docs-auto` inserted the same anchor inline at zero lines — one shared implementation now (`docs-auto` delegates to `spec-anchors.ensureAnchor`, region-scoped, inline), and `append` keeps single-line prose inline too.
When SPEC.md exceeds the 2,070-line cap pinned by `test/spec/spec-role-split.test.ts` (whose literal now also pins the script constant), `archiveOldestBlocks` moves the oldest non-empty per-slug blocks verbatim to `specs/archive/workstreams.md` — current lease protected, empty anchors skipped, nothing movable left leaves the gate failing loudly. It runs in `spec-anchors ensure`/`append`/`archive` locally and in docs-auto on the merged tree at merge-next, so rotation costs no agent turn; `check` reports over-cap with the fix named. Verification: `test/spec/spec-anchors.test.ts`, `test/coordinator/docs-auto.test.ts`, `test/spec/spec-role-split.test.ts`, full `bun run check`.
<!-- workstream:spec-auto-archive:end --><!-- workstream:local-context-live-socket-guard:start --><!-- workstream:local-context-live-socket-guard:end --><!-- workstream:changed-paths-best-effort-dead:start -->### Follow-up (changed-paths-best-effort-dead) — `collectChangedPaths` no longer takes a `bestEffort` option: the git runner already returns undefined on command failure, so the only throw left is an explicit unresolvable base, which must stay loud instead of silently emptying the change set. `collectChangeSetPaths` (change-risk) drops the option too; a non-git directory still collects no paths. Pinned in `test/core/changed-paths.test.ts`. Verification: `bun run typecheck`, changed-paths + change-risk suites, full `bun run check`.<!-- workstream:changed-paths-best-effort-dead:end --><!-- workstream:parallel-gate-dedupe:start -->### Follow-up (parallel-gate-dedupe) — parallel sessions stop paying for duplicate gates and submit waits. `merge-next` held the global merge lock across up to three full-suite runs per stale landing (rebased-tree check, standalone spec-check preflight, merged-tree gate). The rebased-tree check is gone: `--wait` auto-rebases, advances the branch ref, and the merged-tree gate — which includes the pipeline's own docs commits — is the only gate run and the authoritative verdict. The standalone spec-check preflight is skipped exactly when the resolved gate is `bun run check` and the repo's check script already chains `check:spec`, so the suite runs once under the lock; custom check commands keep the preflight. `submit` no longer waits out a live merge (up to 300s, then a hard failure): merge-next publishes its pre-merge state snapshot path under the lock dir, submit reads its claimed lease from that snapshot, and replays the full record over the reset state copy so the peer's restore union keeps it submitted — the same guarantee claim already relied on, now pinned by a submit-during-merge test asserting the complete record survives. Failed auto-rebased merges now print recovery that syncs the claimant worktree to the advanced branch. FIFO order, the merge lock, and dev-untouched-on-red are unchanged. Verification: focused coordinator suites (auto-protocol, lease-races gate-counting, merge-safety spec-counting + submit-during-merge), `bun run check`.<!-- workstream:parallel-gate-dedupe:end --><!-- workstream:coordinator-preserve-ignored-files:start --><!-- workstream:coordinator-preserve-ignored-files:end --><!-- workstream:workflow-coordinator-marker-guard:start -->### Follow-up (workflow-coordinator-marker-guard) — first-run scaffolding no longer seeds coordinator state into every git repository: `ensureGitRepoStartup` (`src/core/foundation/workflow.ts`) creates/fills the `.term/coordinator` layout plus `worktree/` only when the repo already carries a coordinator marker (`.term/coordinator/config.json`, `.term/coordinator/state.json`, or the vendored `packages/coordinator/bin/coordinator`). Previously the unconditional seed created the very files `detectCoordinator` keys on, so merely starting the plugin in a plain repo converted it into a coordinator repo and flipped its commit policy on later turns. Repos with a marker keep the old fill-gaps behavior (never overwritten); the `dev`-branch autocreate is unchanged. Pinned by `test/coordinator/bootstrap.test.ts` (plain repo gets no coordinator state; a marker appearing later fills gaps; the vendored-binary marker alone seeds).<!-- workstream:workflow-coordinator-marker-guard:end --><!-- workstream:release-checklist-stale:start --><!-- workstream:release-checklist-stale:end --><!-- workstream:hud-keymap-log-errors:start --><!-- workstream:hud-keymap-log-errors:end --><!-- workstream:tui-empty-catches-log:start --><!-- workstream:tui-empty-catches-log:end --><!-- workstream:tui-context-rows-wires-guard:start --><!-- workstream:tui-context-rows-wires-guard:end --><!-- workstream:tui-presentational-catches-log:start --><!-- workstream:tui-presentational-catches-log:end --><!-- workstream:tui-chrome-nav-log-errors:start --><!-- workstream:tui-chrome-nav-log-errors:end --><!-- workstream:dialog-chrome-log-errors:start --><!-- workstream:dialog-chrome-log-errors:end --><!-- workstream:dialog-body-log-errors:start --><!-- workstream:dialog-body-log-errors:end --><!-- workstream:notice-cache-log-errors:start --><!-- workstream:notice-cache-log-errors:end --><!-- workstream:rpc-pump-log-errors:start --><!-- workstream:rpc-pump-log-errors:end --><!-- workstream:store-load-log-errors:start --><!-- workstream:store-load-log-errors:end --><!-- workstream:rpc-get-log-errors:start --><!-- workstream:rpc-get-log-errors:end --><!-- workstream:work-wake-claim-log-errors:start --><!-- workstream:work-wake-claim-log-errors:end --><!-- workstream:session-get-log-errors:start --><!-- workstream:session-get-log-errors:end --><!-- workstream:close-closed-backlogs:start --><!-- workstream:close-closed-backlogs:end --><!-- workstream:planner-model-lookup-log-errors:start --><!-- workstream:planner-model-lookup-log-errors:end --><!-- workstream:host-child-remove-log-errors:start --><!-- workstream:host-child-remove-log-errors:end --><!-- workstream:judge-pin-behavioral-slice:start --><!-- workstream:judge-pin-behavioral-slice:end --><!-- workstream:local-context-daemon-insert-log-errors:start --><!-- workstream:local-context-daemon-insert-log-errors:end --><!-- workstream:merge-next-file-split:start --><!-- workstream:merge-next-file-split:end --><!-- workstream:queue-loop-tick-log-errors:start --><!-- workstream:queue-loop-tick-log-errors:end --><!-- workstream:standby-idle-probe-log-errors:start --><!-- workstream:standby-idle-probe-log-errors:end --><!-- workstream:backlog-closure-evidence:start --><!-- workstream:backlog-closure-evidence:end --><!-- workstream:host-busy-probe-log-errors:start --><!-- workstream:host-busy-probe-log-errors:end --><!-- workstream:background-parent-log-errors:start --><!-- workstream:background-parent-log-errors:end --><!-- workstream:backlog-harvest-apply:start --><!-- workstream:backlog-harvest-apply:end --><!-- workstream:live-records-scan-log-errors:start --><!-- workstream:live-records-scan-log-errors:end --><!-- workstream:session-reports-scan-log-errors:start --><!-- workstream:session-reports-scan-log-errors:end --><!-- workstream:checkin-busy-log-errors:start --><!-- workstream:checkin-busy-log-errors:end --><!-- workstream:advancement-ledger-log-errors:start --><!-- workstream:advancement-ledger-log-errors:end --><!-- workstream:learning-tail-read-log-errors:start --><!-- workstream:learning-tail-read-log-errors:end --><!-- workstream:learning-terminal-ids-log-errors:start --><!-- workstream:learning-terminal-ids-log-errors:end --><!-- workstream:host-config-log-errors:start --><!-- workstream:host-config-log-errors:end --><!-- workstream:queue-stop-log-errors:start --><!-- workstream:queue-stop-log-errors:end --><!-- workstream:coordinator-state-log-errors:start --><!-- workstream:coordinator-state-log-errors:end --><!-- workstream:failure-artifact-log-errors:start --><!-- workstream:failure-artifact-log-errors:end --><!-- workstream:tab-model-log-errors:start --><!-- workstream:tab-model-log-errors:end --><!-- workstream:foreground-wait-log-errors:start --><!-- workstream:foreground-wait-log-errors:end --><!-- workstream:mirror-read-log-errors:start --><!-- workstream:mirror-read-log-errors:end --><!-- workstream:file-log-write-log-errors:start --><!-- workstream:file-log-write-log-errors:end --><!-- workstream:host-config-parse-log-errors:start --><!-- workstream:host-config-parse-log-errors:end --><!-- workstream:shell-output-read-log-errors:start --><!-- workstream:shell-output-read-log-errors:end --><!-- workstream:local-context-config-log-errors:start --><!-- workstream:local-context-config-log-errors:end --><!-- workstream:notice-attention-log-errors:start --><!-- workstream:notice-attention-log-errors:end --><!-- workstream:workflow-unreadable-preserve:start --><!-- workstream:workflow-unreadable-preserve:end --><!-- workstream:local-context-readonly-log-errors:start --><!-- workstream:local-context-readonly-log-errors:end --><!-- workstream:local-context-redact-pattern-log-errors:start --><!-- workstream:local-context-redact-pattern-log-errors:end --><!-- workstream:local-context-ignore-read-log-errors:start --><!-- workstream:local-context-ignore-read-log-errors:end --><!-- workstream:local-context-cli-config-log-errors:start --><!-- workstream:local-context-cli-config-log-errors:end --><!-- workstream:coordinator-config-read-log-errors:start --><!-- workstream:coordinator-config-read-log-errors:end --><!-- workstream:maintenance-package-json-log-errors:start --><!-- workstream:maintenance-package-json-log-errors:end --><!-- workstream:loop-config-read-errors:start --><!-- workstream:loop-config-read-errors:end --><!-- workstream:loop-queue-read-errors:start --><!-- workstream:loop-queue-read-errors:end --><!-- workstream:learning-recent-read-log-errors:start --><!-- workstream:learning-recent-read-log-errors:end --><!-- workstream:todo-collect-read-log-errors:start --><!-- workstream:todo-collect-read-log-errors:end --><!-- workstream:local-context-watcher-error-log-errors:start --><!-- workstream:local-context-watcher-error-log-errors:end --><!-- workstream:workflow-gitignore-read-log-errors:start --><!-- workstream:workflow-gitignore-read-log-errors:end --><!-- workstream:coordinator-detect-config-log-errors:start --><!-- workstream:coordinator-detect-config-log-errors:end --><!-- workstream:changed-paths-status-log-errors:start --><!-- workstream:changed-paths-status-log-errors:end --><!-- workstream:learning-prompt-read-log-errors:start --><!-- workstream:learning-prompt-read-log-errors:end --><!-- workstream:event-detail-truncated-payload:start --><!-- workstream:event-detail-truncated-payload:end --><!-- workstream:foreground-stream-drop-log-errors:start --><!-- workstream:foreground-stream-drop-log-errors:end --><!-- workstream:loop-planner-log-errors:start --><!-- workstream:loop-planner-log-errors:end --><!-- workstream:loop-liveness-log-errors:start --><!-- workstream:loop-liveness-log-errors:end --><!-- workstream:refresh-then-storage-log-errors:start --><!-- workstream:refresh-then-storage-log-errors:end --><!-- workstream:rpc-pump-setup-log-errors:start --><!-- workstream:rpc-pump-setup-log-errors:end --><!-- workstream:tab-emit-log-errors:start --><!-- workstream:tab-emit-log-errors:end --><!-- workstream:ensure-pull-storage-fallback:start --><!-- workstream:ensure-pull-storage-fallback:end --><!-- workstream:storage-refresh-log-errors:start --><!-- workstream:storage-refresh-log-errors:end --><!-- workstream:work-prompt-batched-leases:start --><!-- workstream:work-prompt-batched-leases:end --><!-- workstream:fetch-work-log-errors:start --><!-- workstream:fetch-work-log-errors:end --><!-- workstream:work-nothing-safe-one-line:start --><!-- workstream:work-nothing-safe-one-line:end --><!-- workstream:cli-legacy-entry-recognition:start --><!-- workstream:cli-legacy-entry-recognition:end --><!-- workstream:local-context-watcher-rename-preference:start --><!-- workstream:local-context-watcher-rename-preference:end --><!-- workstream:merge-next-wait-visibility:start --><!-- workstream:merge-next-wait-visibility:end --><!-- workstream:harness-observer-stream-log-errors:start --><!-- workstream:harness-observer-stream-log-errors:end --><!-- workstream:watcher-stat-delete-classification-packages-local-context-test-watcher-stat-classification-test-ts:start --><!-- workstream:watcher-stat-delete-classification-packages-local-context-test-watcher-stat-classification-test-ts:end --><!-- workstream:workflow-presence-probes:start --><!-- workstream:workflow-presence-probes:end --><!-- workstream:detection-presence-probes:start --><!-- workstream:detection-presence-probes:end --><!-- workstream:merge-gate-presence-probes:start --><!-- workstream:merge-gate-presence-probes:end --><!-- workstream:local-context-presence-probes:start --><!-- workstream:local-context-presence-probes:end --><!-- workstream:installer-presence-probes:start --><!-- workstream:installer-presence-probes:end --><!-- workstream:gate-diag-presence-probes:start --><!-- workstream:gate-diag-presence-probes:end --><!-- workstream:src-presence-probes:start --><!-- workstream:src-presence-probes:end --><!-- workstream:met-verdict-no-retrigger:start -->### Follow-up (met-verdict-no-retrigger) — a judge `met` on a response-shaped condition is terminal on turn 1: the zero-tool downgrade in `src/runtime/controller/evaluation.ts` now goes through `conditionRequiresToolWork` (`src/runtime/controller/verdict.ts`), which counts `test` words only in suite contexts (pass/green/run/suite, add/write a test) instead of any bare `test`, and exempts conditions whose deliverable is the reply text itself (respond/reply/confirm…, write a reply…) unless a hard artifact (file, commit, merge, test suite) is also named. Live cause (ses_db3cd9…): "Respond with a short confirmation that this is a test message…" — the judge said met on turn 1, the gate downgraded over "test", and the goal burned a second turn plus a second judge generation to land the same met; now it achieves on the first met with no continuation steer, while "all tests pass"-class conditions still downgrade a zero-tool turn-1 met. Pinned by `test/runtime/controller-verdict-gate.test.ts`. Verification: focused gate suite, `bun run check`.<!-- workstream:met-verdict-no-retrigger:end --><!-- workstream:coordinator-shell-presence-probes:start --><!-- workstream:coordinator-shell-presence-probes:end --><!-- workstream:decompose-open-backlog-items:start --><!-- workstream:decompose-open-backlog-items:end --><!-- workstream:coordinator-git-status-failure-reads-clean:start --><!-- workstream:coordinator-git-status-failure-reads-clean:end --><!-- workstream:coordinator-worktree-dashd-decision-gates:start --><!-- workstream:coordinator-worktree-dashd-decision-gates:end --><!-- workstream:src-read-test-pins-migration:start --><!-- workstream:src-read-test-pins-migration:end --><!-- workstream:merge-next-extractions:start -->
### Follow-up (merge-next-extractions) — `do_merge_next` in `packages/coordinator/bin/merge-next.sh` is decomposed into named phases with no observable behavior change (2026-12-06). Argument parsing/target validation is `merge_next_parse_args` (flag locals declared by the caller, `--help` returns 2 after printing usage, error paths still exit 1); the FIFO guard is top-level `fifo_head` plus `merge_next_wait_for_fifo_head`; the in-lock preflight (lease re-read, stale-scratch pruning, main-clean, stale-base refusal/auto-rebase, drift guard, exempt-dirt stash) is `merge_next_preflight`; the trial-merge docs span (SPEC count probe, changelog fold, docs-auto, docs-watch) is `merge_next_docs_fold`; gate resolution/run plus the genuine-advancement comparison is `merge_next_gate`; the `--review` stop, re-verify, fast-forward and health pass is `merge_next_land` (called last); the bookkeeping union commit is `commit_merged_lease_bookkeeping`; and `release_merge_lock`/`fail` moved from nested closures to top-level helpers that resolve the shared locals through bash dynamic scoping, trap set and codes 143/130/129 unchanged. Every refusal message, exit code, and commit ordering is byte-identical to the inline code. Closes all eight `merge-next-*-extract` live backlog items. Verification: `bun test test/coordinator packages/coordinator/test` (315 pass), `bun run check`.<!-- workstream:merge-next-extractions:end --><!-- workstream:residual-src-read-test-pins:start --><!-- workstream:residual-src-read-test-pins:end --><!-- workstream:plugin-kept-pin-seams:start --><!-- workstream:plugin-kept-pin-seams:end --><!-- workstream:todo-classifier-templates:start --><!-- workstream:todo-classifier-templates:end --><!-- workstream:tui-refresh-app-helpers:start --><!-- workstream:tui-refresh-app-helpers:end --><!-- workstream:tui-mount-pins-behavioral:start --><!-- workstream:tui-mount-pins-behavioral:end --><!-- workstream:tui-error-surface-fault-injection:start --><!-- workstream:tui-error-surface-fault-injection:end --><!-- workstream:tui-error-surface-extraction:start --><!-- workstream:tui-error-surface-extraction:end --><!-- workstream:controller-facade-extraction:start --><!-- workstream:controller-facade-extraction:end --><!-- workstream:coordinator-fail-closed:start -->### Follow-up (coordinator-fail-closed) — coordinator merge phases fail closed on deleted load-bearing files and a failed state restore is never a clean release (2026-12-06). `committed_tree_has` distinguishes a branch that deleted `script/gate/spec-check.ts`, `script/gate/docs-watch.ts`, or `package.json` (present at the dev tip: refuse, dev untouched) from a repo that never carried it (non-repo fixtures still skip); the spec/docs-watch deletion guards run even without bun, and their `COORDINATOR_SKIP_*` switches remain the deliberate escape. `release_merge_lock` checks `restore_state_stash`: on failure it prints the recovery error, keeps the stash pointer and holder evidence, still releases the flock (no EXIT-trap deadlock), and returns non-zero — propagated by the `--review` and landed paths in `merge_next_land` and by `fail()`'s exit 1. `merge_lock_free` without flock falls back to holder liveness (live/non-stale holder or a lock dir inside the stale window reads held; dead/stale reads free) instead of reporting a live merge clear. The previously undocumented `COORDINATOR_SKIP_SPEC_WRITE` and `COORDINATOR_CHECK_CMD`/`CHECK_COMMAND` switches are documented in `packages/coordinator/README.md`. Pinned by `test/coordinator/coordinator-merge-safety.test.ts` (deleted spec-check/docs-watch/package.json, restore-failure-on-release, flock-less `merge_lock_free`) and `packages/coordinator/test/readme-merge-next.test.ts`. Verification: focused suites, `bun run check`.<!-- workstream:coordinator-fail-closed:end --><!-- workstream:tui-mount-pin-seams:start -->### Follow-up (tui-mount-pin-seams) — the mount's three source-text pins are behavioral seams (2026-12-06). `createHudView` now claims the composer-top slot itself (`context.ui.slot({append:"session.composer.top", render})` in `src/tui/mount.tsx`, removed from `app.tsx`); the breath timer gate and the mount-width disarm reset are `createBreathTimer` / `createMountWidthReset` factories in `src/tui/app-helpers.ts` (timer/cleanup injected, `createEffect` call sites unchanged in shape). The real-mount suites capture the `ui.slot` call and assert append + render identity; the factory units pin the breath tick/cleanup/rest posture and the width reset. Both suites drop their `readFileSync` pins and their `src-read-lint` allowlist entries (16 -> 14 inventoried). No behavior change; `dist/tui.js` rebuilt. Verification: focused TUI suites, `bun run check`.<!-- workstream:tui-mount-pin-seams:end --><!-- workstream:work-loop-wake-no-reset:start -->### Follow-up (work-loop-wake-no-reset) — a work-loop idle wake resets only after a genuine completion (2026-12-06). `extractSessionReportText` (`src/runtime/session-reports.ts`) stops at the newest user/synthetic message, so a stalled turn that produced no text no longer re-captures the previous turn's summary as its own report, and the event pump fires `onSessionReport` only for `session.execution.succeeded`, so a failed or interrupted turn never reads as a finished cycle. The watcher keeps both paths: a genuine report re-runs the `work` trigger text (`workStartText`, cold reset for the next cycle), while a stall sends the no-reset retry wake (`workRetryText`) that continues in the carried context. A prompt-free retry is not available: `session.synthetic` always records text and the provider rejects an empty message, so the retry nudge is the minimal unavoidable message. Pinned by `test/runtime/session-reports.test.ts`, `test/plugin/event-pump-prune.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:work-loop-wake-no-reset:end --><!-- workstream:live-repo-map:start --><!-- workstream:live-repo-map:end --><!-- workstream:coordinator-malformed-json-fail-closed:start --><!-- workstream:coordinator-malformed-json-fail-closed:end --><!-- workstream:residual-src-read-gate-sweep:start --><!-- workstream:residual-src-read-gate-sweep:end --><!-- workstream:merge-abort-lock-safety:start -->### Follow-up (merge-abort-lock-safety) — merge-abort can no longer destroy or overwrite a live merge's work (2026-12-06). It reads the recorded merge holder before discarding scratch branches and refuses when a running merge for the same slug owns one; previously the scratch worktree and branch were deleted under the gate. Clearing a stale merge lock now takes the state mutex like every other state mutation, so a concurrent claim/submit landing during the read-modify-write is not erased by the final mv. `change-risk` also classifies the canonical root-level `.changeset`/`.changesets` config as a CI/release surface (the old match required a leading path segment). Pinned by `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` (live-merge refusal; injected-write-sleep race) and `test/runtime/change-risk.test.ts`.<!-- workstream:merge-abort-lock-safety:end --><!-- workstream:stale-turn-guards:start -->### Follow-up (stale-turn-guards) — a new turn or a re-arm invalidates the previous turn's pending state (2026-12-06). The event router drops a session's pending stream-idle judge when `session.execution.started` arrives, so a timer armed by the previous execution can no longer fire inside the next one and judge it mid-turn (or steer a continuation into it). The work watcher's failed-wake rollback only restores the owed report/idle debt into the same state object it claimed: a stop or re-arm during the send used to receive the old debt and wake immediately with stale evidence, and a fresh report that landed during the send is no longer overwritten. Pinned by `test/runtime/internal-wake.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:stale-turn-guards:end --><!-- workstream:bloat-budget:start --><!-- workstream:bloat-budget:end --><!-- workstream:plugin-prompt-await-and-decoder:start -->### Follow-up (plugin-prompt-await-and-decoder) — the raw `/loop` early-return branches await the durable `onUserPrompt` commit (2026-12-06). The host awaits the prompt hook before admitting the prompt; the clear, over-limit and bare branches used to fire the resume commit without awaiting it, so admission could land first. The subprocess capture now decodes each pipe with its own streaming `TextDecoder`: stdout and stderr chunks interleave, and a shared decoder let one stream complete the other's split multi-byte sequence. Pinned by `test/plugin/loop-raw-queue-cutover.test.ts` (the handler does not settle until a gated `onUserPrompt` resolves) and the setup capture tests.<!-- workstream:plugin-prompt-await-and-decoder:end --><!-- workstream:changelog-note-cap:start --><!-- workstream:changelog-note-cap:end --><!-- workstream:changelog-archive:start --><!-- workstream:changelog-archive:end --><!-- workstream:stale-lease-doctor-warning:start -->### Follow-up (stale-lease-doctor-warning) — a claimed lease left by a dead session keeps its worktree forever, and nothing surfaced it: `coordinator doctor` now warns (never fails, never releases) when a claimed lease's last claim/heartbeat/submit activity is older than 24h, naming the exact `coordinator release <slug>` and `coordinator claim <slug> --agent <you> --paths <scope> --force` recovery commands so a live session is never reaped by the tool; a fresh claim reports `claimed-lease-fresh`. Verification: `bun test test/coordinator/coordinator.test.ts`, `bun run check`.<!-- workstream:stale-lease-doctor-warning:end --><!-- workstream:src-read-pin-residuals:start -->### Follow-up (src-read-pin-residuals) — the last two source-text pin suites are migrated. `test/plugin/judge.test.ts` now reads only `opencode.json.example`: the parentless-child type contract is a compile-time `@ts-expect-error` assertion plus a falsy-parent behavioral test in `test/plugin/planner.test.ts` (an empty parent id is forwarded, never dropped by a truthiness spread), and the retired wake-guard absence moved to the wiring audit. `test/plugin/goal-trigger-layer-cleanup.test.ts` is docs-only: the dead harness dispatch fallback and the retired wake-guard vocabulary are now `wiring-audit` checks `harness-dispatch-single-owner` / `retired-wake-guard-absent`, pinned in `test/script/wiring-audit-residual.test.ts`. The src-read inventory drops 9 -> 7; only `test/plugin/command-separation.test.ts`'s structural import graph remains as a kept pin. Verification: focused pin/planner/lint/wiring suites, `bun run typecheck`, `bun run check`.<!-- workstream:src-read-pin-residuals:end --><!-- workstream:codequality-gate:start --><!-- workstream:codequality-gate:end --><!-- workstream:split-template-literal-lines:start --><!-- workstream:split-template-literal-lines:end --><!-- workstream:auto-bootstrap-blueprint:start --><!-- workstream:auto-bootstrap-blueprint:end --><!-- workstream:stale-pickup:start --><!-- workstream:stale-pickup:end --><!-- workstream:ship-cleancode-skill:start --><!-- workstream:ship-cleancode-skill:end --><!-- workstream:work-recap-polish:start --><!-- workstream:work-recap-polish:end --><!-- workstream:boundaries-import-graph-test:start -->### Follow-up (boundaries-import-graph-test) — the ADR boundary rule is enforced by a real import-graph check (2026-12-07). `script/check-boundaries.mjs` (node, no dependencies) walks `src/**`, strips comments, and fails on an unclassified new subtree or loose file, a value import against `core < runtime/agents < plugin/tui`, any plugin<->tui or runtime<->agents import, an upward type-only import targeting anything but `src/runtime/ports` or `src/runtime/messaging`, and a stale inventoried facade exception. The four documented core->agents thin facades (`judging/evaluator-agent`, `judging/planner`, `prompts/evaluator`, `prompts/planner`) are the only value exceptions, and the suite pins them to re-export the agents implementation's own values. The one real violation the graph exposed — `src/plugin/goal-loop/bare.ts` importing `userFacingError` from `src/tui/error.ts` — is fixed by moving the implementation to `src/core/errors/user-facing.ts` with `src/tui/error.ts` as a re-export facade; user-visible error text is unchanged and `dist/tui.js` is rebuilt. Enforcement rides the test suite (`test/script/check-boundaries.test.ts`, real-tree pass plus mutation fixtures) and `bun run check:boundaries` standalone; it is deliberately not chained into `bun run check`, which would run the suite twice. Verification: `bun test test/script/check-boundaries.test.ts`, `bun run check:boundaries`, `bun run check`.<!-- workstream:boundaries-import-graph-test:end --><!-- workstream:work-wake-stale-host-busy:start -->### Follow-up (work-wake-stale-host-busy) — the work-loop wake no longer stalls on a stale host busy stamp (2026-12-07). A reset turn ended by a compaction abort never stamps host `idle`, so `busy > idle` blocked the watcher's idle probe forever and no retry wake fired after the cycle landed. `hostSessionBusy` (`src/plugin/hooks/standby.ts`) gains an opt-in stale bound (`staleAfterMs`/`nowMs`) that discounts a busy stamp older than the bound; only the work watcher passes it (`WORK_IDLE_MS`, composed in `src/plugin/setup.ts`), because it also holds the controller-executing and background-tracker probes that catch live executions. The standby watcher omits the bound: a session blocked in a long `merge-next --wait` shell is legitimately old-stamped and the host stamp is the only signal it is still executing. Pinned by `test/plugin/standby-host-busy.test.ts`.<!-- workstream:work-wake-stale-host-busy:end --><!-- workstream:standby-wake-mailbox-drain:start -->### Follow-up (standby-wake-mailbox-drain) — a delivered merge wake drains its mailbox copies (2026-12-07). The standby watcher sends the wake through the durable agent mailbox and then prompts, but never drained the stored copy, so the stale directive resurfaced ahead of the next peer letter and obligation re-wakes accumulated copies until the inbox cap evicted real mail. After a successful prompt the watcher now drains every copy of that lease's wake text (refused-retry and pre-fix copies included; peer mail and other leases keep their ids), best-effort: a failed drain warns but never re-prompts. A refused prompt still keeps its copy as the manual-read fallback. Same subsystem, logging last: a host-busy block in the standby idle probe now warns once per block run instead of suppressing wakes silently, and the work watcher's idle-probe failure log dedupes per unchanged failure run. Pinned by `test/coordinator/coordinator-wake-recovery.test.ts`, `test/plugin/standby-host-busy.test.ts`, and `test/plugin/work-loop.test.ts`.<!-- workstream:standby-wake-mailbox-drain:end --><!-- workstream:work-wake-busy-guard:start -->### Follow-up (work-wake-busy-guard) — the work-loop wake never fires into a busy session again (2026-12-07). Root cause (ses_db253…, retry wakes at 06:03:54Z/06:04:53Z into continuously streaming steps): `controller.isExecuting` is not "execution in flight" — the stream-idle judge trigger deletes `running` 400ms after the last delta/tool call and nothing re-adds it within the same execution, so between tool calls a live turn reads idle; the background tracker only sees shells/subagents (0 between calls); and the work watcher's age-based stale bound (`staleAfterMs: WORK_IDLE_MS`, work-wake-stale-host-busy) discarded the host busy>idle stamp — the only whole-execution, reload-proof signal — after 60s. Any execution older than ~2 minutes with tool gaps therefore read "completely idle" and woke every minute. Fix: `BackgroundTracker` gains terminal-event-fed `executionInFlight`/`lastExecutionEndedAt` (runtime/background.ts, clock injected from setup); `hostSessionBusy` gains opt-in `endedAfterMs` (plugin/hooks/standby.ts) discounting a busy stamp only when this instance observed that execution's terminal event at/after the stamp — the compaction-abort residue case — never on age alone (the stale bound stays available and pinned, but the work watcher no longer passes it); the work probe in plugin/setup.ts checks `executionInFlight`, then the observed-end-discounted host stamp, then shells/subagents. A live execution whose start predates a plugin reload still blocks on the undiscounted host stamp (fail-safe stall over a false wake); an abort with no terminal event likewise stalls rather than wakes mid-turn. Pinned by test/plugin/work-wake-busy.test.ts. Verification: focused suite, `bun run check`.<!-- workstream:work-wake-busy-guard:end --><!-- workstream:coordinator-state-shape-trace:start -->### Follow-up (coordinator-state-shape-trace) — shape-invalid coordinator state leaves a trace (2026-12-07). `readCoordinatorState` (`src/core/coordinator/coordinator-wait.ts`) reported unreadable and malformed-JSON state files through `onError` but folded parsed JSON with the wrong shape — a non-object root or a non-object `leases` — silently to "no turn yet", so a parked session read "not your turn" on every tick with no trace. Both shape failures now report an "invalid shape" error through the same fenced hook (a throwing hook still cannot break the read), still fail closed, and a missing file stays silent. Pinned by `test/coordinator/coordinator-wait.test.ts`.<!-- workstream:coordinator-state-shape-trace:end --><!-- workstream:mirror-shape-trace:start -->### Follow-up (mirror-shape-trace) — shape-invalid and session-mismatched mirror records leave a trace (2026-12-07). `createGoalMirror.read` (`src/core/judging/mirror.ts`) warned once per distinct failure for unreadable/malformed-JSON mirror files but folded two corrupt cases silently to "no goal": parsed JSON whose snapshot shape is invalid, and a well-shaped record whose `sessionID` disagrees with the requested session. Both now warn through the same once-per-distinct-failure dedupe (re-armed by a successful read), still returning undefined. A foreign-directory record stays silently dropped — that is intake scoping with the same posture as the `changed` path, not corruption. Pinned by `test/tui/mirror.test.ts`.<!-- workstream:mirror-shape-trace:end --><!-- workstream:storage-shape-trace:start -->### Follow-up (storage-shape-trace) — shape-invalid plugin-storage records leave a trace, and a corrupt work record no longer disarms a live arm (2026-12-07). `GoalStore` (`src/runtime/store.ts`) folded a present-but-malformed record silently to "no such goal" in `load`, and silently skipped malformed entries in `loadLiveAll`/`pruneAllDirectories` (where a corrupt live record also escaped pruning forever); all three now report through the existing fenced `onError` hook once per session (fixed signature, cleared by a valid or missing record — reads run on RPC/tick cadence, so an un-deduped report would spam), while a missing record stays silent. In `createWorkLoopWatcher.hydrate` (`src/plugin/goal-loop/work-watcher.ts`) a present-but-corrupt `work/v1/` record was skipped and the deletion sweep then removed the in-memory arm — corruption read as a deliberate `stop`. The invalid record now warns once per session and the sweep is skipped for that hydrate (a clean scan still proves disarm and re-arms the report; `arm` also clears it). Still fails closed everywhere else: malformed goal records stay skipped, live arms stay in memory only. Pinned by `test/runtime/store.test.ts` and `test/plugin/work-loop.test.ts`.<!-- workstream:storage-shape-trace:end --><!-- workstream:config-shape-trace:start -->### Follow-up (config-shape-trace) — shape-invalid config roots leave a trace (2026-12-07). Four readers already traced unreadable/malformed-JSON configs through their fenced `onError`/`notes` channels but folded parseable JSON with a non-object root (array/scalar/null) silently to defaults: `parseJsonc` (`src/agents/config.ts`, an explicit `background: false` in a non-object host config read as unset), `loadConfig` (`packages/local-context/src/config.ts`, `watchRoots`/`redactPatterns` vanished), `detectCoordinator` (`src/core/coordinator/git.ts`, defaults `dev`/`worktree` with no trace — only `null` previously threw into the traced catch by accident), and `coordinatorDevBranch` (`src/core/foundation/workflow.ts`, silently created the default `dev` branch). Each now reports an "invalid shape" error through its existing channel (a throwing hook stays fenced; missing/ENOENT/ENOTDIR stays silent; field-level invalidity keeps its documented posture). Pinned by `test/agents/config.test.ts`, `packages/local-context/test/config-errors.test.ts`, `test/coordinator/git.test.ts`, and `test/coordinator/bootstrap.test.ts`.<!-- workstream:config-shape-trace:end --><!-- workstream:package-json-shape-trace:start -->### Follow-up (package-json-shape-trace) — shape-invalid package.json files leave a trace and are never rewritten (2026-12-07). The maintenance scaffold's package readers (`src/core/foundation/workflow.ts`) traced unreadable/malformed `package.json` files in `notes` but folded parseable JSON with a non-object root (array/scalar/null) silently to "no scripts" — only null previously traced, by accident through a TypeError on `parsed.scripts` — and a non-object `scripts` field (string/array/null) fell through to `insertScriptEntry`, which appended a second `scripts` key and shadowed the user's field in the rewritten file. `ensurePackageCheckScript` now throws an "invalid shape" error for both cases into its existing traced-failure path (the file is left unchanged; a missing package.json stays silent), the post-write verify parse shape-guards before reading `scripts`, and `packageCheckScript` shape-guards the same way and reads as "no check" (the traced failure from the same scaffold run surfaces it once). Pinned by `test/core/maintenance-scaffold.test.ts`.<!-- workstream:package-json-shape-trace:end --><!-- workstream:loop-queue-shape-validate:start --><!-- workstream:loop-queue-shape-validate:end --><!-- workstream:loop-opencode-shape-validate:start --><!-- workstream:loop-opencode-shape-validate:end --><!-- workstream:learning-journal-shape-trace:start --><!-- workstream:learning-journal-shape-trace:end --><!-- workstream:mcp-request-shape-validate:start --><!-- workstream:mcp-request-shape-validate:end --><!-- workstream:gate-config-shape-validate:start --><!-- workstream:gate-config-shape-validate:end --><!-- workstream:storage-log-shape-trace:start --><!-- workstream:storage-log-shape-trace:end --><!-- workstream:config-field-shape-trace:start --><!-- workstream:config-field-shape-trace:end --><!-- workstream:core-config-state-shape-trace:start --><!-- workstream:core-config-state-shape-trace:end --><!-- workstream:diag-gate-shape-trace:start --><!-- workstream:diag-gate-shape-trace:end --><!-- workstream:prefs-mcp-shape-trace:start --><!-- workstream:prefs-mcp-shape-trace:end --><!-- workstream:cli-args-shape-validate:start --><!-- workstream:cli-args-shape-validate:end --><!-- workstream:root-cli-args-shape-validate:start --><!-- workstream:root-cli-args-shape-validate:end --><!-- workstream:script-argv-shape-validate:start -->### Follow-up (script-argv-shape-validate) — script/diag and script/gate argv fails loud instead of defaulting or writing with a bogus slug (2026-12-07). docs-auto rejects extra/flag-like/invalid slugs before any write (`-h`/`--help` alone exits 0); version-pins/spec-check/backlog-harvest/clear-caches allow only their documented flag or none; tui-load-check requires exactly one non-flag path; spec-anchors validates per-command arity before reading SPEC.md (`--help` exits 0, other usage errors exit 2 on stderr); coordinator-bench gains an allowlist parse loop (space form only, `--leases=5` and flag-like values are usage exit 2, bench-fail stays 1); codequality/bloat-budget/docs-watch reject extra positionals (usage 2, over-cap stays 1); check-boundaries rejects extra/flag-like argv through its documented exit-1 fail path. Env outliers: `OPENCODE_GOAL_MIRROR` now disables on both sides for every canonical false spelling via the shared `mirrorEnabledForEnv` predicate in `src/core/judging/mirror.ts` (garbage/empty/unset stay enabled), and garbage `OPENCODE_GOAL_PROBE`/`OPENCODE_GOAL_MIRROR` values warn and fall back (probe stays off, mirror stays on) instead of passing silently. Pinned by `test/script/script-argv.test.ts`, `test/tui/mirror.test.ts`, and `test/plugin/setup.test.ts`. Verification: `bun run typecheck`, focused script/mirror/setup suites, full `bun run check`.<!-- workstream:script-argv-shape-validate:end --><!-- workstream:script-argv-residual-validate:start --><!-- workstream:script-argv-residual-validate:end --><!-- workstream:script-argv-last-mile:start --><!-- workstream:script-argv-last-mile:end --><!-- workstream:coordinator-dispatcher-argv:start --><!-- workstream:coordinator-dispatcher-argv:end --><!-- workstream:package-cli-dup-help-argv:start --><!-- workstream:package-cli-dup-help-argv:end --><!-- workstream:entrypoint-shell-argv-validation:start -->### Follow-up (entrypoint-shell-argv-validation) — shell entrypoints validate argv/env before side effects or fallbacks (2026-12-07). `install.sh` installed the binary unconditionally and only then forwarded argv to `goal-loop install`, so a typo'd flag (`--bogus`, `--global --project`, a positional) left a partial install before failing, `--help` installed first and printed CLI usage, and `GOAL_LOOP_NO_RUN=yes|true|garbage` (anything but exact `1`) silently ran the install and edited the OpenCode config. It now validates first: sole `-h`/`--help` prints installer usage exit 0; the forwarded flags are allowlisted to `goal-loop install`'s own (`--global`/`--project` mutex, `--dry-run`), everything else dies exit 1 before mkdir/download; `GOAL_LOOP_NO_RUN` parses the canonical bool spellings (`1|true|yes|on` / `0|false|no|off`, case-insensitive) and errors on garbage. Duplicate booleans stay accepted, mirroring the CLI. Same pattern in the coordinator shell: `merge-next --target ""` and an empty positional fell through to the caller's-lease fallback (exit 0 "no submitted tasks") where `--target=` already failed loud — both now exit 1 at parse; a non-numeric `COORDINATOR_WAIT_FOR_TURN_TIMEOUT` warns once and uses 300 instead of resetting silently; `advancement-checklist` required its `green` argument in usage but defaulted a missing one to `no` and let flag-like refs/slug through to swallowed git calls — missing/empty `green` and dash-leading old/new/slug now exit 2 like the existing flag-like repo check. Pinned by `test/release/cli-installer.test.ts`, `test/coordinator/coordinator-cli-args.test.ts`, and `packages/coordinator/test/advancement-checklist.test.ts`. Verification: fresh-tmp before/after probes per item, `bash -n`, focused suites, hygiene 0 errors, full `bun run check`.<!-- workstream:entrypoint-shell-argv-validation:end --><!-- workstream:core-unknown-not-definitive:start -->### Follow-up (core-unknown-not-definitive) — core probes/readers no longer fold unknown or empty inputs into definitive answers (2026-12-07). `gitCatFileProbe` (`src/core/evidence/verify-record.ts`) returned `false` (missing) for every numeric `git cat-file` exit, so in a non-repository (or for an unparseable sha) exit 128 read as "missing" — contradicting the module's honesty rules and its siblings `gitAncestorProbe`/`gitSignProbe`, which treat every non-1 exit as unknown; now only exit 1 is `false`, everything else is `"unknown"`, and a was-clean sha outside a repo can no longer flip a dossier verdict to a false "regressed". `branchExists` (`src/core/coordinator/git.ts`) tested `!packed`, conflating a readable-but-empty `packed-refs` (`""`) with an unreadable one (`undefined`), so an empty file made every branch "exist" and `ensureGitBranch` never created `dev`; now only `undefined` (PresenceUnknown) takes the possibly-holding branch, and empty contents fall through the line loop to `false` (the presence-unknown loose-ref/packed-refs pins are unchanged). `readProviderSignal` (`src/core/provider/signal.ts`) honored a top-level `retryAfterMs` field only when a status was found somewhere and never read `nested.error.retryAfterMs`; the field chain is now unconditional (headers win, then top-level, then nested), preserving the pinned header-wins order. Deliberately unchanged: `headSha`'s identical-looking `!packed` guard (empty and unreadable both correctly continue there), the TUI dialog-notice refresher's unlogged rejection (pure logging, separate subsystem), and two scan findings in other subsystems (outcome telemetry's `session_outcome` time-to-green pass; the coordinator shell's space-form empty values). Pinned by `test/core/verify-record.test.ts` (first real-git probe tests: non-repo `unknown`, repo missing `false`, garbage sha `unknown`), `test/coordinator/git.test.ts`, and `test/core/provider-signal.test.ts`. Verification: before/after probes per item, focused suites (71 pass), hygiene 0 errors at baseline advisory count (7), full `bun run check` (`dist/tui.js` rebuilt — the TUI bundles the verify probe).<!-- workstream:core-unknown-not-definitive:end --><!-- workstream:coordinator-shell-space-empty:start -->### Follow-up (coordinator-shell-space-empty) — coordinator shell space-form empty values fail loud like their `=` forms (2026-12-07). Completes the `entrypoint-shell-argv-validation` parity rule, which fixed `merge-next --target ""` but left every other space-form `--flag ""` guarded only against flag-like values (`--*`), so `""` passed as a real value while `--flag=` already exited 1: `claim --agent ""` stored a blank agent (and `--paths ""` recorded an empty scope that bypassed the overlap check and made `submit` flag every file), and `heartbeat`/`identify`/`checklist --slug ""` silently fell back to the branch-derived slug or the latest checklist record instead of erroring; all five guards now also reject `''`, with the same messages and exit codes as their `=` forms. Same shape at the entrypoints: an explicit empty command (`coordinator ""`) printed help exit 0 exactly like no arguments — now `error: empty command` exit 1, while no arguments still prints help exit 0; `COORDINATOR_WAIT_FOR_TURN_TIMEOUT=""` silently yielded 300 because `${VAR:-300}` pre-empted the (dead) `''` arm — now `${VAR-300}` (unset still defaults silently) and the empty arm warns like the non-numeric branch; `GOAL_LOOP_NO_RUN=""` in `install.sh` silently ran the full install and edited the OpenCode config while garbage died pre-effect — now `${VAR-0}` routes set-but-empty into the same die path. Deliberately unchanged: `heartbeat --note ""` (both forms allow an empty note today; pinned allowed), `pickup --agent ""` and `await-merge --timeout ""` (already fail post-parse, covered), and `COORDINATOR_CHECK_CMD=""` plus the `opencode-sessions.sh` `OPENCODE_*`/`XDG_*` empties (empty=unset fallback idiom, ambiguous contract). Pinned by `test/coordinator/coordinator-cli-args.test.ts` (all five sites + empty command + note allowance), `test/coordinator/coordinator-lease-races.test.ts` (empty timeout env warning), and `test/release/cli-installer.test.ts` (empty `GOAL_LOOP_NO_RUN`). Verification: before/after probes per item, `bash -n`, focused suites (65 + 110 pass), hygiene 0 errors at baseline advisory count (151), full `bun run check`.<!-- workstream:coordinator-shell-space-empty:end --><!-- workstream:core-unknown-fold-siblings:start -->### Follow-up (core-unknown-fold-siblings) — the remaining core unknown-folds from the same scan as `core-unknown-not-definitive` (2026-12-07). That lease stated `gitSignProbe` treated every non-1 exit as unknown; it actually returned `false` for every numeric `verify-commit` exit. Probing live on git 2.56 showed the exit code alone cannot fix it (a tree object and an unsigned commit both exit 1), so `gitSignProbe` now reads the object type first (`cat-file -t`): non-commit or unresolvable reads `unknown`, only exit 1 on a commit reads `false`, and any other exit (128 fatal) reads `unknown` — mirroring `gitCatFileProbe`/`gitAncestorProbe`. `readCoordinatorState` folded an unreadable on-disk `.merge-lock/holder` to `mergeLock: null`, waking the FIFO head into a possibly-running merge despite the trace; `readLockLine` is now tri-state (holder / proved-absent-or-empty `null` / unreadable `undefined`) and an unknown holder makes the whole read fail closed with no state, like an unreadable state file (the proved-empty contract is pinned unchanged). `resolveCommitPolicy` conflated an unreadable HEAD with a detached one and fell through to the requested branch even when `branchExists` had proved it absent — committing there would create it, the outcome its docstring forbids; an internal `headState` tri-state now switches the direct-mode rule off (`HEAD could not be read; checked-out branch unknown`) for unreadable HEAD only, while detached/missing keep the existing fallback and the public `currentBranch` contract is unchanged. `packageCheckScript` gated on `existsSync` and swallowed every read/parse failure into the fallback check command written into AGENTS.md; it now reads directly (proved-absent stays silent), traces other failures in scaffold `notes` as check-command-unknown, and no longer imports `existsSync`. `hasJq` folded a spawn failure of `sh` itself into "jq not found"; it now returns `boolean | "unknown"` (exit 0/1 decided, spawn error/null status unknown) and `setup` warns "could not check for jq" distinctly. Deliberately unchanged: `classifyFailure`/`isNotFoundError` string-status handling (the field is typed `number` and the sole caller passes host-typed info — out of contract, no live producer) and `collectChangedPaths` returning `[]` on git failure (explicitly pinned; the runtime caller already warns via `onError`, and changing the signature is a separate contract decision). Pinned by `test/core/sign-record.test.ts` (first real-git sign-probe tests), `test/coordinator/coordinator-wait.test.ts`, `test/coordinator/git.test.ts`, `test/core/workflow-presence-probes.test.ts`, and `test/coordinator/bootstrap.test.ts`. Verification: before/after probes per item at each real boundary, `tsc --noEmit`, focused suites (120 + 70 pass), hygiene 0 errors at baseline advisory count (45), full `bun run check`.<!-- workstream:core-unknown-fold-siblings:end --><!-- workstream:deferred-scan-findings:start -->### Follow-up (deferred-scan-findings) — the remaining non-core findings from the `core-unknown-not-definitive` scan (2026-12-07). Its third deferred item (coordinator shell space-form empties) landed separately as `coordinator-shell-space-empty`; these two complete the set. Outcome telemetry's time-to-green pass counted only `goal_terminal` achieved entries while the terminal-count pass beside it already treated `goal_terminal`/`session_outcome` as two records of one event deduped by identity: a `session_outcome`-only achieved entry read as count 0. That shape is reachable — writers append the pair adjacently with one timestamp, but `appendLearningEntry` never throws (a failed first append still writes the second), and `readLearningEntriesTail`'s byte window drops the oldest line of a pair first. The second pass now accepts both kinds and dedupes by session+goal+end-time, so a full pair still contributes one duration and a lone `session_outcome` contributes its own. Last in the batch, pure logging: `createDialogNoticeRefresher` (`src/tui/app-helpers.ts`) swallowed a rejected dialog-open refresh into the stale flag with no trace, though production `makeGoalRefresh` rejects on RPC failure (its sibling `refreshOthers` in `app.tsx` logs both failure shapes) — it now logs through a new optional `logError` dep defaulting to `logUiError`, mirroring `createStorageRefresher`; a resolved false stays unlogged (not-fresh is what the banner shows, matching `ensure`/`refreshThenStorage` posture). Deliberately unchanged: `liveRecordsVisibleHere`'s `loadLiveAll().catch(() => [])` (`src/runtime/controller/records.ts`) — `GoalStore.loadLiveAll` already catches scan failures, traces them through its fenced `onError` hook, and returns `[]`, so the catch is unreachable defensive code, not a silent fold. Pinned by `test/runtime/outcome-telemetry.test.ts` and `test/tui/tui-refresh-order.test.ts`. Verification: before/after probes at both boundaries, `tsc --noEmit`, focused suites (45 pass), hygiene 0 errors at baseline advisory count (23), full `bun run check` (`dist/tui.js` rebuilt).<!-- workstream:deferred-scan-findings:end --><!-- workstream:unknown-not-definitive-residuals:start -->### Follow-up (unknown-not-definitive-residuals) — five residual sites where a failed read still folded to a proved answer, found by scanning outside core after `core-unknown-fold-siblings` and `deferred-scan-findings` (2026-12-07). Behavior fixes first: coordinator `submit` (`packages/coordinator/bin/coordinator`) folded a failed merge-base/rev-list/diff inspection to an empty file list, so the claimed-paths gate passed vacuously; it now fails loud non-force (mirroring the adjacent git-status gate, `--force` warns paths were not verified) and an unresolvable base no longer falls back to a HEAD~1 diff. `release` folded a failed `rev-list --count` to ahead=0 while its sibling dirty check already blocks on unknown ("x"); ahead now reads "x" (blocking, described as unknown) and `against` is initialized so the message never reads an unbound variable. `docs-auto` (`script/gate/docs-auto.ts`) swallowed git diff/log failures into empty lists and wrote a false "no tracked file change; changed paths: none" changelog note with exit 0 (probed with a bogus base); it now resolves the base (`rev-parse --verify`) and exits 1 on any inspection failure before writing — an empty diff against a resolving base is the only legitimate no-change summary, and the merge-next caller is backstopped by the advancement `changed` refusal. The work-loop watcher (`src/plugin/goal-loop/work-watcher.ts`) decided permanent disarm by `/not ?found/i.test(String(error))`, which misses a plain-object host error ({status:404} stringifies to "[object Object]") and retries a deleted session every 5s tick forever — the send-failure path is the only disarm for a deleted session; it now uses the shared `isNotFoundError` (`src/core/provider/classify.ts`), the same classifier lifecycle uses for its drop-stale-goal decision. The session roster (`packages/coordinator/bin/opencode-sessions.sh`) folded a failed `/api/session/active` read/parse to `{}`, reporting every live session idle (a false idle misdirects `coordinator peers`), and a cursor jq failure to "pagination exhausted", silently truncating at page 1; both now discard the candidate like a failed sessions fetch, degrading to available:false. Pure logging last: the local-context daemon (`packages/local-context/src/daemon.ts`) dropped overlong lines, non-normalizing lines, and socket errors with no trace while every sibling failure reports through `reportFailure`; each kind now reports once per daemon lifetime (the raw line is never reported — it may carry secrets) and drops exactly as before. Pinned by `test/coordinator/coordinator-merge-safety.test.ts` and `test/coordinator/coordinator-lease-races.test.ts` (git-shim failure injection), `test/coordinator/docs-auto.test.ts`, `test/plugin/work-loop.test.ts`, `packages/coordinator/test/opencode-sessions.test.ts`, and `packages/local-context/test/daemon-store-errors.test.ts`. Verification: before/after probes (docs-auto bogus base, daemon invalid/overlong lines, watcher classifier), `bash -n`, focused suites, hygiene 0 errors at baseline advisory count (79), full `bun run check`.<!-- workstream:unknown-not-definitive-residuals:end --><!-- workstream:repo-map-unknown-folds:start -->### Follow-up (repo-map-unknown-folds) — `packages/repo-map`, the one subsystem the `unknown-not-definitive` / `core-unknown-fold-siblings` / `unknown-not-definitive-residuals` leases had not swept, stops folding failed reads into definitive answers (2026-12-07). `listChangedFiles` (`src/git.ts`) ran its probes without `-z` and trimmed each line, so git C-quoted paths with tab/newline/non-ASCII bytes (and lines stripped leading/trailing-space names) entered the changed set in a form the `-z`-built known set could never match, silently losing the 100-pt changed rank; it also swallowed every probe failure, so an all-fail returned `[]` read downstream as a clean tree. All probes now use `-z` with NUL splitting and only the `diff HEAD` probe may fail (a fresh repo has no HEAD — probed: every other probe succeeds there); other failures propagate. `buildRepoMap` skipped a path on any `statSync` failure claiming deletion, but `stat` follows links: a tracked dangling or looping symlink vanished from `files` with `truncated` still false, and an unreadable file's symbols silently went missing. Only an `lstat` ENOENT now proves deletion; other stat failures keep the file (link size or 0) flagged `truncated`, and a `readFileSync` failure flags `truncated` instead of silently dropping symbols. Negative `maxFiles`/`maxSymbolsPerFile` clamped to zero (`slice(0, -1)` kept all-but-last). `buildImportGraph` gave an unreadable supported file no entry at all — absence now reserved for its policy skips (unsupported/oversize) via an explicit empty entry; selection still cannot recover edges from unreadable bytes, and the map-level `truncated` flag is the signal. `selectFiles` tiebroke equal scores with `localeCompare`, the last ICU sort in the tree: collation is locale-dependent (`src/Z.ts` vs `src/a.ts` flips vs code-unit) and disagreed with its own fallback sort; it now tiebreaks by code-unit order like the telemetry/wait siblings. `estimateTokens` (`src/token.ts`, `ceil(len/4)`) violated its documented fits-with-margin guarantee for CJK/emoji text (~1 token per character real vs 0.25 estimated, a ~4x hard-budget overshoot in `packFiles`); each non-ASCII code unit now counts as a full token (surrogate halves counted separately only overestimate astral characters), leaving ASCII estimates byte-identical. Pinned by new cases in `packages/repo-map/test/repo-map.test.ts` (quoted/space names, fresh-repo vs non-repo, dangling+loop symlinks, negative caps), `select.test.ts` (Z/a tiebreak at cap), `imports.test.ts` (loop-symlink entry), and `pack.test.ts` (4000-CJK-char file skipped at budget 2000); all seven failed pre-fix. Out of scope, noted from the same scan: the `merge_lock_free` no-flock `stat -c %Y` fallback in `packages/coordinator/bin/coordinator` is a live-only-on-flockless-BSD unknown fold, routed separately.<!-- workstream:repo-map-unknown-folds:end --><!-- workstream:coordinator-unknown-time:start -->### Follow-up (coordinator-unknown-time) — unknown time no longer folds to ancient time in the merge-lock reads (2026-12-07). Routed from the `repo-map-unknown-folds` scan: `merge_lock_free`'s flock-less fallback computed the lock dir age as `now - $(stat -c %Y "$lock_dir" || printf '0')`. `stat -c` is GNU-only, so on BSD (the no-flock hosts this fallback exists for) — or on any raced/failed stat on Linux — the unknown mtime became 0, the age became ~now-epoch (≫ `STALE_SECONDS`), and the branch fell through to "free": a fresh, possibly live merge advertised as clear by `merge-status`/`await-merge`, directly against the fail-closed contract stated in the adjacent comment. This was observability only — `acquire_merge_lock` decides staleness via `find -mmin +60 || merge_holder_stale`, never this stat — so the fix can only delay an advisory, never admit a second merge. A shared `path_mtime_epoch` helper (near `iso_to_epoch`) now tries GNU `stat -c %Y`, then BSD `stat -f %m`, validates the result is all digits (a foreign stat dialect's stray word folds to unknown 0, never into arithmetic), and all three `stat -c … || printf '0'` sites use it: `merge_lock_free` treats mtime 0 as held, `merge_status_json` keeps its existing `mtime > 0` guard (now reachable on BSD), and the stale-reclaim warning prints `lock dir age unknown` instead of ~29M minutes when the mtime is unknowable. Sibling in the same theme: `iso_to_epoch` used GNU-only `date -d`, folding every BSD parse to epoch 0 — safety consumers already guard `epoch > 0` (fail-closed), but the queue `waitedSeconds` readout computed `now - 0`. It now falls back to BSD `date -u -j -f "%Y-%m-%dT%H:%M:%SZ"` (the exact `now_iso` shape) after the GNU form. GNU/Linux behavior is byte-identical except that a failed stat now holds rather than frees. Pinned in `test/coordinator/coordinator-merge-safety.test.ts` (extended `merge_lock_free without flock` case) with PATH shims simulating a BSD userland — stat rejecting `-c` and answering `-f %m` from the real stat, date rejecting `-d` and answering `-j -f` by delegating the conversion — plus a stat-rejects-all phase: fresh lock held under BSD stat, held under absent stat, held under BSD date, and free only when a backdated start parses through the BSD date fallback with a fresh dir mtime. The BSD flags themselves are standard but unverifiable on this Linux host; the shims pin the coordinator's flag usage and the unknown-folds-held rule, not BSD.<!-- workstream:coordinator-unknown-time:end --><!-- workstream:pagination-cursor-advance:start -->### Follow-up (pagination-cursor-advance) — a pagination cursor that does not advance is unknown, never exhaustion and never forever (2026-12-07). Every cursor-following loop in the tree had the same hole, in two shapes: the bounded search folded a stuck cursor to a definitive answer, and the unbounded loops hung. `LiveOpenCode.sessionExists` (`packages/loop/src/opencode.ts`) returned `false` when `session.list` repeated its cursor (`next === cursor`), cycled through cursors, or outlived its 100-page budget — and the queue engine reads `false` as a dead worker (stop dispatching, spawn the planner) while a throw reads as unknown (wait, traced warn, never dispatch). A stuck or inexhaustible cursor is an API malfunction, not proof of death, so all three now throw (`session.list pagination cursor did not advance` / `…did not terminate within 100 pages`), joining the invalid-shape throws beside them; absent/null/empty `next` remains the proved last page. The coordinator shell roster (`opencode_session_roster` in `packages/coordinator/bin/opencode-sessions.sh`, backing `coordinator peers`) paginated with an unbounded `while :;` and no repeat check: a server answering the same `cursor.next` looped forever, growing `sessions_json` and hammering the server. It now tracks the cursors handed out by the current candidate and caps at 100 pages (× `limit=200`, mirroring the loop package); a repeat, a cycle, or the cap discards the candidate exactly like the existing failed-fetch and malformed-cursor paths, degrading to `available:false`. The four plugin-storage scans were the same hang with higher stakes — `GoalStore.pruneAllDirectories` and `loadLiveAll` (`src/runtime/store.ts`), the session-report scan (`src/runtime/session-reports.ts`), and the work-watcher hydrate (`src/plugin/goal-loop/work-watcher.ts`) all looped on `after = page.next` with no progress check, so one host returning a stagnant cursor wedged restore, pruning, report capture, and watcher hydration indefinitely. A shared `advanceScanCursor(after, next, seen)` helper beside `StoragePort` (`src/runtime/ports.ts`) now owns the rule — `next` equal to the cursor just used, or already handed out by this scan, throws `storage scan cursor did not advance` — and each site keeps its pre-existing failure path: pruning propagates to its callers, which already catch and warn without pruning on a torn scan; `loadLiveAll`'s throw lands in its existing torn-scan catch (traced `onError`, partial pages discarded to `[]`); the report scan's throw reaches the capture hook's warn (turn not marked captured) and the report tools' failure return (never a fake empty digest); hydrate's throw is caught by its existing restore warn, adopting none of the partial pages. Deliberately no page cap on the storage scans: they must scan the whole store, and a legitimately large store paginates many pages, whereas a repeating/cycling cursor is itself proof of malfunction. The two external searches keep/add the 100-page budget because there exhaustion of the budget proves nothing (a session past page 100 is unfound, not absent; a roster past 100 pages degrades to unavailable, the established advisory failure mode). Deliberately unchanged: absent/null/empty `next` as proved exhaustion at every site, and the single-page standby/messaging scans, which never follow a cursor and so cannot loop. Pinned by `packages/loop/test/opencode.test.ts` (repeating, cycling, and ever-advancing cursors throw; calls stop at the 100-page budget), `packages/coordinator/test/opencode-sessions.test.ts` (repeating, cycling, and ever-advancing cursors discard the candidate; a legitimately advancing two-page cursor still paginates), `test/runtime/store.test.ts` (loadLiveAll traced torn-scan outcome; pruneAllDirectories rejects), `test/runtime/session-reports.test.ts` (load and save both reject), and `test/plugin/work-loop.test.ts` (hydrate warns and adopts nothing). Pre-fix the loop cases returned `false`, the shell case timed out inside its page loop, and the storage cases hung. Verification: focused suites (loop 83 pass, shell roster 13 pass, store+reports+work-loop 80 pass), hygiene 0 errors at the dev baseline advisory count (30 across the touched files), full `bun run check`.<!-- workstream:pagination-cursor-advance:end --><!-- workstream:unreadable-head-branch-unknown:start -->### Follow-up (unreadable-head-branch-unknown) — an unreadable HEAD or coordinator config names and creates no branch (2026-12-07). `resolveCommitPolicy` (`src/core/coordinator/git.ts`) already had the right rule in its direct-mode path: `headState` is tri-state, and an unreadable HEAD (ELOOP/EACCES, not merely detached or missing) proves neither the checked-out branch nor detachment, so the commit rule switches off with "HEAD could not be read; checked-out branch unknown" instead of naming the requested branch — which that path had just proved absent via `branchExists`. The two coordinator paths lacked the guard and folded through `currentBranch`, whose public `undefined` answer deliberately reads the same for unreadable as for detached: with no config `devBranch`, the requested branch absent, and HEAD unreadable, the target fell through to the requested branch. In coordinator mode that branch is named verbatim in the `system`/`facts` prompt sentences as the merge target (`landed into \`<branch>\` by merge-next`), so agents were directed at a branch the repository was proved not to have. Both the detected path (markers make `detectCoordinator` hold even when the config cannot be read) and the forced path (`coordinator: true`) now compute the same proved-target chain — config `devBranch`, then an existing requested branch, then the checked-out branch — and when that chain yields nothing and `headState` is `unreadable`, return `required: false` in coordinator mode with the direct path's reason, keeping the mode/bin/worktreeDir fields so downstream handling sees a coordinator-shaped "off". A config-proved `devBranch` or an existing requested branch still wins without consulting HEAD (pinned), and a proved detached HEAD keeps its existing fallback in every mode (pinned for direct mode previously; unchanged here) — detachment is a proved state, unreadability is not. The scaffold side had the mirror fold: `coordinatorDevBranch` (`src/core/foundation/workflow.ts`) traced a note for a malformed/unreadable/wrong-shaped `.term/coordinator/config.json` but still returned `"dev"`, and its caller passed that to `ensureGitBranch`, which creates the ref at HEAD — so a repository whose real integration branch was configured anywhere else (or merely unreadable in the moment) gained a spurious `dev` branch proved by nothing. `coordinatorDevBranch` now returns `undefined` on every non-absence failure (malformed JSON, unreadable file, non-object root, present-but-invalid `devBranch`), the startup caller creates nothing in that case, and the notes say "integration branch unknown; creating none" rather than `using "dev" branch`. Absence is unchanged: a missing config is seeded by the layout pass with `devBranch: "dev"` before the read, and a config object that simply omits `devBranch` still defaults to `dev` (both pinned), as does a valid custom `devBranch` (pinned). Deliberately unchanged: `currentBranch`'s public detached/unreadable `undefined` (its other callers keep the proved-state answer), detached-HEAD fallbacks, and `detectCoordinator`'s traced defaults — detection holding on markers is correct; only the branch-naming/creating conclusions drawn from an unreadable source changed. Pinned by `test/coordinator/git.test.ts` (detected and forced coordinator policies switch off on an unreadable HEAD with no proved target; a config-named `devBranch` still applies with HEAD unreadable), `test/core/maintenance-scaffold.test.ts` (malformed and invalid-`devBranch` configs create no `dev` ref and no `using "dev" branch` note; custom and seeded configs still create theirs), and updated cases in `test/coordinator/bootstrap.test.ts` that previously pinned trace-and-default-to-`dev` for malformed, non-object-root, and wrong-shaped configs. Pre-fix the policy cases returned `required: true` naming the absent branch and the scaffold cases created `.git/refs/heads/dev`. Verification: focused suites (git + scaffold + commit-rule + bootstrap 108 pass), hygiene 0 errors at/below the dev baseline advisory count, full `bun run check`.<!-- workstream:unreadable-head-branch-unknown:end --><!-- workstream:runtime-read-unknowns:start -->### Follow-up (runtime-read-unknowns) — a failed runtime read is unknown, not proved absent or zero (2026-12-07). Three decision gates consumed trace-only folds from the runtime read layer, each previously pinned as deliberate: `storage-shape-trace` made `GoalStore.load`/`loadLiveAll` report failures through `onError` and still resolve `undefined`/`[]`, `background-tracker` folded a rejecting parent lookup to "not a descendant", and the RPC handlers folded peek failures to the benign `goal: null`/`goals: []`. The traces were right; the folds were the bug, because each consumer acts on the folded answer destructively. `BackgroundTracker.parent` (`src/runtime/background.ts`) now warns once per failure run (throwing-logger fenced, pinned) and throws, so `busy()` rejects unknown instead of counting 0 — every caller already fails closed on a rejected busy check: the evaluation/check-in/lifecycle/retry gates defer and schedule a bounded busy-retry, `records.isActive` reads active, the standby idle probe returns not-idle, and the work-watcher probe rethrows to its fail-closed log. The contract is documented on `BackgroundPort.busy` (`src/runtime/ports.ts`). `GoalStore.load` and `loadLiveAll` (`src/runtime/store.ts`) now reject after the same fenced `onError` trace (a throwing hook cannot mask the original failure, pinned); missing and malformed records still resolve `undefined` (proved absent/unusable, malformed still reported once per dedupe) and a torn scan still discards its earlier pages, now by rejecting instead of resolving the partial set as complete. `records.peekSnapshot` propagates the load rejection instead of bestEffort-folding it to a proved-absent null, and `liveRecordsVisibleHere` propagates the scan rejection instead of catching to `[]` — superseding `deferred-scan-findings`' deliberate-unchanged note on that catch: the store's internal fold made the catch look unreachable-defensive, but the fold itself is what read as a proved-empty store. `peekList` therefore rejects to its RPC caller, and restore rejects to the setup catch that logs "goal restore failed" and continues unadopted (records intact in storage, retried next startup) — strictly better than today's silent zero-adoption with an info line. `hasRecord` deliberately KEEPS a fold, now via bestEffort to `false`: its sole caller (child-report dedupe in `host-hooks`) fails open on false by keeping the report, which is the safe side its comment already mandates, and the failure remains traced twice over. `spend` likewise keeps its bestEffort telemetry fold. The RPC layer (`src/runtime/rpc-handlers.ts`) is where the fold did visible damage: `goal: null` is the proved-absent answer the TUI intake acts on (live entry evicted, HUD arm/context menu/pin released, completion ack armed) and `goals: []` cleared the foreign-goals dialog and dropped its stale flag — while `makeGoalRefresh`, `refreshOthers`, the work poller and the e2e poll are all built for rejection (keep cached snapshot, mark stale, retry next tick). `get`'s peek, `list`, and `work`'s status source now warn through the existing fenced logger and rethrow; malformed input keeps the benign null (a client bug no state rides on, pinned), absent `workStatus` deps still answer a proved `work: null`, spend/context failures still yield a snapshot without telemetry, and `status`/`clear` stay total (fire-and-forget and an honest not-cleared, no client state consumed). Pinned by `test/runtime/background-tracker.test.ts` (busy rejects across a failure run with one warning, recovery counts, deletion re-arms, throwing logger cannot mask), `test/runtime/store.test.ts` (load and loadLiveAll reject on get/scan failure and on a torn cursor, onError fires, throwing hook cannot mask), `test/runtime/terminal-goal-retention.test.ts` (peek rejects on load failure yet answers null when proved absent, peekList rejects on scan failure, hasRecord resolves false), and updated `test/core/rpc-handlers.test.ts` cases (get/list/work rejects; malformed-input nulls, spend-only failure, and proved-absent nulls unchanged). Pre-fix the tracker answered `{subagents: 0, shells: 0}`, the store resolved `undefined`/`[]`, peek answered null, and the handlers resolved `goal: null`/`goals: []` for the same failures. Verification: focused suites (50 pass), hygiene 0 errors at the dev baseline advisory count (26 across the touched files), full `bun run check`.<!-- workstream:runtime-read-unknowns:end --><!-- workstream:merge-next-git-probe-unknowns:start -->### Follow-up (merge-next-git-probe-unknowns) — merge-next git probes that cannot answer are unknown, never a proved answer (2026-12-07). Found by sweeping the coordinator shell after `runtime-read-unknowns` closed the TypeScript side of the same theme. `committed_tree_has` (`packages/coordinator/bin/coordinator`) probed with `git cat-file -e`, but git 2.56 exits 128 for a proved-absent path AND for a bad ref, a corrupt object, or a failed probe, and the callers treated every non-zero as absent: a branch that deleted `script/gate/spec-check.ts`, `script/gate/docs-watch.ts`, or `package.json` was indistinguishable from a repo that never carried them, so on probe failure the spec/docs deletion guards skipped and an empty resolved check landed ungated with a skip notice. The probe is now tri-state over `git ls-tree <ref> -- <path>` — rc 0 with an entry is present, rc 0 empty is proved absent (the non-repo-fixture skip stays), non-zero is unknown (rc 2) — because ls-tree separates those cases where cat-file cannot. Each caller refuses on rc 2 with its own message and retry recovery: the spec-count guard and the docs-watch guard in `merge_next_docs_fold`, and the no-check gate in `merge_next_gate`, whose compound condition was restructured into an explicit manifest-present decision. Probes still short-circuit exactly as before when the file is present in the merged tree or a deliberate `COORDINATOR_SKIP_*` escape is set, so a healthy merge pays no new refusal. In `merge_next_preflight`, the stale-base probes folded failures to empty strings and the guard required both non-empty, so either failure silently disabled the stale refusal/auto-rebase and every downstream `[ -n "$dev_tip" ]` deletion guard at once (the post-auto-rebase recheck below already failed closed); either probe empty now refuses before any merge work, and the redundant non-empty conditions are gone. The drift guard had the same shape for HEADs: an unreadable worktree HEAD or branch tip folded to empty, the guard skipped itself, and the branch landed while post-submit worktree commits were orphaned by `safe_remove_worktree` cleanup; either empty head now refuses (a truly absent worktree still skips, as before, and the loose-status leg already traced its failure). Last, same subsystem: the post-merge health pass piped a failed `git status` into a count of 0 and printed the definitive `health ok` line; it now captures the status first and warns `could not inspect the tracked tree after landing` on failure — trace-only, since the fast-forward has landed and the health pass never undoes it. Deliberately unchanged: `cat-file -e` in `advancement-checklist`, where a failed probe already lands on a NO verdict rather than a skip; the FIFO-head, bookkeeping-union, and doctor-inventory folds from the same sweep, which are the next batches, not this one. Pinned by seven new cases in `test/coordinator/coordinator-merge-safety.test.ts` driven through the existing failing-git shim (merge-base probe, dev-tip probe, drift HEAD probe, and the spec-check/docs-watch/package.json presence probes against the existing deletion fixtures, plus the health status): pre-fix each merge landed (or printed health-ok) with dev moved; post-fix each refuses with dev untouched and the lease still submitted (health still lands, warned). Verification: `bash -n` on both shell files, the seven new cases plus the full `coordinator-merge-safety` suite (66 pass), hygiene 0 errors at the dev baseline advisory count (48 across the touched files — new test variables are descriptively named, not `result`), full `bun run check`.<!-- workstream:merge-next-git-probe-unknowns:end --><!-- workstream:coordinator-state-read-unknowns:start -->### Follow-up (coordinator-state-read-unknowns) — bulk coordinator state reads that cannot answer are unknown, never empty, zero, or absent (2026-12-07). Found by sweeping the coordinator shell after `merge-next-git-probe-unknowns` closed the git-probe side of the same theme. `require_valid_state_json` proves only that `.leases` is an object; a lease whose record is not an object (hand-edited state, a legacy writer) passes that gate while every bulk read indexing `.value.status`/`.paths`/`.worktree` errors (verified on jq: exit 5, `Cannot index string`). The folds `|| true`, `|| printf '0'`, `|| printf 'no'`, `|| printf '[]'`, and `|| printf 'false'` then converted the error into a proved answer at each site. Decision sites, now refusing on read failure with lease and dev state untouched: `fifo_head` in `packages/coordinator/bin/merge-next.sh` (empty head skipped the FIFO guard; verified pre-fix: a younger submitted lease landed out of order over a poisoned older record — the function now propagates jq rc and `merge_next_wait_for_fifo_head` refuses both at entry and inside the wait loop, while a proved-empty head on a readable snapshot keeps the existing wait-loop semantics); claim's exists/status probes in `do_claim` (an unreadable status let `--force` overwrite a submitted/done lease, and an unreadable exists read let a second claim overwrite the record); `check_overlap` (an unreadable lease list or peer paths read as no overlap; the peer-status fold to `claimed` is deliberately kept — it is the blocking, safe direction); `do_recover` (rows read as `[]` reported `(none)`/`due: []` for an unreadable queue, and the merge-lock probe folded every failure to `false`/unlocked; both now error, stdout staying empty so `--json` callers see a clean failure instead of a false empty object); and `do_migrate_worktree_dir`'s blocker read (empty meant no live lease used the legacy dir, so the migration moved live worktrees and died mid-rewrite; it now refuses before anything moves — `--with-live-leases` still bypasses by design, and `--dry-run` is refused too since its would-move claim rests on the same read). Report sites, now erroring instead of printing a definitive clean/empty: `do_doctor`'s lease inventory (a failed read produced zero rows and three ok lines; it now emits a failing `lease-inventory` check and suppresses those ok lines, so JSON mode reports `ok:false`), `do_status` plain counts (`submitted: 0 done: 0`) and `--json` (empty selection, then a streamed final jq whose failure still returned 0; the final object is now captured and rc-checked before printing), and `do_queue` text/JSON (`(empty)` / `queue: []`; the documented 120s ETA fallback is kept and is now unreachable when the queue read itself fails). Post-land, same warning-only pattern as the health pass: in `commit_merged_lease_bookkeeping` an unreadable committed-only record (`_kstatus`/`_branch`) or unmerged count (`_ahead`, previously folded through `| tr` to `0` so the record dropped silently) now warns `could not read/count ... not carrying it into committed state` and skips that key — the merge has landed and is never undone, and live state remains the source of truth. Deliberately unchanged: `merge_lock_slug` (its stdout-only contract has no failure channel; doctor's lock check retains its independent `.merge-lock` directory leg, and each repaired site fails closed on its own read), the peers turn-rows pre-pass (the roster jq below it already returns 1 on the same unreadable state), and the bookkeeping committed-keys read (a committed `leases` that is not an object already refuses loudly in `restore_state_stash` before the union runs, so that read cannot fail first). Proved-empty answers on a readable state behave exactly as before at every site. Pinned by twelve new cases: FIFO head and both bookkeeping warnings in `test/coordinator/coordinator-merge-safety.test.ts` (the FIFO case verified landing out of order pre-fix), claim `--force` and overlap in `test/coordinator/coordinator-lease-races.test.ts`, doctor/status/status--json/queue in `test/coordinator/coordinator.test.ts`, recover rows and the recover merge-lock probe (failing-jq shim) in `test/coordinator/coordinator-wake-recovery.test.ts`, and migrate blockers in `test/coordinator/worktree-dir-rename.test.ts` — each fixture poisons one lease record to a non-object string, the shape `require_valid_state_json` admits. Verification: `bash -n` on both shell files, the twelve new cases (red pre-fix: out-of-order land, ungated claims, false empties/zeros/oks, silent drops), the five touched suites (177 pass), hygiene 0 errors at the dev baseline advisory count (116 across the touched files), full `bun run check`.<!-- workstream:coordinator-state-read-unknowns:end --><!-- workstream:coordinator-lease-field-unknowns:start -->### Follow-up (coordinator-lease-field-unknowns) — per-lease field reads that cannot answer are unknown, never the default or empty (2026-12-07). The bulk-read pass (`coordinator-state-read-unknowns`) left `lease_field` in `packages/coordinator/bin/coordinator` folding every jq failure to its caller-supplied default (`|| printf '%s' "$default"`, rc 0). A non-object lease record — admitted by `require_valid_state_json`, which proves only that `.leases` is an object — makes `.leases[$s][$f]` error, so status reads returned empty ("no lease" at pickup/heartbeat/identify/release, "no claimed lease" at submit, "no lease for" at merge-next target validation, `<missing>` at merge-done: all refusals, but false definitives), branch reads returned the default `wt/<slug>` (merge-next proceeded on an assumed branch), and worktree reads returned empty, which `contained_worktree_rel` defaults to the single acceptable path — submit's worktree-match guard skipped, merge-next's drift guard passed against a guessed path, release resolved cleanup to the default, and post-land `finish_merged_lease` cleanup removed the default worktree. `lease_field` now returns the jq rc and prints nothing on failure; the default applies only to a proved-absent field (rc 0, including legacy records missing the field). Every caller branches on rc: pickup (status, then claimed paths via `lease_claimed_paths`), heartbeat, and identify refuse with `could not read lease <slug> from coordinator state (state read failed)`; submit refuses at both under-lock reads — the snapshot-to-live fallback now triggers on proved-empty or snapshot failure but only a proved answer at the live file counts, the snapshot-copy fallback re-read is checked, and branch/worktree/agent/claimed-paths each refuse on failure; release refuses before marking done or touching any path (branch and worktree included); merge-next refuses at target validation and at the post-FIFO branch read before the lock, in `merge_next_preflight` (a read failure takes the existing refusal cleanup and message), and at the recorded-worktree reads in the stale-base, drift-guard, and trial-conflict paths via `fail()` (dev untouched); `finish_merged_lease` warns `could not read the worktree field of lease <slug>; skipped cleanup` and removes nothing (branch deletion and bookkeeping unchanged — the merge has landed). Sibling folds in the same shell, same trap: identify's session-clash bulk jq (folded to empty, a duplicate session registered silently) now refuses; merge-next's no-target `any_submitted` probe (folded to empty, printing `no submitted tasks` with rc 0) now errors; do_merge_abort's `merge_lock_slug`/holder-pid reads (an unreadable string-form `.mergeLock` made the pid read empty and scratch branches were discarded under a possibly live merge) now refuse to discard when the holder for this slug is unknown; and `preflight_merge_risks`' non-done enumeration (folded to empty, printing definitive no-overlap and no-shared-module-risk lines) now warns and suppresses both ok lines. Deliberately unchanged, with reasons: `read_config` defaults (preceded by explicit malformed/unreadable warnings; the defaults are the warned fallback, not a silent one); `check_overlap`'s peer-status fold to `claimed` (kept from the bulk-read pass — blocking is the safe direction); `merge_status_json`'s `startedAt` fallback (advisory age only, with an independent lock-dir mtime leg; the held decision keys off slug presence, not age); the merged-tree `scripts.check` probe in `merge_next_docs_fold` (failure falls through to the standalone spec probe — the safe direction); recover's `rows | jq length` (the rows value is already rc-validated by the probe above it); and `merge_lock_slug` at its remaining callers (its stdout-only contract has no failure channel — only merge-abort, the one caller that discards scratch branches on the answer, now consumes its rc). Proved-empty behavior is unchanged at every site. Pinned by twelve new cases: pickup, heartbeat, identify status, identify clash (poisoned peer), release, and submit in `test/coordinator/coordinator.test.ts`; merge-next target validation, no-target refusal over unreadable state, drift-guard refusal, and post-land cleanup skip (the last two via a jq shim that fails only `--arg f worktree` reads) in `test/coordinator/coordinator-merge-safety.test.ts`; merge-done unreadable-vs-missing and merge-abort holder-pid refusal in `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` — each fixture poisons one lease record to a non-object string, the shape `require_valid_state_json` admits. Verification: `bash -n` on both shell files, the twelve new cases (red pre-fix: false no-lease/no-claimed/<missing> reports, silent drift-guard pass and default-worktree removal under the shim, scratch branches discarded under the unreadable holder), the full `test/coordinator/` directory (414 pass), hygiene 0 errors at the dev baseline advisory count (86 across the touched files), full `bun run check`.<!-- workstream:coordinator-lease-field-unknowns:end --><!-- workstream:coordinator-shell-folds-remaining:start -->### Follow-up (coordinator-shell-folds-remaining) — the remaining coordinator shell folds that printed proved answers on unreadable reads now fail closed (2026-12-07). Sweep after `coordinator-lease-field-unknowns`: `merge_lock_slug` in `packages/coordinator/bin/coordinator` already returned its jq rc (it has no `||` fold), but every remaining caller ignored it and read an empty slug as proved-absent. Each remaining caller now consumes the rc: `merge_status_json` (via the flags below), `do_status` plain and `--json`, `do_doctor`, and `do_peers` refuse with `could not read the merge lock slug from coordinator state (state read failed)`, and doctor emits a failing `merge-lock-unreadable` check in place of the `merge-lock-clear` ok (the orphan-lock leg is not consulted on an unknown slug). `merge_holder_line` folded a present-but-unreadable holder record (and the legacy lock-file record) to empty with rc 0; it now returns non-zero exactly when a present record cannot be read, rc 0 with the record or with empty output when neither record exists or the record is empty — proved absent/empty answers are unchanged. `merge_status_json` refuses with `could not read the merge lock holder (holder record present but unreadable); refusing to report the lock clear` or the slug equivalent only when no proved slug names the holder from either source; a proved slug still takes the existing pid-unknown and free-flock stale-clear branches (both pinned), so `await-merge` no longer returns 0 on a clear JSON nobody proved, and `submit`'s early `merge_status_json` failure now carries the slug message instead of a silent exit. `do_merge_abort` in `packages/coordinator/bin/merge-next.sh` consumes the holder-line rc into its existing holder-unknown guard (refusing to discard scratch branches), with the error prefix kept and the parenthetical widened to `(holder record or state read failed)`. Same trap, advisory sites: `preflight_merge_risks` folded a failed `git diff` touched-list to empty — printing a definitive `merge touches 0 file(s)` and feeding both ok lines — and a failed per-peer `.paths` read to no-overlap; the touched read now warns `could not list the files this merge touches (git diff failed); overlap warnings skipped` and skips the listing, per-peer paths failures warn `could not read the claimed paths of lease <other> ...`, and both definitive ok lines are gated on all three reads (the merge still lands; preflight never blocks). The changelog pending-note fold in `merge_next_docs_fold` folded an unreadable note to empty and dropped agent-authored content; it now fails with `could not read the pending changelog note <path>; refusing to drop it silently (dev untouched)` (a proved-empty note still skips). In `packages/coordinator/bin/opencode-sessions.sh`, the registration `url`/`password` reads folded jq failures to empty, so a corrupt or non-object `service*.json` read as no registration anywhere; an unreadable registration now sets a flag (candidate still skipped, readable siblings still tried first/next), a password-read failure after a url success counts as unreadable only when no env password can authenticate the candidate, and when no candidate survives the roster reason distinguishes `registration found but unreadable` from the proved-absent `no OpenCode server service registration found` — the roster stays total (`available:false` with zero counts, rc 0; callers must not fail on an unreachable server). Deliberately unchanged, with reasons: `merge_holder_stale`'s holder fold (an unreadable holder reads not-stale — held is the safe direction for the no-flock fallback, and lock reclaim still needs the aged-dir-mtime leg or a proved-dead pid); the await-merge loop's holder-line read (its dead-pid shortcut only accelerates a proved stale answer — missing it waits, and the status gate before the loop now refuses on unknown); `merge_status_json`'s `startedAt` fold (advisory age only, with the independent lock-dir mtime leg, and it is unreachable on the slug-failure path because that returns first); peers' turn-rows pre-pass (the roster jq below it already returns 1 on the same unreadable state, the standing precedent); `merge_state_snapshot`'s present-but-unreadable stash ref folding to the live file (the documented fallback design, now backed by proved-answer checks at every consumer); the scratch-prune commit-timestamp fold in `merge_next_preflight` (a failed log reads epoch 0 = stale, but deletion additionally requires the scratch to be an ancestor of dev, so nothing recoverable is discarded); `read_config` defaults (preceded by malformed/unreadable warnings); `grep -c` folds (rc 1 with the captured `0` is the proved zero-match answer, not a failure fold); and `advancement-checklist`'s diff folds (an empty changed list lands on a NO verdict, the safe direction). Registration password failures with an env password set keep the candidate (env wins in `opencode_auth_password`). Pinned by seventeen new cases: slug-shim refusals for merge-status, await-merge, status, status --json, peers, and doctor, the holder-proved held and free-flock stale-clear pins, the unreadable-holder merge-status refusal, and the preflight touched-list and peer-paths warnings in `test/coordinator/coordinator-merge-safety.test.ts`; the unreadable-holder merge-abort refusal in `test/coordinator/merge-done-abort-prefix-and-lock.test.ts`; the unreadable pending-note refusal in `test/coordinator/coordinator-changelog-fold.test.ts`; and corrupt-registration, non-object-registration, readable-sibling-wins, and proved-no-url pins in `packages/coordinator/test/opencode-sessions.test.ts` — pre-fix the slug/holder cases printed clear/ok/false answers (or discarded scratch branches at abort), the pending note dropped silently, and the roster reported no registration. Verification: `bash -n` on all three shell files, the seventeen new cases (red pre-fix except the three proved-answer pins), the full `test/coordinator/` directory (427 pass) and `packages/coordinator/test/opencode-sessions.test.ts` (17 pass), hygiene 0 errors at the dev baseline advisory count (93 across the touched files), full `bun run check`.<!-- workstream:coordinator-shell-folds-remaining:end --><!-- workstream:messaging-address-unknown:start -->### Follow-up (messaging-address-unknown) — a failed messaging address lookup is unknown, never the session's own id (2026-12-07). Sweep after `coordinator-shell-folds-remaining` closed the shell side; the TypeScript sibling found next. `agentIdFor` in `src/plugin/hooks/messaging.ts` caught a rejected `ctx.session.get`, warned `goal agent session lookup failed`, and returned the session itself — folding unknown into the proved parent address that every consumer then acted on definitively (the planner model lookup in `src/plugin/harness/index.ts` had already been fixed for exactly this shape; this was the remaining sibling). `agentIdFor` now rejects after the same warning; a lookup that resolves (no parentID, or the session itself) keeps the proved own-id answer byte-identically. `goal_msg_send` in `src/plugin/hooks/tools.ts` catches the rejection on both paths — sender address for the judge reply (`replyViaJudge` is never called) and the sender/recipient pair for ordinary mail — and returns `goal_msg_send could not resolve the sender/session address (<error>); message not sent` with no durable write and no wake; pre-fix the recipient-child case filed mail under the child's key, where its parent never drains, while reporting `Sent to ...`. `goal_msg_read` catches it and returns `goal_msg_read could not resolve your session address (<error>); inbox not checked`, draining nothing; pre-fix it answered `No messages for <child>` over a held parent inbox. The context hook in `src/plugin/host-hooks.ts` catches the prefetched lookup into an `addressLookupFailed` flag (the hook itself never throws on it) and the unread hint then takes its existing failed-check branch — the conservative `unread-message check failed. Call goal_msg_read to check your inbox.` nudge, with no count against a guessed address and no peer-parent line; pre-fix it counted the child's empty inbox and stayed silent. Deliberately unchanged: `deliverMessageWake`'s peek fold (an unreadable inbox there leaves the mail intact under an already-proved address, the send reports `wake failed`, and the next send retries — delay, not misdelivery) and the arm-time spend baseline zero-seed on a failed usage read in `src/runtime/controller/commands.ts` (spend feeds display and the evaluator prompt only, no gate decision rides on it, and a correct fix needs a seed-on-first-successful-read design rather than a fold-flip — recorded here as the next candidate, not bundled). `registerToolHooks` receives `agentIdFor` but never calls it, so it needed no change. Pinned by six cases: the inverted unit pin (rejects after warning, not own-id fallback) plus sender-lookup, recipient-lookup, and judge-path `goal_msg_send` refusals asserting no `goal/msg/` write and no wake, and the `goal_msg_read` refusal asserting the parent inbox stays undrained, in `test/plugin/messaging.test.ts`; and the failed-lookup conservative hint (count never called) in `test/runtime/hooks-unread-fail-closed.test.ts` — pre-fix each case sent mail, filed it under the child, drained the wrong inbox, or threw out of the context hook. Verification: `bun run typecheck`, the six new cases (red pre-fix), the three touched messaging suites (31 pass), hygiene 0 errors at the dev baseline advisory count (9 across the touched files), full `bun run check`.<!-- workstream:messaging-address-unknown:end --><!-- workstream:arm-spend-baseline-unknown:start -->### Follow-up (arm-spend-baseline-unknown) — a failed arm-time usage read is unknown, never a zero-seeded baseline (2026-12-07). Recorded as the next candidate under `messaging-address-unknown`, now closed. `arm()` in `src/runtime/controller/commands.ts` read usage through `bestEffort` and persisted `measured ?? EMPTY_USAGE`; every later spend figure diffed against that zero (`records.ts` `spend()`, `evaluation.ts` `spendSinceBaseline` in snapshots and the evaluator prompt, the terminal final snapshot in `transitions.ts`), so a transient host failure at arm reported the session's entire pre-arm cumulative usage as the new goal's spend until a restart's adopt re-read happened to re-seed it. `GoalRecord.baseline` in `src/core/foundation/types.ts` is now optional — absent is the durable unknown, which also covers restart-before-first-eval and stored terminal records, where a runtime-only flag would have lost the distinction between a proved zero baseline and a placeholder. `arm()` sets a baseline only from a reading that resolved (a proved zero still seeds). `adoptRestored` in `lifecycle.ts` applies a successful adopt-time reading as before and otherwise keeps the stored baseline or its absence — the `?? EMPTY_USAGE` fill is gone. Evaluation seeds on the first successful read: it assigns and commits that reading as the baseline and leaves that turn's spend-since-arm undefined (the arm-to-seed interval is unmeasured; claiming the cumulative total or zero would both fabricate a figure), so later turns diff against the seed. `spend()` returns undefined while no baseline is proved (both the live and `final` branches), honoring the existing telemetry contract that an unknown figure is an omitted field; the terminal final snapshot passes no spend in that case. `showPlanning`'s transient snapshot drops its placeholder zero baseline, and `isGoalSnapshot` in `src/core/coordinator/wire.ts` accepts an absent baseline but still rejects a malformed present one, so RPC clients keep admitting these snapshots. Deliberately unchanged: adopt's re-seed on a successful reading (Claude Code parity), turn-spend seeding from the arm reading when it resolves, and all proved-baseline figures byte-identically; one test fixture spread (`{ ...g.baseline!, cost: 9 }` in `test/core/entries.test.ts`) gained a non-null assertion for the now-optional field. Pinned by three new cases in `test/runtime/context-meter.test.ts` — failed arm read (baseline absent, `spend()` undefined, evaluator request and changed events carry no spend on the seeding turn, the seed of cost 7 persists to storage, next turn reports spend 3), finish-before-seed (terminal snapshot and `spend()` carry no settled spend), and restore under a still-failing usage read (baseline stays absent) — plus the inverted missing-baseline wire case in `test/tui/wire.test.ts`; pre-fix the first two reported the cumulative usage (5 at the spend check, 9 at finish) as goal spend and restore re-zeroed the baseline. Verification: `bun run typecheck`, the new cases (red pre-fix), the six touched/adjacent suites (151 pass), hygiene 0 errors at the dev baseline advisory count (15 across the touched files), full `bun run check`.<!-- workstream:arm-spend-baseline-unknown:end --><!-- workstream:landing-gate-unknowns:start -->### Follow-up (landing-gate-unknowns) — the landing gate and merge bookkeeping no longer pass or drop on reads that cannot answer (2026-12-07). Sweep after `coordinator-shell-folds-remaining` and `arm-spend-baseline-unknown`: the remaining unknown folds were in the merge landing path itself, not the lease-state readers those leases swept. `advancement-checklist` (`packages/coordinator/bin/advancement-checklist`) read the old changelog through `cat-file -e` + `git show` with every failure folded to an empty body, and counted tests/gates through `ls-tree | grep -c` with every failure folded to 0 — an unreadable old ref (rc 128, distinct from proved-absent rc 1) therefore read as "no declaration at old" and "zero old tests", passing `declared` and `preserved` on reads nobody made, and a yes verdict lands the merge. Both probes are tri-state now: `read_changelog_body` returns proved-absent only on cat-file exit 1 and unknown on any other failure (including a failed show after a proved probe), and the counters return failure on a failed ls-tree while a proved listing with zero matches still counts 0; unknown items answer no with a `could not read …; cannot be proved` detail, and a failed `diff --name-only` lost its proved-empty claim in the changed detail (verdict was already no). In `merge-next.sh`, `release_merge_lock`'s inner subshell exited 0 on every failure (lock open, flock, mktemp, jq clear, mv) and the caller then trimmed the lock file and holder anyway, so a stale recorded `mergeLock` kept winning in waiters with the evidence gone; the clear now returns its real rc, warns `could not clear the merge lock in coordinator state on merge release; recorded mergeLock and holder evidence kept for recovery`, and skips the trim (flock and trap semantics unchanged, mirroring the failed-restore posture in the same function). The scratch prune in `merge_next_preflight` folded a failed `git log -1 --format=%ct` to epoch 0 — reading as maximally stale against its own "definitively stale" contract — and a failed branch list to no scratch branches; both now warn (`could not read the commit time of scratch branch …; keeping it`, `could not list scratch branches; prune skipped`) and keep/skip. Note this supersedes the earlier deliberate-unchanged rationale for the timestamp fold: containment in dev proves no commit is lost, but the prune contract is definitiveness of staleness, and an unknown timestamp cannot prove it. The committed-only enumeration in `commit_merged_lease_bookkeeping` ran as `done < <(jq … keys[]? …)`, whose failure is invisible to the shell, silently dropping every committed-only lease while each per-key sibling warned; the keys are captured with their rc first and a failure warns `could not enumerate committed-only leases; not carrying any of them into committed state` (post-land trace only — the merge has landed and is never undone). Deliberately unchanged, with reasons: `peers` turn-rows (already recorded twice — the roster jq below it returns 1 on the same unreadable state, so the fold cannot print a roster), `toUsage` in `src/plugin/setup.ts` (the host Session schema makes `cost`/`tokens` required, so a resolved `session.get` is a proved reading and the `?? 0` arms fire only on contract-violating hosts, which the arm-baseline lease's seed-on-first-successful-read path already treats as unknown), and every proved answer byte-identically (proved-absent changelog, proved-zero counts, proved-empty key lists, successful clears and prunes). Pinned by one bogus-old-ref case in `packages/coordinator/test/advancement-checklist.test.ts` (declared/preserved yes pre-fix) and four cases in `test/coordinator/coordinator-merge-safety.test.ts` — enumeration failure via a `keys[]?` jq shim, mergeLock-clear failure via an exact-filter `.mergeLock = null` jq shim on the fail() release path (warning plus holder and recorded lock kept), and scratch-keep/list-skip via `failingGitShim` on `log -1 --format=%ct` and the branch-list invocation. Verification: `bash -n` on both shell files, the five new cases (red pre-fix), `test/coordinator` + `packages/coordinator/test` (475 pass), hygiene 0 errors at the dev baseline advisory count (45 across the touched files), full `bun run check`.<!-- workstream:landing-gate-unknowns:end --><!-- workstream:coordinator-shell-residual-unknowns:start -->### Follow-up (coordinator-shell-residual-unknowns) — the last four coordinator shell reads that could not answer are unknown, not proved (2026-12-07). Audit of every remaining `|| true` / `|| printf '0'` / process-substitution fold in `packages/coordinator/bin/coordinator`, `merge-next.sh`, `advancement-checklist`, `opencode-sessions.sh`, and `install.sh` (64 sites): 4 logical FIX sites below, the other 60 verdicted KEEP in the changelog note. `find_main_root` (`packages/coordinator/bin/coordinator`) folded a failed/empty `git worktree list` to `find_root`; in a linked worktree that is the link's toplevel, so `DATA_DIR` pointed at the link's `.term/coordinator` and state commands initialized/read the wrong registry. It now sets `MAIN_ROOT` directly and records `MAIN_ROOT_GUESSED=1` only when the list gave no usable main worktree AND `git rev-parse --show-toplevel` proves an in-repo toplevel; `ensure_state` refuses with `could not determine the main worktree (git worktree list gave no usable main worktree); refusing to guess a repository root for coordinator state`. Narrowed during implementation: an unconditional guess gate broke the designed read-only usage — `coordinator recover`/`status` over a plain `.term` state dir in a non-git cwd (pinned by `test/coordinator/coordinator-wake-recovery.test.ts`) — where the `$PWD` fallback IS the state root; outside any repo the fallback is therefore unchanged and unflagged. `do_queue` (both human and `--json` loops) subtracted unguarded: `iso_to_epoch` folds an unparseable `submittedAt` to the 0 sentinel every safety consumer guards, but queue printed `now - 0` (~55 years) as the wait; unknown current time or stamp now reads `waited 0`, matching merge-status's unknown-age convention. `do_doctor` folded a failed `date` (`now_epoch` 0) to negative-then-clipped idle 0 and printed `ok claimed-lease-fresh`; `now_unknown` now warns `claimed-lease-time-unknown` (`could not read the current time (date failed); claimed-lease staleness unknown`) and suppresses the fresh ok, mirroring the `lease_rows_ok` gating beside it. Doctor check 4 enumerated worktrees in process substitution (`done < <(git … worktree list …)`), whose failure no shell can see: zero iterations printed `ok node-modules-symlinks-clean` over an unreadable inventory; the list is captured with its rc, a failure emits `FAIL node-modules-symlink: could not list worktrees (git worktree list failed); dangling-symlink check skipped`, and the clean ok is gated on list success. In `merge-next.sh` `do_merge_abort`, the stale-lock clear was `state_write_filter '.mergeLock = null' 2>/dev/null || true` — but `state_write_filter` (`exit 1` on mktemp/jq/mv failure) is called directly, so it killed the shell before `state_unlock` and both report lines, with `2>/dev/null` hiding its error: silent exit 1, recorded lock kept, no trace. The clear now runs as `( state_write_filter '.mergeLock = null' )` under the same state lock (the lock fd is inherited across the fork, so the critical section is unchanged), then unlocks; on failure it warns `could not clear the merge lock in coordinator state for <slug>; recorded mergeLock kept — clear it once no merge is running (coordinator merge-status)`, prints `lease <slug> stays submitted`, and exits 1. Deliberately unchanged (audited KEEPs, reasons in the changelog): config `invalid_fields` (suppresses only a warning; shape failures are already named), the epoch/mtime 0 sentinels as folds (every safety consumer guards `> 0`; only the unguarded queue consumer was a bug), the advancement-checklist invocation (empty already refuses to land — never green), `git fetch || true` (no consumer reads its result), stash-ref/merge-base reads (already fail closed), `grep -c` proved zeros, branch-identity empties (every consumer refuses or degrades safely), and all cleanup/write-side `|| true` folds. Pinned by four cases in `test/coordinator/coordinator.test.ts` — linked-worktree refusal via a `worktree list` git shim, bogus-`submittedAt` queue wait, doctor time-unknown via a bare-`-u +%s` date shim, doctor inventory FAIL via a `-C`-only worktree-list git shim (the load-time list still proves the root) — and one case in `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` (exact-filter `.mergeLock = null` jq shim: warning, no cleared claim, stays-submitted line, recorded lock kept); all five red pre-fix. Verification: `bash -n` on both shell files, the five new cases, `test/coordinator` + `packages/coordinator/test` (480 pass), hygiene 0 errors at the dev baseline advisory count (51 across the touched files), full `bun run check`.<!-- workstream:coordinator-shell-residual-unknowns:end --><!-- workstream:standby-message-scan-pagination:start -->### Follow-up (standby-message-scan-pagination) — the three plugin-hook scans that ignored the storage pagination cursor now follow it to the last page (2026-12-07). Sweep after `pagination-cursor-advance`: that lease converted the store, session-reports and work-watcher scans to `limit: 200` + `advanceScanCursor` (`src/runtime/ports.ts`), but three `ctx.storage.scan` sites in the plugin hooks still read page one as the complete set — and the host paginates (the `next` cursor is typed on `StoragePort.scan`, and the landed sites document that one page is never the whole set). `src/plugin/hooks/messaging.ts`: the setup restore scan over `STANDBY_PREFIX` / `MERGE_OBLIGATION_PREFIX` counted only page-one records into `standbySessions`, the map `withStandbyActivity` turns into virtual workers for the evaluator's busy gate — a parked session past page one counted as not parked and could be judged stale while waiting on its lease. A local `scanAllEntries` now follows the cursor (a repeating cursor throws via `advanceScanCursor` into the existing `goal standby restore failed` warning) and the restore counts from the complete set. `replayMessageWakes` (same file) scanned `MESSAGE_PREFIX` once, so inboxes past page one got no setup replay wake and sat stranded until a hint or a manual read — the stranding the replay exists to prevent. It now replays the collected complete set; a torn scan rejects into setup's existing `goal message wake restore failed` catch, delivering nothing that startup and leaving the durable mail for the next setup. `src/plugin/hooks/standby.ts`: each 2s tick took one page of each prefix. Effects were worse than a missed wake: records past page one never woke from their own record, and `trackedSlugs` built from the partial scan fed the recovery sweep with no re-wake-interval guard, so a head lease whose obligation record sat on page two could be re-queued and double-woken across ticks. The tick now collects every page of both prefixes first (each page still under the existing per-await timeout) and only then processes records, so a failed or cycling page throws into the tick's existing catch and discards the tick whole — no removals, no wakes, no recovery sweep from a partial set; the next tick retries. Deliberately unchanged: a wholly failed restore scan still leaves `standbySessions` empty behind its warning (fail-closing the busy gate on an unknown restore would need an unknown plumbed into the `isStandby` predicate — recorded here, not bundled); single-page and empty prefixes behave byte-identically, and the restore still adds per complete prefix scan. Pinned by two cases in `test/plugin/messaging.test.ts` — restore counting page-two standby and obligation sessions, replay waking and draining a page-two inbox, against a one-entry-per-page scan stub — and two in `test/coordinator/standby-reentrancy.test.ts`: a head-lease standby record on page two waking its session (the lease carries no registered agent, so only its own record can wake it), and a page-two scan failure discarding the tick with page one's done-lease record kept; all four red pre-fix. Verification: typecheck; the four new pins (red pre-fix); touched suites (45 pass); `test/plugin` + `test/coordinator` + `test/runtime` (1138 pass); hygiene 0 errors at the dev baseline advisory count (9 across the touched files); full `bun run check`.<!-- workstream:standby-message-scan-pagination:end --><!-- workstream:standby-restore-unknown:start -->### Follow-up (standby-restore-unknown) — a failed or in-flight standby restore is unknown, never "not parked" (2026-12-07). Recorded as deliberately unchanged under `standby-message-scan-pagination`, now closed. That lease made the restore follow scan pagination, but a restore scan that *failed* (or had not finished when a busy check ran) left `standbySessions` empty behind its `goal standby restore failed` warning: the evaluator's busy gate saw a parked session as idle and could judge the wait stale. `src/plugin/hooks/messaging.ts` tracks proof per prefix (`unprovedStandbyPrefixes`, both prefixes unproved at start): a restore scan proves its prefix only when it reaches its last page, and the new `isStandby(sessionID)` is tri-state — `true` for a counted record regardless of restore state (a positive record is its own proof), `false` only once every prefix is proved, `undefined` otherwise. `withStandbyActivity` in `src/core/coordinator/coordinator-wait.ts` accepts `boolean | undefined` and rejects on `undefined`, so unknown lands on the controller's existing failed-busy-check path at every consumer (acceptance-boundary re-check, abstain-path recheck, drain/retry checks, `isActive`): bounded `scheduleBusyRetry` backoff, then the standing evaluate-anyway fallthrough when retries exhaust — the same posture as a host busy read that cannot answer, with a `goal busy check failed` warning trace instead of a silent idle. Healing is the standby tick, which already rescans both prefixes completely every 2s and discards torn ticks whole: `src/plugin/hooks/standby.ts` now counts every live record it scans (standby records on live leases and obligation records on submitted leases, through the same keyed `addStandby` the restore uses) and calls the new optional `proveStandbyScan` dep for both prefix once the scanned sets are processed — wired from `setupMessaging` in `src/plugin/setup.ts`. A setup-time scan failure therefore reads unknown only until the first complete tick; a probe or watcher-less construction keeps the unknown until its retries fall through, as any unanswered busy check does. Deliberately unchanged: shape-invalid records (warned/skipped at restore, warned/dropped by the tick — poison handling, not a parked session), non-`ses` keys, proved parked/not-parked answers byte-for-byte, and records written after a tick's scan (the next tick counts them; no writer of standby records exists in `src/` today, and obligation records are written by the tick itself with a matching count). Pinned by three cases in `test/plugin/messaging.test.ts` — completed restore proves an absent session not-parked; in-flight restore (scan never resolves) reads unknown for uncounted but proved for counted sessions; failed standby-prefix scan reads unknown until `proveStandbyScan` heals it — one in `test/coordinator/coordinator-wait.test.ts` (the wrapper rejects on an unknown predicate), and one in `test/coordinator/coordinator-wake-recovery.test.ts` (a tick counts a continuing claimed-lease record and proves both prefixes); all five red pre-fix. Verification: typecheck; the five new pins (red pre-fix); `test/plugin` + `test/coordinator` + `test/runtime` (1143 pass); hygiene 0 errors (advisory class unchanged — touched test files grew past length thresholds); full `bun run check`.<!-- workstream:standby-restore-unknown:end --><!-- workstream:work-handoff-note:start -->### Follow-up (work-handoff-note) — a finished work cycle can leave a one-shot passing note for the next (2026-12-07). `HANDOFF_PATH` (`.goal-loop/handoff.md`, project directory) is plain agent-mediated text: the recap's HANDOFF line (`WORK_RECAP` in `src/plugin/goal-loop/work-directive.ts`) tells the post-reset cycle to read it first, verify-or-discard each bullet against tree/backlog, and delete it — never carry it forward — and tells the outgoing cycle to overwrite it before its summary report (≤15 lines; top line `After: <short HEAD>·<date>`; Done/Watch out/Noted for later) only with facts beyond commits/backlog/specs, else write nothing. Overwrite-only plus delete-on-read (and delete on `stop`, in `workStopText`) bounds staleness to one cycle and a known ≤15-line read; the plugin never parses or injects the note. `goal_reset_context`'s description carries the same instruction for self-resets. The recap cap rises 600→900 chars (`RECAP_MAX_CHARS` in `src/plugin/setup.ts`, mirrored in `src/plugin/commands/reset-context.ts`) because `WORK_RECAP` was 589/600 before the HANDOFF line; the note file, not a bigger recap, carries per-cycle facts. Pinned by `test/plugin/work-loop.test.ts` (handoff wording, consume-on-read, stop-deletes-note, recap fits cap) and `test/plugin/reset.test.ts` (caps follow the constant). Verification: targeted suites, hygiene 0 errors, full `bun run check`.<!-- workstream:work-handoff-note:end --><!-- per-slug-workstreams:end -->### Follow-up (continuation-wake-not-swallowed) — a continuation carrying the evaluator wake is still judged (2026-11-26). `session.execution.started` marked `wakeRunning` whenever an evaluator child had just completed, but a `goal-continuation` / loop-arm steer lands in that same wake turn; swallowing its `succeeded` left the work turn unjudged and the goal stuck `active`. `src/runtime/events.ts` now skips the suppression when `controller.ownerActive()` reports a pending continuation. Follow-up (wake-turn-double-eval-guard): the host injects a child's completion into the owner before the child's `execution.succeeded` reaches the router, so the wake turn can already be in flight when the suppression stamp is set; the router now tracks in-flight owner executions and marks an already-running wake as `wakeRunning` at the child's terminal event, so a late event can no longer let that turn's `succeeded` spawn a second judge for the same verdict. `test/internal-wake.test.ts` pins that the continuation turn reaches evaluation while a pure wake turn stays dropped, including when the owner starts before the child's terminal event.
## Historical workstreams
Workstreams older than the "Recent workstreams" section above are archived verbatim in
[`specs/archive/workstreams.md`](specs/archive/workstreams.md), formerly `SPEC-workstreams.md`, with a
workstream → lease slug → one-line summary index at its top. Workstream numbers shift between parallel
sessions; the lease slug is the stable key. `test/spec-role-split.test.ts` caps this file at 2,070
lines and requires every workstream heading to live in exactly one of the two files. When the cap
is exceeded, the oldest per-slug blocks move to the archive automatically — never by hand.
### Follow-up (dev-branch-autocreate) — when a git repo has no `dev` branch, first-run scaffolding creates it pointing at the current HEAD (`src/core/foundation/workflow.ts` `ensureGitRepoStartup` + `ensureGitBranch`), reading `devBranch` from the seeded `.term/coordinator/config.json` (default `dev`). It never switches branches, renames `main`, moves an existing ref, or overwrites anything; a repo with no commits yet is left untouched, and the write is `wx`. Pinned by `test/coordinator/bootstrap.test.ts`.
### Follow-up (reset-context-minimize) — a context reset is a lightweight next turn: on the first `context` request after reset, `trimCheckpointRecent` (`src/core/prompts/shared.ts`) drops verbatim `<recent-context>` from any `<conversation-checkpoint>` while keeping `<summary>` and a valid checkpoint, spliced in place; one-shot per session (`resetTrimSessions`); `metadata.recent` already empty, no native replay; ordinary checkpoints untouched. Pinned by `test/core/trim-checkpoint-recent.test.ts`, `test/plugin/reset-context-trim.test.ts`.
### Follow-up (fix-f1-f5) — five correctness fixes: (F1) `OPENCODE_GOAL_REQUIRE_COMMIT` env wins over a boolean `requireCommit` option (`src/core/foundation/config.ts`); (F2) `record.retries` reset moved from `landVerdict` to `dispatchPostVerdict`, capturing `retriesBeforeVerdict` so `recognizeNoProgress` emits `retry_streak` (`src/runtime/controller/evaluation.ts`); (F3) `readProviderSignal` reads a `retryAfterMs` field as already-milliseconds finite non-negative, not `Retry-After` seconds (`src/core/provider/signal.ts` `asRetryAfterMs`); (F4) `execution.started` no longer arms the idle judge and `execution.succeeded` `stopStream`+`noteStreamActivity` re-arms a fresh quiet window (`src/runtime/events.ts`); (F5) `prompt` hook awaits `controller.onUserPrompt` (`src/plugin/host-hooks.ts`). Pinned by `test/core/config.test.ts`, `test/core/provider-signal.test.ts`, `test/runtime/failure-signature-escalation.test.ts`, `test/runtime/internal-wake.test.ts`, `test/plugin/host-hooks.test.ts`. <!-- workstream:evaluator-scheduled-retry-split:start -->### Follow-up (evaluator-scheduled-retry-split) — behavior-preserving reorganization only; no runtime behavior, name, signature, timing or guard changes. Scheduled retry/recovery split out of `src/runtime/controller/evaluation.ts` and `src/runtime/controller/core.ts` into `src/runtime/controller/scheduled-retry/`: `busy-retry.ts` (`scheduleBusyRetry`, `retryDeferredBackgroundCheck`), `abstention-retry.ts` (`scheduleAbstentionRetry`, extracted verbatim from `evaluate`'s inline scheduled abstention retry for `no-fresh-evidence`/`parent-active-no-summary`, bound `MAX_ABSTENTION_RETRIES`, `ABSTENTION_RETRY_MS`; `active-sessions` abstention immediate re-check unchanged in `evaluate`), `evaluator-retry.ts` (`evaluationFailed`, backoff `REEVALUATE_BASE_MS`×3ⁿ, `maxRetries`, usage-limit pause; retry constants untouched), `restore-recovery.ts` (`resumePendingEvaluations`, still called by `GoalController.restore`, `pendingEvaluation` single-dispatch guard and read-only guards unchanged), `index.ts`. `evaluation.ts` re-exports `scheduleBusyRetry`, `retryDeferredBackgroundCheck`, `evaluationFailed`, `scheduleAbstentionRetry`; `GoalController.scheduleBusyRetry`/`resumePendingEvaluations` keep names and delegate. Verification: `bun run check`.<!-- workstream:evaluator-scheduled-retry-split:end -->