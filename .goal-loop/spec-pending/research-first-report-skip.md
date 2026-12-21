---
slug: research-first-report-skip
---

## research-first-report-skip (2026-12-21)

**Behavior change:** In `src/plugin/hooks/events.ts`, the post-filing generation check in
`captureSessionReport` was removed. After `onResearchReport` successfully files a research
finding, the session report is now always forwarded to the work watcher via `onSessionReport`.

**Problem:** When a wake prompt deactivated the research mode (bumping the generation) during
the async file operation, the generation check after `onResearchReport` failed and returned
early, skipping `onSessionReport`. The work watcher never received the report, so
`handleWorkReport` never set the `flowFallback` to `maintainFlow`. The next wake resolved the
flow from config (still `research-first`) and started research over instead of implementing.

**Fix:** The generation check before `onResearchReport` (which guards against stale turns)
is sufficient. Once the finding is filed, the report must reach the watcher so the flow
fallback can be set and the implementation phase can begin.

**Test:** Added `test/plugin/event-pump-prune.test.ts` case "a filed research finding still
reaches the watcher when research mode clears mid-capture".
