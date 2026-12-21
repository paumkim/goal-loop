## Research-mode mutation ordering without head-of-line blocking

**Behavior change:** Durable research-mode mutations use shared per-storage, per-session intent sequencing. Storage calls start immediately, so a hung earlier remove does not prevent a later cleanup retry. When an older call settles after a newer mutation, the latest intent is reapplied. Reads use the latest completed intent while older calls remain pending and fail closed while the latest call is still pending. This replaces the serialization-only approach, which could wedge retries behind a hung remove.

**Test:** `test/runtime/session-reports.test.ts` covers a late remove after activation, a late activation after deactivation, and a successful retry while the first remove remains pending, including reads during those overlaps.

**Limit:** `StoragePort` has no atomic compare-and-remove. A storage implementation that applies a side effect and then never settles cannot be repaired by this layer; that residual durability risk remains outside the settled-call ordering guaranteed here.
