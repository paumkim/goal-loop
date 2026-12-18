/**
 * Process-wide claim sets: first claimant wins, every plugin copy sees the same set.
 *
 * One host process can run several goal-loop plugin instances (one per working directory),
 * all subscribed to the same event stream, and the host may load the same module more than
 * once (a global config path plus a project config path), each copy with its own module
 * scope. A module-local Set therefore dedupes only within one copy; a claim meant to stop
 * duplicate deliveries across instances must live in a `Symbol.for` registry on `globalThis`,
 * which every copy in the process shares.
 *
 * The set is a bounded FIFO: past the limit the oldest claim is evicted, so after a very long
 * uptime an evicted claim can at worst repeat one delivery, never lose one.
 */

/** One named claim set, shared by every module copy in the process. */
export interface ProcessClaims {
  /** Claim `id`; false when any copy already claimed it (or it was claimed before). */
  claim(id: string): boolean
  /** Give a claim back when the work it guarded did not happen, so a later attempt can claim it. */
  release(id: string): void
}

/**
 * The claim set registered under `key`, created on first use. `key` is a `Symbol.for`
 * registry key: every copy of the calling module must pass the same string, and the plain
 * `Set` stays addressable on `globalThis` under that symbol for tests and diagnostics.
 */
export function processClaims(key: symbol, limit: number): ProcessClaims {
  const claims: Set<string> = ((globalThis as Record<symbol, Set<string> | undefined>)[key] ??= new Set<string>())
  return {
    claim: (id) => {
      if (claims.has(id)) return false
      claims.add(id)
      if (claims.size > limit) {
        const oldest = claims.values().next().value
        if (oldest !== undefined) claims.delete(oldest)
      }
      return true
    },
    release: (id) => void claims.delete(id),
  }
}
