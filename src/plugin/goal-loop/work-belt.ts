/**
 * The empty-belt mechanism: one step's shape and the index wrap that rotates through a belt.
 * The candidates themselves are flow-owned: the maintain flow's list and project resolution
 * live in `./flows/maintain/belt.ts` behind the `WorkFlow.beltStepsFor` / `defaultBelt` plug
 * hooks, and per-session resolution (`beltFor` deps) stays with the dispatcher/watcher.
 * `beltStepFor`'s default belt is the maintain default so callers with no belt keep today's
 * rotation unchanged.
 *
 * Cadence is deliberately absent here: steps replace idle time, never stretch it.
 */
import { BELT_STEPS, beltStepsFor } from "./flows/maintain/belt.ts"

// Re-export shim (no logic here): `BELT_STEPS`/`beltStepsFor` moved to the maintain flow
// package (`./flows/maintain/belt.ts`); kept so existing import paths resolve unchanged.
export { BELT_STEPS, beltStepsFor }

/** One empty-belt check: a short id for the BELT line and the exact command to run. */
export interface BeltStep {
  readonly id: string
  readonly run: string
}

/** The belt step a wake index names, wrapping around the rotation; garbage indexes read as the first step. */
export function beltStepFor(
  stepIndex: number,
  steps: readonly BeltStep[] = BELT_STEPS,
): { readonly id: string; readonly run: string; readonly index: number } {
  if (steps.length === 0) return { id: "tree", run: "git status --short", index: 0 }
  const finite = Number.isFinite(stepIndex) ? Math.trunc(stepIndex) : 0
  const index = ((finite % steps.length) + steps.length) % steps.length
  return { ...steps[index]!, index }
}
