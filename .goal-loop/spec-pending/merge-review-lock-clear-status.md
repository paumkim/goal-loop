## Review release reports merge-lock clear failures

**Behavior change:** `release_merge_lock` now returns nonzero when either live-state restore or `.mergeLock = null` fails. The `--review` path therefore exits 1 instead of reporting a clean review when lock cleanup failed; recorded `mergeLock` and holder evidence remain for recovery. Successful release behavior is unchanged.

**Test:** `test/coordinator/coordinator-merge-safety.test.ts` injects a jq failure only for `.mergeLock = null` on a green `merge-next --review`, proving nonzero status, the warning, preserved holder/state evidence, and a lease that stays submitted.
