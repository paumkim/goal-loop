# Scripts

One home for every repo-level automation. Scripts are not shipped except `script/gate/secret-scan.ts`,
which `package.json` includes for the plugin's host-hook pre-flight; the rest of `script/` is absent from
`package.json` `files`. Scripts exist to keep the gate, releases and debugging repeatable. Every script
lives in exactly one group below and is linked from this file.

## Gate — `script/gate/`, run by `bun run check` and CI

| Script | Job |
| --- | --- |
| `bloat-budget.ts` | Hard caps on tracked files, tests, live markdown and source lines, and changelog bytes; over cap forces cleanup or a deliberate raise. `markdownLines` excludes the verbatim history archive under `specs/archive/`, which is append-only and rotation-grown, not live context. |
| `prompt-budget.ts` | Caps and anti-pattern checks for the prompt surfaces (core prompts, harness instructions, AGENTS.md, skills, judge flow): per-group line budgets, cross-surface duplicate prose lines, and booster/ritual phrases; `report` prints the table with details. |
| `codequality.ts` | Zero-dependency complexity caps for `src/` (cognitive/cyclomatic, nesting, path estimate, exits, function count); `report` prints the table. |
| `advancement-comparison.ts` | Before/after metric comparison between two git refs (tests, bloat, codequality, prompt-budget) with improved/regressed/unchanged verdicts and `needsImprovement` (regressions plus metrics at or over 90% of cap); called by `advancement-checklist` and printed by merge-next / `coordinator checklist`. |
| `build.ts` | Compile `src/tui.tsx` into `dist/tui.js`; `--check` fails on a stale artifact. |
| `check-runner.ts` | The `bun run check` entry point: runs `check:dist`, `check:tui`, `check:invariant` and `check:harness-compatibility` serially, then overlaps the proven read-only steps (classification recorded in the file header) in a bounded parallel batch started with `check:spec`; only failing gates keep their captured output (a green batch prints one summary line), and parallel failures exit with the first failing gate's code in chain order. |
| `harness-compatibility.ts` | Automatic compatibility check for detected harness providers: detection, one bounded detailed version probe per provider, and the shared evaluator. Missing optional providers are informational/skipped; no detected providers prints a skipped message and exits 0, while detected incompatible or unknown providers print named checks/remediation and exit 1. Wired as `check:harness-compatibility` immediately after `check:invariant` and as the maintain belt's `compatibility` step. |
| `script/check-boundaries.mjs` | Fail when the `src/` import graph crosses upward or between sibling layers (CONVENTIONS.md, ADR 0001); enforced by `test/script/check-boundaries.test.ts` in the suite and standalone as `bun run check:boundaries`, deliberately not chained into `bun run check` so the suite does not run twice. |
| `docs-watch.ts` | Derive changelog rows and page stamps; `check` fails when they are stale. |
| `docs-auto.ts` | Insert a factual `behavior-change: <slug>` note when absent, ensure a per-slug SPEC anchor and fold a `.goal-loop/spec-pending/<slug>.md` note into it (deleting the pending file), drain every other committed pending note into its own anchor the same way (so none is stranded when a lease merged under another filename; untracked notes are left alone), auto-archive the oldest per-slug SPEC blocks to `specs/archive/workstreams.md` when SPEC.md passes its 1,900-line archive threshold (down to 1,750; hard cap 2,070), and rotate the live changelog's oldest notes to `specs/archive/changelog-behavior-changes.html` when it passes its archival threshold; `coordinator merge-next` calls it on the merged tree, commits the result, then runs `docs-watch.ts once`. No hand editing required. |
| `invariant-sweep.ts` | Require `SPEC.md` (or a `.goal-loop/spec-pending/<slug>.md` note) + `docs/changelog.html` (or a changelog-pending note) beside shipped behavior changes. Honors `GOAL_INVARIANT_BASE` for CI push ranges. |
| `secret-scan.ts` | Fail when a credential shape (PEM private key, provider token, JWT, URL password) appears in the tracked tree; exact fake fixtures are allowlisted and findings print masked values only. |
| `spec-check.ts` | Compute pack/test counts at gate time; never writes a marker. |
| `src-read-lint.ts` | Fail when a new test reads `src/` as text without an inventoried allowlist entry, or an inventoried entry stops reading it; wired into `bun run check` as `check:src-reads`. |
| `tui-load-check.ts` | Load the built TUI entry to catch wiring errors a typecheck misses. |
| `selfcleanup.ts` | The manual housekeeping, automated: advancement-ledger compaction (aligned tail kept, prefix archived verbatim), backlog `--apply` upsert, draining the cross-repo feedback inbox into the backlog with provenance, docs refresh, TUI rebuild when its sources changed, error-class hygiene over touched paths, a 30-day prune of stale diagnostics/handoff notes, a repack of loose git objects past 1,000 (reachable objects into the main pack, unreachable into a cruft pack, loose copies dropped only after they are packed — never a reflog expiry or object prune), a 12-hour `opencode-tmp` prune of direct regular files in `/tmp/opencode` after a bounded open-file check, and a 24-hour prune of stale test scratch dirs in the OS temp dir (this repo's mkdtemp families only, never symlinks). Dry-run by default; `bun run selfcleanup` applies. Not in the `check` chain (it mutates by design); `merge-next` preflight runs its ledger step under the merge lock and the work belt's first step runs the full apply. |
| `opencode-tmp-prune.ts` | The 12-hour `opencode-tmp` policy and safe plan/apply for immediate regular files in `/tmp/opencode`: bounded `lsof -nP -F n -V +D` open-file discovery, current-user and real-directory checks, strict age cutoff, symlink/directory/nested-file exclusion, and an apply-time re-check. Unknown open-file status skips deletion; the existing 24-hour OS-temp scratch prune remains separate. |
| `feedback-inbox.ts` | The cross-repo feedback inbox (`${XDG_STATE_HOME:-~/.local/state}/goal-loop/feedback.jsonl`): path resolution, the one-line entry format, the read that counts malformed lines instead of dropping them, the consume-move the drain uses (deleted only after every entry was filed), and the entry-to-backlog-item mapping (id from the text so repeats upsert, provenance in `context`). Written by `goal-loop feedback` from any project; drained by `selfcleanup`'s `feedback` step in this repo. |
| `version-pins.ts` | Fail when README/install/CLI release pins drift from `package.json`. |
| `wiring-audit.ts` | Pin config fields, env vars and command/route wiring to real consumers; retired surfaces, legacy names and TUI error guards stay retired. |

`bun run check` is the single entry point. CI and `coordinator merge-next` both call it, so a
change that bypasses a local run still meets the same gate before landing.

## Release — `script/release/`, run deliberately

| Script | Job |
| --- | --- |
| `release.ts` | One-command release (`bun run release`): `patch\|minor\|major\|x.y.z` bumps `package.json`, rewrites the pins, adds the `release-<slug>` SPEC/changelog pending notes, commits `chore(release): prepare v<version>`, runs `bun run check`, and lands the lease on `dev` via `coordinator claim`/`land --wait`; `publish [--yes]` merges `dev` into `main`, tags `v<version>`, pushes `main` and the tag, and creates the GitHub release. `--dry-run` prints every step. |
| `script/gate/version-pins.ts --write` | Rewrite every release pin from `package.json` (`bun run release:prepare`). |
| `e2e-lib.ts` | Pure helpers kept from the retired e2e runner; unit-tested by `test/release/e2e-lib.test.ts`. |

## Docs deploy helper

| Script | Job |
| --- | --- |
| `docs-qa-sync.mjs` | Pull the curated Q&A from the docs backend into `docs/qa.json` before the Pages artifact upload (`.github/workflows/pages.yml`); uses the caller-provided `QA_COOKIE` over HTTPS and keeps the committed snapshot when the backend is unreachable or the cookie is missing. Remote challenge scripts are never executed. |

## Diagnostics and one-offs — `script/diag/`

| Script | Job |
| --- | --- |
| `clear-caches.ts` | Dry-run-first removal of local caches (`--apply` to act). |
| `model-switch.ts` | Quickly switch the model of every top-level tab (`bun run model <provider/id#variant>`), or of named sessions (`set`); `--dry-run` previews. |
| `coordinator-bench.ts` | Stress the coordinator lease/lock paths. |
| `diagnostics-summary.ts` | Summarize diagnostic artifacts (`bun run diag`). |
| `rearm.ts` | Read-only re-anchor audit for the loop re-arm step (`bun run rearm`): prints git/coordinator/check state, writes nothing. |
| `spec-anchors.ts` | Ensure/append per-slug SPEC workstream anchors (zero-line inline anchors); `archive` rotates the oldest blocks into `specs/archive/workstreams.md` down to the 1,750-line keep once SPEC.md passes the 1,900-line threshold (hard cap 2,070). `ensure`/`append` ratchet automatically too. `index` prints each anchor's line range and first line so only the needed block is read. |
| `tabs.ts` | Instant roster of open session tabs (`list`, `count`, `new`, `open`); create or resume a tab in the current project. Run as `bun run tabs`. |
| `workspace-dashboard.ts` | Live terminal dashboard over every auto-discovered repo under the workspace root (branch, dirty/ahead-behind, last commit, worktrees, active coordinator leases; attention-first). Run as `bun run dashboard`; `--once`/`--json` for snapshots, `--init` writes the optional config. See `docs/workspace-dashboard.md`. |
| `todo-triage-audit.ts` | Read-only `TODO` marker triage. |
| `backlog-harvest.ts` | Upsert `TODO` markers into `docs/improvement-backlog.json` (`--apply` writes; dry-run by default). `--add <json\|file\|->` files one hand-written item with schema validation (including optional provenance `source`/`reporter`/`context`) and id/dedupe-key upsert; `bun run backlog:add` is the entry point, and `coordinator feedback "<text>"` fills it from local context. `--candidates` lists open items in triage order: agent-sourced first, then priority. |

## Where the detail lives

The gate contract is `SPEC.md` ("Acceptance criteria") and `docs/wiring-audit.md`. The parallel-work
protocol is `docs/parallel-work.md`; release steps are `RELEASE-CHECKLIST.md`.
