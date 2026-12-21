## Bounded research-mode cleanup

**Behavior change:** The work watcher now bounds the research-only mode cleanup host call with the same timeout as other probe and wake host calls. A hung cleanup no longer holds the watcher re-entrancy guard forever; it leaves the implementation wake owed so the next tick retries instead of sending while research mode is still active.

**Test:** `test/plugin/work-loop.test.ts` covers a hung first cleanup followed by a successful retry on the next tick.
