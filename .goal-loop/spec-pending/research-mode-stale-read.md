## Research-mode reads retry stale storage snapshots

**Behavior change:** Durable research-mode reads now detect a mutation that starts or completes while `storage.get()` is pending and retry instead of returning the older snapshot. This keeps research-only tool gating fail-closed when activation or deactivation overlaps a read; the existing pending-mutation behavior and settled-call ordering remain unchanged.

**Test:** `test/runtime/session-reports.test.ts` gates a read's captured storage value, completes a cross-store activation, and verifies the read returns the latest mode.
