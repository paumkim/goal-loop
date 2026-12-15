# Specs

This directory is the authority map for the repository's promises. It does not restate behavior:
each concern below names the file that owns it, so a reader can find the current truth and an editor
can tell where a change belongs.

## Authority map

| Concern | Owning file or directory |
| --- | --- |
| Current acceptance criteria and current behavior | `SPEC.md` |
| Frozen verification contract | `SPEC.md` ("Verification notes", "Appendix A") |
| Per-slug append-only workstream notes | `SPEC.md` (`per-slug-workstreams` region) |
| Historical workstream log, verbatim | `specs/archive/workstreams.md` (formerly `SPEC-workstreams.md`) |
| Decisions and their rationale | `docs/adr/` |
| Current-state notes that are not acceptance criteria | not yet created; interim owner is `docs/` |
| Install, quickstart, command and config reference | `README.md`, `docs/install.html`, `docs/config.html` |
| Agent rules and coordinator protocol | `AGENTS.md`, `docs/parallel-work.md`, `docs/judge-flow.md` |
| Gate contract and executable chain | `package.json` (`check`), `script/README.md` (catalog) |
| Site pages, runbooks, audits and assets | `docs/` (see `docs/README.md`) |
| Contribution, release and PR rules | `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md` |

## Rules

- `SPEC.md` is the live spec; the archive is history and is not edited to follow renames.
- Add prose to `SPEC.md` only inside your own per-slug anchor — or skip the file entirely: a note at
  `.goal-loop/spec-pending/<slug>.md` satisfies the SPEC gate and merge-next's `docs-auto` folds it into
  your anchor, then deletes it (every other committed note is drained into its own anchor at the same
  merge, so a note whose lease merged under another filename is never stranded; untracked notes stay). `SPEC.md` is capped at 2,070 lines; above the 1,900-line archive
  threshold the oldest per-slug blocks rotate into `specs/archive/workstreams.md` down to 1,750 lines
  automatically (`spec-anchors` / merge-next's `docs-auto`) — never rotate or hand-edit by hand.
- When a path above moves, update this map in the same change set.
