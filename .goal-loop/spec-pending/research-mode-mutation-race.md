## Serialized research-mode mutations

**Behavior change:** Durable research-mode activation and deactivation are serialized per session across store instances. A late cleanup can no longer remove a newer activation marker, including after a watcher timeout.

**Test:** `test/runtime/session-reports.test.ts` gates an older remove, starts a newer activation through another store, and verifies the final marker remains `research-first`.
