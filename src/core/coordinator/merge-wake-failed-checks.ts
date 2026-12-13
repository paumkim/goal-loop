/**
 * Failed-check variant of the merge-turn wake. `mergeTurnWakeText` says "merge now" for a lease
 * nothing has blocked; once `merge-next` has recorded an advancement verdict of NO for a lease,
 * re-sending "merge now, no pre-checks, first action merge-next" would just re-run the same failing
 * checks. The wake keeps the same merge-turn prefix (so re-reads stay verbatim) but names the failed
 * checks and says to fix them first. The lease stays submitted; merge reads branch tip, no re-submit.
 */
import { MERGE_WAKE_PREFIX } from "./coordinator-wait.ts"

export function mergeTurnWakeTextWithFailedChecks(slug: string, bin: string, failedChecks: readonly string[], mainRepo?: string): string {
  const names = failedChecks.join(", ")
  return `${MERGE_WAKE_PREFIX}${slug}. Not ready to merge: the last merge attempt failed advancement checklist (${names}); those checks are still failing. Do not run merge-next yet. Fix named items in the lease, commit on the lease branch, then re-run \`${bin} merge-next --wait --target ${slug}\`${mainRepo ? ` from the main repo at \`${mainRepo}\`` : " from the main repo"}. The lease stays submitted; merge reads branch tip; no re-submit needed. Then confirm the lease is done with \`${bin} status --json --all\`. A submitted lease is only merge-ready, not done.`
}
