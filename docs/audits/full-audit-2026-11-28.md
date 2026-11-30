# Full repository audit — 2026-11-28

**Base:** `dev` at `a1a6f47` (post-reorganization, both reorg leases done).
**Method:** three teams, all read-only. Group 1 audited docs/spec/config/gates/coordinator/release;
Group 3 audited `src/**` and `test/**` (its own session repeatedly lost its model provider, so the
work was completed by two subagents of the primary session); the primary session audited
cross-owner integration and built the session-tab tooling. Every cited line was re-verified with
`grep`/`sed` against the base commit. No finding below was fixed as part of the audit unless noted
under "Fixes landed with the audit".

The full gate (`bun run check`) is green at this base: exit 0, 2830 tests passing,
38/38 wiring checks. The findings below are latent risks and gate/documentation-integrity gaps, not
current red gates.

## P0 — safety guard silently disabled by the split

1. `test/index-error-surface.test.ts:9,13,17,18` — the test reads `src/index.ts`, which the reorg
   reduced to a 9-line re-export facade. The strings it asserts (`from "./tui-error.ts"` and
   `Could not check for updates. ${userFacingError(error)}`) now appear **only in the facade's doc
   comment** (`src/index.ts:4-5`); the real implementation is `src/plugin/commands.ts:8,61`. The
   `not.toMatch` at `:13` also passes trivially because the implementation is no longer in the
   file. A regression in the real error surface passes CI. **Fix:** read `src/plugin/commands.ts`,
   assert the real `from "../tui-error.ts"` import and the literal message there, and delete the
   facade comment that props up the test.

## P1 — fix before trusting the gate or the docs

1. `packages/coordinator/bin/coordinator:123-129,1892-1901` — `resolve_check_cmd` returns empty when
   the merged tree has no `scripts.check` (or no bun/jq); `:1900` prints `check: no check script in
   target repo; gate skipped` and fast-forwards `dev` anyway. `:113-115` also accepts
   `COORDINATOR_CHECK_CMD`/`CHECK_COMMAND` verbatim, so `true` prints `check: true green on merged
   tree`. This defeats the "Red gate: dev untouched" contract in `docs/parallel-work.md:54-56`.
   **Fix:** fail closed when no check can be resolved; reject a merged tree whose manifest lost
   `scripts.check`.
2. `packages/coordinator/bin/coordinator:1555,1964` — `restore_state_stash` returns 1 on
   mktemp/jq/mv failure (`:1217,:1226,:1235`) but both callers ignore the return; the merge clears
   the lock (`:1955`) and reports success, so a done flip or leases claimed during the merge are
   lost. **Fix:** check the return code at both call sites, abort before releasing the lock or
   reporting success, and keep the stash for recovery.
3. `tsconfig.json:21` — `include` still names `scripts`; `tsc --listFiles` confirms only 9 of 24
   `script/**` files enter the program (transitively via test imports). `script/gate/build.ts`,
   `script/gate/tui-load-check.ts`, `script/gate/wiring-audit.ts`, most render scripts and
   `script/release/e2e.ts` are not typechecked. **Fix:** `"scripts" -> "script"`.
4. `SPEC.md:1524` — claims `script/gate/spec-check.ts:77` parses a `files=N tests=N` marker above,
   contradicting `SPEC.md:682` ("no stored marker any more") and `script/gate/spec-check.ts:100,110`.
   **Fix:** cite the runtime probes at `:100/:110` and state that no stored marker exists.
5. `AGENTS.md:17` and `CONTRIBUTING.md:35-36` — instruct agents to read or rotate prose into
   `SPEC-workstreams.md`, which no longer exists; the archive is `specs/archive/workstreams.md`
   (`README.md:156`, `specs/README.md:14`). **Fix:** retarget both lines. (AGENTS.md is fixed in
   this audit's commit; CONTRIBUTING.md is left for its owning lease.)
6. `docs/reorganization-plan.md:115,123` — tells readers to run `bun script/gate/spec-anchors.ts`,
   but the file is `script/diag/spec-anchors.ts` (`script/README.md:43`,
   `docs/parallel-work.md:171`). **Fix:** `gate -> diag` at both lines.
7. `SPEC.md:370` — the live verification step installs `github:paumkim/opencode-goalv2#v1.1.0`;
   the real pins are `goal-loop#v1.2.0` (`package.json:3`, `script/gate/version-pins.ts:16,19`).
   **Fix:** update the specifier.
8. `docs/changelog.html:59-60` — body text tells users to run `bun scripts/docs-watch.ts
   log|once|watch` and cites `git log -- docs/ README.md src/ scripts/`; `scripts/` is gone.
   **Fix:** use `script/gate/docs-watch.ts` and drop `scripts/` from the path list.
9. `AGENTS.md:19`, `docs/core.html:27`, `docs/install.html:77` — call `src/index.ts` "the only wiring
   point" / the raw-prompt implementation; it is now a two-line re-export facade (`src/index.ts:7,9`).
   **Fix:** point at `src/plugin/setup.ts` and `src/plugin/commands.ts`.
10. `RELEASE-CHECKLIST.md:76,81-82,88-91` — the operative "Steps to ship 1.1.0" still says bump
    1.0.1 -> 1.1.0, verify `opencode-goalv2@1.1.0`, and refers to an absent "findings 1-8" list,
    despite the 1.2.0 header at `:5-6`. **Fix:** move the historical procedure under an explicit
    archive heading and write a current 1.2.0 procedure.
11. `script/gate/docs-watch.ts:49` — `WATCH_PATHS` still contains `"scripts"`, so watch/once miss
    `script/` entirely (the changelog path at `:207` was retargeted correctly). **Fix:**
    `"script"`.

## P2 — grouped

- **Silent skips and undocumented switches:** `coordinator:1788` skips the count probe when
  `script/gate/spec-check.ts` is absent; `:1864` skips regeneration when `docs-watch.ts` is absent.
  `COORDINATOR_SKIP_SPEC_WRITE`, `COORDINATOR_SKIP_DOCS_WATCH`, `COORDINATOR_CHECK_CMD` and
  `CHECK_COMMAND` are undocumented (only `COORDINATOR_SKIP_CHANGELOG_FOLD` is documented,
  `packages/coordinator/README.md:8`). **Fix:** fail closed on a missing script; document or remove
  the switches.
- **Worktree force-removal targeting:** `coordinator:511,537,543` uses `stash -u` and
  `status --porcelain`, which ignore gitignored bytes before `--force` worktree removal. A
  gitignored `.env`/DB can be destroyed. **Fix:** `stash -a`, or refuse `--force` when ignored files
  exist.
- **Merge-lock liveness:** `coordinator:319-328` returns 0 when `flock` is missing, while
  `:1272-1281` still serializes via `mkdir`; `await-merge` can report clear during a live merge.
  **Fix:** fall back to `.merge-lock` holder liveness.
- **Incomplete gate-chain documentation:** `SPEC.md:369,517,699`, `AGENTS.md:8` and
  `CONTRIBUTING.md:7` omit several of the 12 checks in `package.json:57`. `SPEC.md:1526` cites
  `invariant-sweep.ts:30` (an import) instead of `:47-53`. **Fix:** annotate as historical or restate
  the full chain; correct the line citation.
- **Reorganization plan still future tense:** `docs/reorganization-plan.md:7-13,22-32,114-117`
  describes handoff/progress as pending although Group 2 landed (`SPEC.md:2011`); `:29-32` asks to
  drop the `CANDIDATE_DIRS` `"scripts"` entry that was already removed; `:70` lists a nonexistent
  `docs/runbooks/`. **Fix:** mark all phases done and close the handoff.
- **Authority map points at absent directories:** `specs/README.md:15-16` names `specs/decisions/`
  and `specs/current/` as owning concerns, but neither exists; `:19` still says `script/README.md`
  is "moving to script/README.md". **Fix:** name the interim owner; delete the parenthetical.
- **Duplicate authority:** `specs/README.md:18`, `script/README.md:48` and `AGENTS.md:45` name three
  different owners for the gate contract; `README.md:155`, `AGENTS.md:51` and `specs/README.md:21`
  route release work to the frozen checklist. **Fix:** name `script/README.md` the single gate
  catalog and link to it.
- **Contradictory merge-status guidance:** `docs/parallel-work.md:131` says "Check merge status
  before claim/submit/merge-next", contradicting its own body at `:140-142` and `AGENTS.md:28`.
  **Fix:** rename to "Merge-status recommendation is automatic".
- **Definition of done:** `MAINTAINER.md:16` says "Done means landed (or submitted per your
  process)", contradicting `AGENTS.md:29` and `CONTRIBUTING.md:24`; the file is a first-run scaffold
  template (`docs/install.html:31`). **Fix:** use the coordinator definition of done.
- **Suite runs twice per gate:** `package.json:57` runs `bun test` directly and `spec-check.ts:110`
  runs it again. **Fix:** let `check:spec` own the single test run.
- **Stale strings in historical artifacts:** `docs/changelog.html:19,54,167` and
  `docs/improvement-backlog.json` (23 `scripts/` hits, e.g. `:515,:521,:3247,:3250,:3251`). Low
  impact and pinned to past commits; annotate or retarget in place.
- **Release checklist snapshots:** `RELEASE-CHECKLIST.md:57-61` says "dev 907 commits behind main",
  contradicting `:1-3` "same tip" (it is a dated 2026-11-16 snapshot and should be labeled as
  such); `:62` says `.github/workflows` has only `check.yml` although `pages.yml` exists; `:76`
  names `bin/opencode-goal.mjs` while `package.json:123` points at `bin/goal-loop.mjs`; `:82`
  advertises the v1.1.0 install route.
- **Misleading test fixtures:** `test/core/todo-candidates.test.ts:68,74` and
  `test/runtime/change-risk.test.ts:124` use `"scripts/..."` paths as synthetic inputs; they are
  strings, not live references, but a reader can mistake them for current paths. **Fix:** use
  neutral fixture paths.
- **Stale code comments:** `src/tui/dialog/status.tsx:2` cites `scripts/render-dialog.tsx`;
  `tui.ts:1` cites `scripts/build.ts`; `src/plugin/harness/index.ts:90` cites
  `SPEC-workstreams.md CXLI`. **Fix:** retarget to `script/render/render-dialog.tsx`,
  `script/gate/build.ts` and `specs/archive/workstreams.md`.

## Code and tests (Group 3 scope)

The Group 3 session could not keep a live model provider; its `src/**` and `test/**` audit was
completed by two read-only subagents of the primary session. Both reports were re-checked against
the tree where the evidence was decisive.

**Additional P1**

- `test/name-fields.test.ts:111-120` — the negative "no `judgeChildren`/`spawnJudge`/`armScope`…"
  guards read the new facades (`src/index.ts`, `src/core/prompts.ts`) where the patterns cannot
  occur; the implementations moved to `src/plugin/setup.ts`, `src/plugin/harness/index.ts` and
  `src/core/prompts/*.ts`. A forbidden identifier reintroduced in the implementation passes.
  **Fix:** add the implementation paths to the `read()` loop at `:111`.
- No test imports the new implementation modules directly (`src/core/ui/hud.ts`,
  `src/tui/hud/card.tsx`, `src/tui/history/index.tsx`, `src/tui/dialog/status.tsx`,
  `src/runtime/controller/{core,state,verdict,loop,rpc,compaction}.ts`, `src/plugin/agents.ts`); all
  coverage reaches them through the old-path facades, so nothing pins the facade → implementation
  link. **Fix:** add an import-surface smoke test that compares each facade re-export to the
  implementation's symbol by reference.

**Additional P2**

- `src/runtime/controller/core.ts` is 3335 lines (~181 KB) — the split moved helpers out but the
  state machine grew. `AGENTS.md:20` and `docs/audits/over-engineering-checklist.md:126,140,158`
  still cite `controller.ts:1779/2071/2215`. **Fix:** extract `verifyMet`/gate/loop-advance into
  `controller/` modules and retarget citations, or record an explicit accepted exception in
  `docs/reorganization-plan.md`.
- Dead re-exports after the split: `src/runtime/controller/rpc.ts:1-6` re-exports `GoalController`
  with zero importers (RPC uses the structural `RpcGoalController` at `src/runtime/rpc-handlers.ts:7`);
  `src/runtime/controller/state.ts:119-125` has an unused re-export block. **Fix:** delete both and
  collapse the double facade where import compatibility allows.
- `src/runtime/controller/core.ts:25` — comment "may not become its own line: docs cite
  controller.ts:68 for the epoch field" is now stale (`docs/runtime.html:32` cites
  `state.ts · Runtime.epoch`). **Fix:** delete the comment and its line-layout constraint.
- Stale path strings in `src/**` comments: `src/core/ui/hud.ts:5`, `src/tui/hud/card.tsx:7`,
  `src/core/telemetry/history.ts:2`, `src/core/ui/repull.ts:8`, `src/runtime/evaluator.ts:306`,
  `src/core/judging/evaluation-gate.ts:11`, `src/tui/dialog/status.tsx:2` (`scripts/render-dialog.tsx`),
  `src/plugin/harness/index.ts:90` (`SPEC-workstreams.md CXLI`). **Fix:** retarget to the new homes.
- Stale doc pins: `docs/runtime.html:11,35-39` cite `src/runtime/controller.ts` / `src/index.ts`
  for `verifyMet` and backoff constants now in `core.ts` / `loop.ts` / `plugin/setup.ts`.
  **Fix:** retarget to symbol citations under the new homes.
- Tautological assertions: `test/core/constants.test.ts:16-24`, `test/rubric-tui.test.ts:62-66`,
  `test/tui/tui-hud.test.tsx:265-267` (derived-constant checks after the value is already pinned);
  `test/cold-replay.test.ts:25-31` reconstructs the host condition locally and cannot fail
  independently of `:15`. **Fix:** replace with behavioral checks or drop.
- `test/runtime/compactor.test.ts:19-50` duplicates `test/core/context-size.test.ts:24-67` —
  same `describe("estimateContextTokens")` for the same function. **Fix:** consolidate.
- `test/package-integrity.test.ts:33` — `FORBIDDEN` regex `/(^|\/)scripts(\/|$)/` is vacuous: no
  `scripts/` directory exists. **Fix:** retarget to `script/` or delete the entry.
- Stale labels after regroup: `test/bunfig.toml:1` names `test/tui-render.test.tsx` (now
  `test/tui/tui-render.test.tsx`); `test/tui/tui-pill-card-coherence.test.tsx:5,8,67,93,102`,
  `test/tui/tui-hud-width-measure.test.tsx:3,7,55` and `test/tui/tui-error-surface.test.ts:13`
  say `src/tui.tsx` while reading `src/tui/app.tsx`. **Fix:** retarget labels.
- Temp directories never removed at 11 call sites across 7 files (e.g.
  `test/prompter/prompter-state.test.ts:21`, `test/prompter/driver-server-crash.test.ts:47,95`,
  `test/runtime/verify.test.ts:321,341`). **Fix:** `afterEach`/`finally` cleanup or the shared temp
  helper.
- Fixed real-timer sleeps instead of condition polls:
  `test/coordinator/coordinator-auto-protocol.test.ts:92,103` (300 ms),
  `test/runtime/evaluator.test.ts:485,510` (150/120 ms),
  `test/runtime/internal-wake.test.ts:301` (400 ms), `test/plugin.test.ts:2941` (20 ms, not
  cleared on early abort). **Fix:** poll with a bounded deadline.
- Grouping gaps: no `test/docs/` group — `docs-coverage`, `docs-line-refs`, `docs-search-unique-id`,
  `docs-watch` and `docs-watch-helpers` tests sit at the top level, as do `core.test.ts`,
  `plugin.test.ts`, `cli-installer.test.ts` and `verifier.test.ts`. **Fix:** move the docs tests
  under `test/docs/`; relocate or justify the legacy suites.
- Harmless-but-misleading fixture paths: `test/runtime/change-risk.test.ts:124`,
  `test/core/todo-candidates.test.ts:68,74`, `test/script/invariant-sweep.test.ts:56` still use
  `"scripts/..."` as abstract classifier inputs. **Fix:** rename to `script/...` or annotate.

## Verified clean

- No red gate at the audited base: `bun run check` exit 0, 2830/2830 tests,
  `wiring-audit: 38/38 checks passed`, dist and docs freshness green.
- Test-suite baseline: 2830 pass / 0 fail, 29 snapshots, 212055 `expect()` calls, 164 files,
  67.56 s, exit 0; no flake reproduced.
- All split facades re-export completely — checked against their implementation modules with no
  missing value or type exports and no shadowed/duplicate names; all repo imports from the old
  paths resolve.
- The 29 TUI snapshots capture real rendered frames with injected clocks (not accept-anything), and
  there are no `toBeDefined`-only tests masquerading as coverage.
- Substantive coverage exists for the controller (135 tests), loop (214), evaluator (62),
  planner (6), judge dispatch (8) and CLI installer (79).
- No-op emitter capture is safe (`src/plugin/setup.ts:301,346-350,442`), timers are tracked and
  cleared, and `store.save` rejection is normalized.
- All 12 chained checks in `package.json:57` are implemented; all seven gate scripts resolve.
- All 24 scripts are present in the `script/README.md` catalog with no duplicate roles.
- Env/default sets match between `README.md` and `docs/config.html`; current-facing release pins
  match `package.json`; CI calls the same gate with full history and bun 1.4.2.
- No live pre-reorg paths in `script/**` or CI; no stale `scripts/` references outside historical
  records (`.term/`, archive, changelog, improvement backlog).
- `SPEC.md` is 2021 lines, under the 2070-line cap; no actionable `TODO`/`FIXME`/`HACK`/`XXX`
  markers in `src/`, `bin/` or coordinator; no `as any` or `@ts-ignore` in `src/`.
- The parented-judge design in `docs/judge-flow.md` matches later SPEC workstreams
  (`SPEC.md:2011`); the older parentless note is superseded.

## Fixes landed with the audit

- `AGENTS.md:17` now points at `specs/archive/workstreams.md` instead of the deleted
  `SPEC-workstreams.md`.
- New `bun run tabs` tool (`script/diag/tabs.ts`) gives an instant roster of open session tabs,
  creates new tabs at the current project location via the local API, and attaches them as real
  terminal-TUI tabs; documented in `AGENTS.md`, `script/README.md` and `docs/README.md`.

## Validation limits

Group 1 and both subagents were read-only. The src audit had no shell access, so its findings are
static-analysis conclusions (no pre/post diff, typecheck, test or `dist` check) and the primary
session re-verified its decisive claims with `grep`/`sed`. The test audit ran the full suite once
at the base. Coordinator and gate behavior findings are static analysis, not runtime reproductions.
The primary session independently re-ran `bun run check` (exit 0) on the final tree.
