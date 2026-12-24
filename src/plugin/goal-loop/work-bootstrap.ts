/**
 * First-work bootstrap state for the `work` recap.
 *
 * The startup scaffold already seeds a fresh project silently at plugin load (see
 * `ensureStartupScaffold` in `../../core/foundation/bootstrap.ts`): git init when no repo exists,
 * the `dev` integration branch checked out with the bootstrap committed, coordinator
 * config/binaries, workflow docs and the maintenance scaffold. Its result reaches only the plugin log, so the agent answering the first `work` in a
 * brand-new project never learns the project was just bootstrapped — it cannot tell a scaffolded
 * fresh repo from a seasoned one, which check command the project uses, or that no backlog exists
 * yet. `FIRST_WORK_BOOTSTRAP_LINE` closes that gap: it rides only the first `work` recap in a
 * freshly scaffolded project (`workRecap` in `./flows/maintain/texts.ts` swaps out the NEXT clauses it
 * subsumes so the recap stays inside the `goal_reset_context` cap) and orders the agent to verify
 * the scaffold landed, discover the check command and a green baseline, and seed a backlog when
 * none exists — after which the loop proceeds exactly as in a seasoned project.
 *
 * The tracker is the once-only gate: `setup.ts` marks a project root when the scaffold created
 * files during this load, and the first manual `work` start there takes (consumes) the mark.
 * Watcher wakes never take it, a project scaffolded by an earlier load is never marked, and a
 * mark nobody spends dies with the plugin instance — so the line costs tokens on exactly one
 * cycle of a project's life.
 */
// Re-export shim (no logic here): the bootstrap line's wording moved to the maintain flow
// package (`./flows/maintain/texts.ts`); the once-only tracker below is generic chassis
// mechanism and stays. Kept so existing import paths resolve unchanged.
export { FIRST_WORK_BOOTSTRAP_LINE } from "./flows/maintain/texts.ts"

export interface FirstWorkBootstrapTracker {
  /** Remember that this load just scaffolded `projectRoot`: its next manual `work` is a first `work`. */
  markBootstrapped(projectRoot: string): void
  /** True exactly once per marked root: the first manual `work` start there consumes the mark. */
  take(projectRoot: string): boolean
}

export function createFirstWorkBootstrapTracker(): FirstWorkBootstrapTracker {
  const bootstrapped = new Set<string>()
  return {
    markBootstrapped(projectRoot: string): void {
      bootstrapped.add(projectRoot)
    },
    take(projectRoot: string): boolean {
      return bootstrapped.delete(projectRoot)
    },
  }
}
