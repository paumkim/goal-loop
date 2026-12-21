## Shared research-mode generations

**Behavior change:** Research-mode generation state is now shared per storage and session across store instances. Every successful mutation or repair write advances it, so a deactivate/activate cycle through another store invalidates terminal captures even when the final mode is again `research-first`; stale findings cannot be filed into a newer research phase.

**Test:** `test/runtime/session-reports.test.ts` covers cross-store same-mode mutations and repair writes. `test/plugin/event-pump-prune.test.ts` proves that a same-mode research restart during context capture suppresses the stale filing.
