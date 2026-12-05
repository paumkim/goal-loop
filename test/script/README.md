# test/script/

Files in `test/script`.

| File | What it is |
| --- | --- |
| `build-check-readonly.test.ts` | `build --check` is a read-only gate. |
| `build-freshness.test.ts` | The TUI artifact gate. |
| `clear-caches-safety.test.ts` | Safety tests for script/diag/clear-caches.ts. |
| `coordinator-bench.test.ts` | Integration tests for script/diag/coordinator-bench.ts. |
| `diagnostics-summary.test.ts` | Unit tests for the read-only diagnostics report. |
| `dist-tracked.test.ts` | Regression guard from the session-history audit: a past cleanup goal deleted the shipped TUI artifact (`dist/tui.js`, 8506 lines) from a submitted… |
| `invariant-sweep.test.ts` | Unit tests for `script/gate/invariant-sweep.ts` pure helpers and CLI behavior. |
| `list-backups-path.test.ts` | Regression tests for listBackups path handling in bin/goal-loop.mjs. |
| `model-switch.test.ts` | Unit tests for model-reference parsing, catalog resolution, request body and top-level tab selection. |
| `render-scripts.test.ts` | Smoke tests for the standalone render scripts (`script/render/render-dialog.tsx`, `script/render/render-history.tsx`). |
| `retired-loop-frames.test.ts` | The standalone render scripts paint the shipped goal TUI for manual review. |
| `updates.test.ts` | Tests for the update system in bin/goal-loop.mjs: channel resolution from GitHub, preferences stored in plugins[].options.update, and the surgical… |

> Generated index. Descriptions come from each file's own header; update the header when the file changes responsibility.
