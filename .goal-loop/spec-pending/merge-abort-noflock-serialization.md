## Merge abort serializes without flock

**Behavior change:** `merge-abort` now holds the mkdir-based merge lock for the complete cleanup when `flock` is unavailable, including the existing stale-lock recovery rule. A fresh lock owned by another merge refuses cleanup without changing scratch branches or coordinator state; the abort's own lock is removed on success and on early exits.

**Test:** `test/coordinator/merge-done-abort-prefix-and-lock.test.ts` covers a held empty mkdir lock, successful lock release, refusal cleanup, and stale-lock reclamation with `flock` absent from `PATH`.
