# Repository reorganization plan

This is the working plan for the tree reorganization. It lives in the tree so the target shape, the
split map and the phase order are findable rather than existing only in chat. Update it in each
phase as paths actually change.

> **Status (2026-11-29):** all phases, including the Group 2 source/test retarget, landed on `dev`. The handoff below is a completed historical record. A final readability pass (`repo-folder-structure-human-readable`) moved the loose `test/*.test.ts` files into named topic folders and added `STRUCTURE.md`.

## Progress

- Phase 4 — done (2026-11-29, `repo-folder-structure-human-readable`): the 34 loose test files at the root of `test/` moved into `core/`, `docs/`, `plugin/`, `prompter/`, `release/`, `rubric/`, `runtime/`, `script/` and `spec/`. Relative imports and `import.meta.dir` depths were retargeted; three `file.ts:N` citations in `SPEC.md` were updated. `STRUCTURE.md` adds the plain-language tree map; README, AGENTS and this plan link it. Full `bun run check` green (2901 tests, 0 fail, wiring 38/38).
- Accepted deviation for phase 4: the loose files at the root of `src/` and the root-level `.md` docs were deliberately NOT moved. `script/gate/build.ts` pins `src/tui.tsx`, `package.json` pins the root entry facades, and gates pin the root docs; moving them would break the published package and the checks. `STRUCTURE.md` explains each of those exceptions.

- Phase 1 — done: root maps, `CONTRIBUTING.md`, `bunfig.toml`, `specs/README.md` and this plan.
- Phase 2 — done: workstream log archived, checklist moved to `docs/audits/`, screenshots moved to
  `docs/assets/`, README URLs and path pins retargeted.
- Phase 3 — done: `scripts/` → `script/` regroup into `gate/`, `render/`, `release/`, `diag/`;
  package, docs, release checklist and coordinator paths retargeted. No compatibility shim.

## Accepted deviations

- Group 2 skipped the optional deeper `src` regroup into `core/{config,dossier,attestation,history,
  judge,wire}/` and `runtime/evaluator/`. The oversized files are already split into domain dirs with
  thin re-export facades at the old paths; extra facade layers would multiply cross-owner wiring and
  doc retargeting with no gate benefit. This is final.

## Historical post-merge handoff to Group 2 (completed)

After this lease lands, Group 2 owns the final retarget pass for the source-split path pins:
`test/docs-*.test.ts`, `test/name-fields.test.ts`, `script/gate/wiring-audit.ts` (redirect `pattern()`
at the new module homes), SPEC "Appendix A" refs, and `docs/changelog.html` regeneration. Group 1's
tree is green on its own paths; the retarget follows the source split onto `dev`.

Forced deviation: Group 1 also retargeted `scripts/` import and fixture paths in Group 2's test files,
because those imports are a TypeScript compile error in the renamed tree and `bun run check` gates the
merge. Those edits are path-only; Group 2 owns any further changes to those files. `test/docs-line-
refs.test.ts` CANDIDATE_DIRS was retargeted to `script` only by the landed reorg; no further action remains.

## Ownership

- **Group 1 — Foundation & Docs** (lease `repo-reorg-foundation`): root map files, `SPEC.md`,
  `SPEC-workstreams.md`, `specs/`, `docs/`, `checklist/`, `assets/`, `scripts/` → `script/`,
  `RELEASE-CHECKLIST.md`, `packages/coordinator/bin/coordinator`, and the listed path-pinning tests.
- **Group 2 — Code** (lease `repo-reorg-code`): `src/`, `dist/`, `bin/`, and every test file not owned
  by Group 1, including `test/docs-line-refs.test.ts`.
- `prompts/` and the rest of `packages/coordinator/` are unchanged by this plan.

## Target tree

```text
.
├── README.md, AGENTS.md, CONTRIBUTING.md, bunfig.toml, package.json
├── SPEC.md
├── specs/
│   ├── README.md              # authority map: concern -> owning directory
│   ├── current/               # current-state notes that are not acceptance criteria
│   ├── decisions/             # decision records
│   └── archive/
│       └── workstreams.md     # was SPEC-workstreams.md
├── script/
│   ├── gate/                  # build, docs-watch, invariant-sweep, spec-check,
│   │                          # tui-load-check, version-pins, wiring-audit
│   ├── render/                # render-*, render-fixtures, width-flag, positive-finite
│   ├── release/               # e2e, e2e-lib
│   └── diag/                  # clear-caches, coordinator-bench, diagnostics-summary,
│                              # rearm, spec-anchors, todo-triage-audit
├── src/
│   ├── plugin/                # top-level plugin wiring
│   ├── core/                  # pure, fs reads only — prefix kept
│   ├── runtime/               # stateful — prefix kept
│   ├── tui/                   # TUI surfaces and render helpers
│   └── prompter/              # autonomous work loop
├── docs/
│   ├── (site pages at root)
│   ├── parallel-work.md, judge-flow.md, wiring-audit.md, todo-comment-triage.md
│   ├── audits/
│   └── assets/
├── prompts/, bin/, dist/, packages/coordinator/   # unchanged
└── test/
```

## Split map

| From | To |
| --- | --- |
| `README.md` dev/release/PR rules | `CONTRIBUTING.md` |
| Path and authority maps | `README.md` "Repository map", `specs/README.md`, `docs/README.md`, `AGENTS.md` |
| `SPEC-workstreams.md` | `specs/archive/workstreams.md` |
| `checklist/over-engineering-checklist.md` | `docs/audits/over-engineering-checklist.md` |
| `assets/*.png` | `docs/assets/` (four README `raw.githubusercontent.com` URLs updated) |
| `scripts/{build,docs-watch,invariant-sweep,spec-check,tui-load-check,version-pins,wiring-audit}.ts` | `script/gate/` |
| `scripts/render-*.tsx`, `render-fixtures.ts`, `width-flag.ts`, `positive-finite.ts`, `render-theme.ts` | `script/render/` |
| `scripts/e2e.ts`, `e2e-lib.ts` | `script/release/` |
| `scripts/{clear-caches,coordinator-bench,diagnostics-summary,rearm,spec-anchors,todo-triage-audit}.ts` | `script/diag/` |
| `scripts/README.md` | `script/README.md` |
| Group 1 test files | stay in `test/`; pins updated in place |
| Group 2 source files | `src/{plugin,core,runtime,tui,prompter}/`; tests grouped to match |

## Phase order

1. **Foundation** — baseline `bun run check`; add `README.md` "Repository map", `CONTRIBUTING.md`,
   `bunfig.toml`, `specs/README.md` and this plan; point `AGENTS.md` at the maps. No file moves.
   Verify `bun run check:spec && bun run docs:check`.
2. **Archive + audits** — move `SPEC-workstreams.md` → `specs/archive/workstreams.md`,
   `checklist/over-engineering-checklist.md` → `docs/audits/`, `assets/*.png` → `docs/assets/` and
   rewrite the four README screenshot URLs. Update the pins in `test/spec-role-split.test.ts` and
   `test/over-engineering-checklist.test.ts`, the `SPEC.md` pointer text, and the `docs/README.md`
   and `README.md` maps. Group 2 adds `docs/audits/` to `EXCLUDED_PREFIXES` in
   `src/core/telemetry/todo-candidates.ts`. Verify focused tests, then full `bun run check`.
3. **Script reorg** — rename `scripts/` → `script/` and group into `gate/`, `render/`, `release/`,
   `diag/`; update `package.json`, `script/README.md`, `AGENTS.md`, `docs/README.md`,
   `version-pins.ts` `PIN_PATHS`, `docs-watch.ts` literal `scripts/` strings, the listed tests,
   `RELEASE-CHECKLIST.md` and `packages/coordinator/bin/coordinator`. Keep the
   `mkdtempSync(path.join(root,"dist",".build-"))` line in `build.ts` byte-identical. No `scripts/`
   compatibility shim; remove the old directory. Verify `bun run check:shell` and the full gate.
4. **Group 2 source/test splits and oversized-file splits** — owned by Group 2.
5. **Docs/changelog batch** — regenerate with `bun run docs:once` on every commit that moves docs
   pages.
6. **Handoff and landing (completed)** — Group 1 sent Group 2 the moved-path list, the new
   `script/diag/spec-anchors.ts` path, the `CANDIDATE_DIRS` entry for `test/docs-line-refs.test.ts`
   and the SPEC pointer text not to overwrite; both groups rebase onto current `dev`, re-run the
   full gate, submit and `merge-next`.

## Gates to respect

- `SPEC.md` is capped at 2,070 lines (`test/spec-role-split.test.ts` · `SPEC.md stays a compact live spec`); rotate the oldest
  "Recent workstreams" blocks into the archive before adding prose.
- Use `bun script/diag/spec-anchors.ts` with `ensure <slug>` / `append <slug> <file>` so SPEC notes
  live in the owning slug's block and rebase cleanly.
- `docs/changelog.html` is regenerated by `bun run docs:once`; `bun run docs:check` must stay green.
- `check:invariant` requires `SPEC.md` + `docs/changelog.html` only for `src/core` / `src/runtime`.
