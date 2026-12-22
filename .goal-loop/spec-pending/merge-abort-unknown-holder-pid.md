## Merge abort fails closed on unknown holder evidence

**Behavior change:** `merge-abort` now treats missing, malformed, conflicting, or invalid state/holder slugs and PIDs as unknown instead of proof that cleanup is safe. It reads holder-only records when the state mirror is stashed, falls through empty holder records to the legacy record, and holds the merge flock during cleanup when available so a concurrent merge cannot publish a new scratch after the holder check.

**Test:** `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` covers malformed and missing PIDs, invalid and conflicting slugs, mismatched PIDs, holder-only live/dead records, empty-holder legacy fallback, and merge-lock contention. No-lock and proved-dead cleanup remain covered.
