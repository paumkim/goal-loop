# /goal review: hidden failures + code hygiene

Scope: `src/plugin/goal/`, `src/plugin/commands/shared.ts` (`executeArming`), `src/plugin/commands.ts`,
`src/core/parse/goal.ts`, `src/plugin/harness/index.ts`, `src/runtime/controller/core.ts` (`command`/`set`/`arm`),
`src/agents/planner.ts`. Read-only analysis; findings are evidence, not a verdict. See `docs/judge-flow.md` for the
judge contract; this reviews the `/goal` command/arming surface, not the evaluator internals.

## /goal flow (mental map, evidence-backed)

`/goal <text>` → registered `goal` command (`src/plugin/commands.ts`, facade only) → `executeGoalCommand`
(`src/plugin/goal/command.ts`, thin) → `executeArming` (`src/plugin/commands/shared.ts`, the arming kernel) →
`parseGoalCommand` (`src/core/parse/goal.ts`; CRLF→LF, trim, `CLEAR_ALIASES`, `unquote`, code-point length vs
finite `maxConditionChars`; `status` / `clear` / `invalid` / `set`) → harness `arm` (`src/plugin/harness/index.ts`;
`needsDistillation(raw)` → `planGoal` arm-time planner on the shared Evaluator child; `showPlanning` /
`endPlanning`; `parsePlanReply`; fallback to raw; `provenanceLine`; `armedPlanScopes`) → `dispatch` →
`GoalController.command` (`src/runtime/controller/core.ts`), which **re-parses `text`** and applies `status` /
`clear` / `invalid` / `set`. `set` → `controller.arm` (supersede previous, usage baseline, persist, emit; snapshot
`queued`→active replaced; `armedPlanScopes`) → kickoff `session.prompt`. Only one `arm()`. `/loop`
(`src/plugin/goal-loop/*`) is a separate queue path and does not call this. `registerHooks` does not call `arm`.

## Hidden failures

### Fixed (concrete bug), landed on `dev` @ `bf07cf25919e07f646868e9e49fef0bb7d1c4362`

**executeArming sent non-`set` commands to the arm-time planner and emitted an unrecoverable `queued` snapshot.**
`executeArming` computed `parseGoalCommand(raw, maxConditionChars).type === "set"` into `shouldPlan` but used it
only for the nested-headless check; **every** raw body was passed to harness `arm()`, which calls
`needsDistillation(raw)` and, when true, `planGoal()`. The code comment states "Status / clear / invalid are
commands, not goals — never send them to the planner," but a `clear`-style, empty, or **over-limit `invalid`**
body could (real, non-test host) trigger a wasted planner generation on the shared Evaluator child and emit a
transient `queued:true` planning snapshot (`controller.showPlanning`) that no later snapshot replaces when
`controller.command` ends in a non-set branch (`endPlanning` restores check-ins, does not re-emit). Matches a
"stuck on queued / kickoff before planning finished" symptom. `maxConditionChars` defaults to
`Number.MAX_SAFE_INTEGER` (no `invalid`); trigger needs a finite `maxConditionChars`. `NODE_ENV=test`/`probe`/
`nestedHeadless` short-circuit `planGoal`, masking it in unit tests.

Change (`src/plugin/commands/shared.ts`): only call `arm()` for `parsed.type === "set"`; route
`status` / `clear` / `invalid` straight to `controller.command`, which re-parses the raw text and applies the
non-set branch. Nested-headless still blocks arming a set goal and still routes control commands.
Regression test `test/plugin/goal-arming-commands.test.ts` (6 tests: empty, every `CLEAR_ALIASES`, case-insensitive,
over-limit `invalid`, real goal armed once, nested-headless). Harness `arm` is independently safe for non-set.

### Other observations (not changed; lower severity / need a maintainer call)

- `controller.set` uses `condition: input.condition ?? parsed.condition`; the harness-supplied **distilled**
  condition is **not re-checked** against `maxConditionChars`. Raw is length-validated, planner output
  (`PLANNED_CONDITION_MAX_CHARS=2000`) can exceed a finite `maxConditionChars` for the armed condition. Default
  unlimited → no effect. `src/runtime/controller/core.ts`.
- `parseGoalCommand` checks `CLEAR_ALIASES` **before** `unquote`; `/goal "clear"` arms a goal named `clear`,
  `/goal clear` unquoted clears. Ambiguous; documented Claude-compatible aliases don't mention quoted form.
- `executeArming` has no `try/catch`; `controller.set` marks the goal `failed` then **rethrows**, harness `arm`
  rethrows dispatch errors, rejection propagates to the command caller. Whether the host swallows it isn't
  verifiable here.
- Condition parsed up to three times (`executeArming`, `needsDistillation`, `controller.command` re-parse);
  `needsDistillation` doesn't know `maxConditionChars`. Fixed bug removes the non-set planner trigger, not triple
  parsing.
- `endPlanning` doesn't re-emit a snapshot; with the gate, `showPlanning` only fires for `set`, which always
  arms→emits, but `endPlanning`'s restore relies on `controller.arm` reset, not re-emit. `src/runtime/controller/core.ts`.
- Non-set `/goal` no longer calls harness `arm`, so `armedPlanScopes` isn't `delete`d on clear/invalid; safe
  because `planScopeFor` requires `stored.condition === activeCondition` and a later `arm` re-sets/deletes.
- An `i`→`index` rename in `src/core/parse/goal.ts` was tried and reverted: `check:invariant` requires
  SPEC.md + docs/changelog.html for any `src/core` change; it was only a hygiene advisory.

## Code hygiene

Per `.agents/skills/clean-code-habits/SKILL.md` five habits. Read-only pass on `/goal` paths, then minimal edits.
No renaming/drive-by edits in `/loop`; no `src/core` rename; no comment restating code. Edits applied:

- `src/plugin/commands/shared.ts`: replace `shouldPlan` boolean with `parsed`; route non-set; why-comment kept;
  minimal control flow; no new abstraction.
- New test file in `test/plugin/`, folder matches part under test; no generic names; no debug leftovers.
- `code-hygiene.sh` on touched source: **0 errors** (only pre-existing advisory `i` in untouched
  `src/core/parse/goal.ts`; `result` advisories are in `/loop`, out of scope). `cleancode` clean on merged tree.

## Verification (commands run; output quoted in transcript)

- `bun run typecheck` → `tsc --noEmit` clean.
- `bun test test/plugin/goal-arming-commands.test.ts` → `6 pass 0 fail 35 expect()`.
- `bun test test/plugin test/core/parse.test.ts test/runtime/goal-limits.test.ts` → `178 pass 0 fail`.
- `bun run check` full gate → green (`wiring-audit: 42/42`, `spec-check: ok`, `check:invariant`, `cleancode`).
- `.agents/skills/clean-code-habits/scripts/code-hygiene.sh <paths>` → `0 error(s)`.
- Coordinator landing for `wt/goal-review-hidden-failures-hygiene`: `merge-next` `check: bun run check green on
  merged tree`, `advancement: yes`, `merged into dev`; `status --json --all` → `done`, worktree removed.
- Fix commit `bf07cf25` on `dev`.
