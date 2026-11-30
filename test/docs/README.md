# test/docs/

Files in `test/docs`.

| File | What it is |
| --- | --- |
| `docs-coverage.test.ts` | Docs coverage gate — the narrow, named check the /loop armed for the docs workstream. |
| `docs-line-refs.test.ts` | Docs citation guard. |
| `docs-search-unique-id.test.ts` | Regression guard for the duplicate `id="search"` in docs/index.html: app.js used getElementById("search") and got the <section>, so the first… |
| `docs-watch-helpers.test.ts` | Unit tests for the pure helpers inside `script/gate/docs-watch.ts` (changelog-row derivation, stamp/freshness verdicts, failure formatting). |
| `docs-watch.test.ts` | — |
| `improvement-backlog.test.ts` | — |
| `over-engineering-checklist.test.ts` | Checklist closure guard. |
| `retired-loop-doc-claims.test.ts` | The published current docs must not present retired judge-driven-loop names as live config or behavior. |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
