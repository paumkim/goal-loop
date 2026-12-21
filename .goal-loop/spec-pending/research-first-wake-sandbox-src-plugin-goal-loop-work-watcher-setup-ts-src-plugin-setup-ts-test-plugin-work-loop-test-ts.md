---
slug: research-first-wake-sandbox-src-plugin-goal-loop-work-watcher-setup-ts-src-plugin-setup-ts-test-plugin-work-loop-test-ts
---

## research-first-wake-sandbox (2026-12-21)

**Behavior change:** Synthetic work-loop wakes can bypass the prompt hook that cleared research-only mode. The watcher now clears the research-mode marker immediately before implementation wakes, while research-first retries without a report keep the read-only sandbox.

**Fix:** The post-research implementation cycle can claim, edit, and run verification instead of remaining read-only and repeating web research. A stale-arm check prevents an old wake from being sent if the session is re-armed during cleanup.

**Test:** `test/plugin/work-loop.test.ts` covers research retry preservation and implementation-wake cleanup.
