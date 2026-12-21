---
slug: hygiene-source-symlinks
---

## hygiene-source-symlinks (2026-12-21)

**Behavior change:** Coordinator clean-code hygiene now refuses changed source paths that are symbolic links instead of following them. This covers both `coordinator submit` and the merged-tree advancement checklist, including extensionless paths that would otherwise be classified by reading a link target.

**Fix:** A readable source symlink could expose a file outside the repository or an in-repository sensitive alias to the hygiene script. Submit now keeps the lease claimed and does not execute hygiene; the checklist reports `cleancode=no`. Looped and dangling links retain their existing refusal, and `submit --no-hygiene` remains the explicit submit override while the merged-tree checklist still gates.

**Test:** `test/coordinator/coordinator-submit-scope.test.ts` and `packages/coordinator/test/advancement-checklist.test.ts` cover outside and in-repository symlinks, extensionless classification, and proof that hygiene does not execute.
