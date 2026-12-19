# Contributing

## Setup

A clean machine needs the toolchain the CI job pins (`.github/workflows/check.yml`):

- `bun` 1.4.2 (the `packageManager` pin in `package.json`; the `dist` byte-compare gate was verified with it)
- `node` >= 22 (`engines.node`; the shipped `bin/goal-loop.mjs` runs under Node)
- `git` with full history (no `--depth` clone: `docs:check` derives stamps and changelog rows from `git log`)
- `jq` for the coordinator flow (`packages/coordinator/bin/coordinator`)
- OpenCode >= 2.0.29 to run the plugin itself

```sh
git clone https://github.com/paumkim/goal-loop
cd goal-loop
bun install --frozen-lockfile
bun run check        # typecheck, shell syntax, tests, dist, TUI, docs, invariant, version, spec, wiring
```

`bun test test/<folder>/<name>.test.ts` runs one suite. To wire the plugin into OpenCode, run
`install.sh` (see `README.md`) or copy `opencode.json.example`.

Never edit `tui.ts` or `dist/`: `bun run compile` rebuilds `dist/tui.js` after a `src/tui.tsx` change
(`bun run selfcleanup` runs it automatically when TUI sources changed).

## Branching and commits

Never commit to `dev` or `main`. In this coordinator repo:

1. `coordinator claim <slug> --agent <you> --paths <scope>` — work only in the resulting `wt/<slug>`
   worktree.
2. Commit there with a `type(scope): summary` message. Types are `feat`, `fix`, `docs`, `chore`,
   `refactor` and `test`; the scope is optional and is a single package or area name. Say why the
   change matters, not only what moved.
3. `coordinator submit` — checks claimed paths against the commits; the lease is merge-ready, not done.
4. On the merge wake, run `coordinator merge-next --wait --target <slug>` from the main repo.
   `submit` alone is not done: done means the lease is merged and its worktree is gone.

If `dev` moved while you worked, rebase `wt/<slug>` onto `dev`, re-run the full gate and retry.

## Change rules

- Smallest change that solves the task; plain control flow over new abstractions; no drive-by edits.
- Judge on fresh evidence: quote current command output, never prior narration.
- Changes under `src/core/` or `src/runtime/` must include a SPEC update (`SPEC.md`, or a
  `.goal-loop/spec-pending/<slug>.md` note) and a changelog update (`docs/changelog.html`, or a
  `.goal-loop/changelog-pending/<slug>.md` note) in the same change set (`check:invariant`). Append
  SPEC prose only inside your own per-slug anchor with
  `bun script/diag/spec-anchors.ts ensure <slug>` / `append <slug> <file>`.
- `SPEC.md` is capped at 2,070 lines — never hand-rotate: `spec-anchors ensure`/`append` and
  `merge-next`'s docs-auto archive the oldest per-slug blocks into `specs/archive/workstreams.md`
  automatically when the cap is exceeded.
- Regenerate `docs/changelog.html` with `bun run docs:once` after committing docs page changes
  (`bun run selfcleanup` runs that refresh, plus the backlog upsert, conditional TUI rebuild,
  touched-path hygiene and ledger compaction, automatically); `bun run docs:check` must stay green.

## Releases

Release pins live in `package.json`. `bun run release patch` (or `minor`/`major`/`x.y.z`) bumps
the version, runs `bun run release:prepare` to rewrite the pins, gates with `bun run check`, and
lands on `dev`; `bun run release publish` promotes to `main`, tags, pushes and creates the GitHub
release. `check:version` fails on pin drift. `bun run docs:once` refreshes page stamps and the
changelog from `git log`. The current release procedure is at the top of `RELEASE-CHECKLIST.md`;
the rest of that file is the frozen 1.1.0 record. Releases are GitHub-only. Do not run `npm publish` or configure npm registry
credentials; `npm pack --dry-run` remains an artifact integrity check, not a publishing step.

## Pull requests

- One concern per change, tied to a lease slug.
- Keep the description short and in your own words; long generated write-ups are ignored on review.
- Report the full `bun run check` tail (or the focused suite plus the full gate) as evidence.
- Update the docs that describe changed behavior; when the tree layout changes, update the
  `README.md` Repository map, `docs/README.md` and `AGENTS.md` in the same change.
