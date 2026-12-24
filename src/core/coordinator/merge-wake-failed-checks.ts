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

/**
 * Degraded-ledger variant of the merge-turn wake. When the advancement ledger could not be
 * read completely, "no failed checks found" is not proof that the last attempt was clean: a
 * dropped span may have held the latest verdict. The wake keeps the merge-turn prefix (so
 * re-reads stay verbatim) and asks for the checklist to be re-run instead of claiming either
 * outcome.
 */
export function mergeTurnWakeTextWithUnverifiedChecks(slug: string, bin: string, mainRepo?: string): string {
  return `${MERGE_WAKE_PREFIX}${slug}. The advancement ledger could not be read completely, so a failed check from the last attempt may be hidden. Before merging, re-run the advancement checklist on the lease and fix anything that fails. Then run \`${bin} merge-next --wait --target ${slug}\`${mainRepo ? ` from the main repo at \`${mainRepo}\`` : " from the main repo"}. The lease stays submitted; merge reads branch tip; no re-submit needed. Then confirm the lease is done with \`${bin} status --json --all\`. A submitted lease is only merge-ready, not done.`
}
