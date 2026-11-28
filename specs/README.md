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
| Historical workstream log, verbatim | `SPEC-workstreams.md` (moving to `specs/archive/workstreams.md`) |
| Decisions and their rationale | `specs/decisions/` (planned) |
| Current-state notes that are not acceptance criteria | `specs/current/` (planned) |
| Install, quickstart, command and config reference | `README.md`, `docs/install.html`, `docs/config.html` |
| Agent rules, coordinator protocol and gate contract | `AGENTS.md`, `docs/parallel-work.md`, `docs/judge-flow.md`, `package.json` |
| Automation catalog | `scripts/README.md` (moving to `script/README.md`) |
| Site pages, runbooks, audits and assets | `docs/` (see `docs/README.md`) |
| Contribution, release and PR rules | `CONTRIBUTING.md`, `RELEASE-CHECKLIST.md` |
| Reorganization plan and phase order | `docs/reorganization-plan.md` |

## Rules

- `SPEC.md` is the live spec; the archive is history and is not edited to follow renames.
- Add prose to `SPEC.md` only inside your own per-slug anchor; rotate the oldest "Recent workstreams"
  blocks into the archive first, since `SPEC.md` is capped at 2,070 lines.
- When a path above moves, update this map in the same change set.
