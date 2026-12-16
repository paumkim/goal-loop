# Docs

This directory holds project documentation.

## What belongs here
- User-facing guides, architecture notes, and maintenance/runbook docs.
- Keep docs close to the behavior they describe and update them with code changes.

## Groups

| Group | Files | Purpose |
| --- | --- | --- |
| Published site | `index.html`, `install.html`, `architecture.html`, `runtime.html`, `config.html`, `core.html`, `changelog.html`, `qa.json`, `styles.css`, `app.js`, `assistant.js`, `.nojekyll` | Generated from git history and source; `bun run docs:check` gates their freshness. `assistant.js` is the client-side docs assistant, docked on every page; `qa.json` is the curated Q&A snapshot synced from the docs backend at deploy time. `app.js` also does client-side navigation so the assistant survives page changes. |
| Runbooks | `parallel-work.md`, `judge-flow.md`, `wiring-audit.md`, `harness-providers.md`, `workspace-dashboard.md` | Protocol and audit records; edited by hand alongside the behavior they describe. |
| Decisions | `adr/*.md` | Architecture decision records: the context, decision and consequences behind structural choices, starting with `0001-vertical-slice-boundaries.md`. Edited by hand. |
| Audits | `audits/over-engineering-checklist.md`, `audits/full-audit-2026-11-28.md`, `audits/repo-gap-audit-2026-12-08.md`, `audits/efficiency-audit-2026-12-12.md` | Finding records and terminal dispositions; edited by hand. The over-engineering checklist is guarded by `test/docs/over-engineering-checklist.test.ts`. |
| Backlog | `improvement-backlog.json` | Live improvement items and their dispositions; upserted by `script/diag/backlog-harvest.ts --apply` and edited by hand. The frozen historical ledger is `specs/archive/improvement-backlog.json`. |
| Assets | `assets/*.png`, `assets/*.svg` | Screenshots and diagrams referenced by the project README and the published site. |
| Index | `README.md` | This map. |

Site pages are refreshed by `bun script/gate/docs-watch.ts once`; runbooks are not generated, so they
carry no stamps and are safe to edit directly. The canonical script catalog lives in
`script/README.md`.

## Maintenance
- Prefer small, factual docs over stale long-form prose.
- When behavior, setup, or workflows change, update the relevant doc in the same change.
- Link important docs from the project README if one exists.
