# Repository gap audit — 2026-12-08

**Base:** `dev` at `7ece4de8` (`chore(coordinator): record claim-path-normalization lease done after merge`).
**Method:** a full-tree read (every file under `src/`, `packages/`, `bin/`, `script/`, `docs/`, the coordinator
shell, `SPEC.md`, the runtime journals), then four deliberate questions answered against measured numbers. All
probes were read-only; no production file was changed by the audit.

The findings below are filed as open items in `docs/improvement-backlog.json` so the work loop's belt
(`backlog-harvest.ts --candidates`) can pick them up. Item ids are named in each section.

## 1. One uninterrupted day: what I would change, in order

Not "what is broken" (little is) but "what I would spend unbroken attention on".

1. **Clear the cap wall.** `totalCyclomatic` sits exactly at its ceiling (4900/4900) and `sourceLines` has 56
   lines of room. Every lease touching `src/` now pays for itself in deletions or in a cap raise. Either spend
   one cleanup lease on the worst functions (`src/plugin/hooks/standby.ts:235` anonymous is the cognitive
   leader at 90) or raise the caps deliberately with the rationale recorded. Indecision here taxes every
   later change. → `cap-wall-headroom`
2. **Pin the facade → implementation link.** 47 of 165 `src/` files are reached only transitively from tests
   (all TUI view modules, the controller submodules, the harness). Behavior is covered; the re-export edge
   itself is not. One import-surface smoke test (each facade export is the same symbol by reference as the
   implementation's) closes the gap the 2026-11-28 audit named. → `facade-import-surface-smoke-test`
3. **Run the shell on BSD.** The coordinator is 4,642 lines of bash with deliberate GNU/BSD fallbacks
   (`date -d`/`date -j -f`, `stat -c`/`stat -f`, `mv -t` avoidance). CI is Ubuntu only, so half of that code
   is never executed. A `macos-latest` job running `check:shell` and `check:advancement` is cheap and
   honest. → `macos-bsd-ci-job`
4. **Keep splitting the composition roots.** `src/plugin/setup.ts` (700 lines) and the `context` hook in
   `src/plugin/host-hooks.ts` are where new responsibilities still accrete; the extracted factories are the
   intended homes. → `setup-composition-root-split`
5. **Bound the ledger read.** `readAdvancementLedger` parses the *whole* `.goal-loop/coordinator/advancement.jsonl`
   (14,862 lines and append-only) on every 2-second standby tick, character by character. It works today;
   it is the one runtime path whose cost grows without a cap. → `advancement-ledger-tail-read`
6. **Make the learnings journal legible to the repo, not just the judge.** `bun run diag` reads
   `.goal-loop/diagnostics/` only. The 891-line learnings journal carries the recurring themes (below) and
   is read only inside a goal's own evaluator prompt. A digest in `diag` would put it in front of every
   empty-belt wake. → `learnings-digest-in-diag`

### What I would deliberately leave alone

- **The prose-heavy comments.** They are long, but each encodes an incident (`unknown` is never `absent`,
  the straggler `succeeded`, the frozen `busy` stamp). Trimming them would delete the only record of why the
  guards exist.
- **The bash coordinator.** A typed rewrite is a tempting cleanup and a bad trade: the invariants live in
  1,799 lines of merge-safety tests, and the shell's failure modes are already understood and handled.
- **The facade files** (`src/hud-card.tsx`, `src/tui-history.tsx`, …). They look redundant; they keep the
  published import paths stable.
- **The breath/animation and snapshot polish in the TUI.** It is finished. More attention there is taste,
  not progress.
- **`SPEC.md` as a 2,000-line live spec.** The per-slug anchors plus automatic archival already make it
  conflict-free; shrinking it further would only move history around.

## 2. The next ceilings (measured)

| Metric | Value / cap | Headroom | When it trips |
| --- | ---: | ---: | --- |
| `codequality.totalCyclomatic` | 4900 / 4900 | **0** | the next branch added anywhere in `src/` |
| `bloat-budget.sourceLines` | 28,444 / 28,500 | 56 | one small feature |
| `bloat-budget.trackedFiles` | 617 / 620 | 3 | three new files |
| `codequality.totalCognitive` | 5050 / 5060 | 10 | one nested branch |
| `codequality.totalExits` | 1908 / 1910 | 2 | two returns |
| `bloat-budget.testFiles` | 293 / 300 | 7 | seven test files |
| `codequality.functions` | 1213 / 1250 | 37 | 37 new functions |
| `SPEC.md` lines | under 2,070 | auto | archived automatically by `docs-auto` |
| changelog notes | 80-note ratchet | auto | rotated to 40 automatically |

Two of these have no automatic relief: the codequality wall and the tracked-file count. The first should be
answered with simplification (or a recorded raise), the second with consolidation.

A third ceiling is not in any budget: **`.goal-loop/coordinator/advancement.jsonl` grows forever** and is read
whole by the standby watcher every 2 seconds. It is 14,862 lines now. Nothing prunes it. → `advancement-ledger-tail-read`

## 3. Docs dogfood: following README + install.html as a stranger

Every local link and asset target in `README.md`, `docs/index.html` and `docs/install.html` resolves (checked
mechanically). The friction is in the words:

- **README says “`/goal` or `/loop` opens the full status modal”.** Bare `/loop` actually starts an update
  check when `update.mode: auto`; it opens the modal only when updates are off (the notice handler opens the
  dialog for `kind: "status"`). A new user pressing `/loop` expecting the modal gets a toast. → `readme-loop-status-claim`
- **`docs/install.html` still says “In coordinator repos (term)”** — a leftover from the `.term/` →
  `.goal-loop/` rename. → `install-doc-term-leftover`
- **`docs/install.html` lists 17 env vars; README lists 18.** `GOAL_LOOP_ALLOW_PROTECTED_ROOT` is missing from
  the install page. (The gated coverage check only reads `docs/config.html`, so nothing catches this.)
  → `install-doc-term-leftover`
- **`bun run diag` in a worktree reports zero artifacts**, because it defaults to `<repo>/.goal-loop/diagnostics`
  and runtime state lives in the main checkout. Not wrong, but the zero reads as “nothing ever happened”.
  → `worktree-runtime-state-invisible`
- **The install page opens with “no build step and no internet”** for viewing docs, then immediately gives a
  `curl | sh` install. Both are true in their own context; a stranger reads them as contradictory.
  Minor wording fix, folded into `install-doc-term-leftover`.
- **`install.sh` has more escape hatches than the docs mention** (`GOAL_LOOP_SOURCE`, `GOAL_LOOP_REF`,
  `GOAL_LOOP_BIN_DIR`, `GOAL_LOOP_NO_RUN`). Not a defect; worth a line on the install page.

## 4. The tests themselves

- **Reachability: 0 of 165 `src/` files are unreachable from a test import.** Transitively, the suite covers
  every source file. That is a genuinely strong result.
- **Direct imports: 118 of 165 files are imported directly by a test; 47 only transitively.** The 47 are the
  facade-linked modules (TUI views, controller submodules, harness). The gap is not coverage, it is that a
  facade could be rewired to a different implementation and only transitive behavior would notice. → `facade-import-surface-smoke-test`
- **Syntactic tautologies: 0.** No `expect(X).toBe(X)`-style assertion exists (scanned every test file).
- **`toBeDefined`-only assertions: 140.** Most are legitimate existence guards before a later assertion, but
  the count is high enough to deserve a case-by-case look; this audit did not classify all 140.
- **The known weak spots are semantic, not syntactic.** `test/core/constants.test.ts` re-asserts relationships
  between constants (`> 0`, `< 1`) after pinning their values; `test/rubric/rubric-tui.test.ts` pins
  `COPY_ACK_MS` to 1600, which duplicates the definition; `test/plugin/cold-replay.test.ts` reconstructs the
  host's divider expression locally. Each is a deliberate contract pin, not a bug — but they cannot catch the
  upstream changing, and the audit records them as such.
- **The TUI mount/app glue has no harness.** That is the named unlock behind the 11 residual source-text pins in
  `script/gate/src-read-lint.ts`. → `tui-mount-harness`

## 5. What the learnings journal says

891 entries: 180 armed, 175 terminal (112 achieved, 57 cleared, 6 failed), 175 session outcomes, 22 loop
iterations, 339 turn verdicts (196 met, 143 not_met).

Recurring `not_met` themes, counted by keyword in the verdict reasons:

| Theme | Mentions | Reading |
| --- | ---: | --- |
| commit / landing evidence | 46 | the agent finished work without a visible commit or merged lease |
| zero-tool turns | 37 | state inspection instead of production; the zero-tool met-rejection exists for this |
| “no evidence of work” | 37 | the same failure seen by the judge before the gate |
| verification | 20 | a claim without a fresh scoped command output |
| quota / free usage limit | 12 | the judge's model hit the account limit |

The six failed goals were all evaluator-side: free usage limit or “unreadable verdict after 3 attempts”
(an empty judge reply). That is provider/model state, not a goal-loop logic bug, and the current code already
pauses with a diagnostic instead of spinning.

What would close these:
- The commit and verification themes are already the loudest rules in the evaluator rubric; the journal says
  they still recur, so the remaining lever is the **zero-tool turn**: it is the one shape the harness can
  recognize mechanically before the judge even runs (it already downgrades a first-turn `met` with zero tools).
- The quota theme needs model choice, not code: a separate `evaluator.model` or a quota-aware wake (the work
  loop already rotates a dead model; plain `/goal` does not).
- The learnings are currently read only inside the goal that wrote them. Cross-session aggregation
  (`outcome-telemetry.ts` does it for prompts) is never surfaced to a human. → `learnings-digest-in-diag`

## 6. Filed backlog items

`cap-wall-headroom`, `facade-import-surface-smoke-test`, `macos-bsd-ci-job`, `setup-composition-root-split`,
`advancement-ledger-tail-read`, `learnings-digest-in-diag`, `readme-loop-status-claim`,
`install-doc-term-leftover`, `worktree-runtime-state-invisible`, `tui-mount-harness`, `judge-independence-default`.

Each carries its finding, the proposed improvement and concrete evidence in `docs/improvement-backlog.json`.
