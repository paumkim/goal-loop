/**
 * The maintain flow: the current work-loop behavior packaged as one self-contained flow
 * behind the `WorkFlow` socket (`../../work-flow.ts`). `texts.ts` carries the recap/wake
 * wording (plus the first-work bootstrap clause), `belt.ts` the empty-belt candidates, and
 * `done.ts` the exhausted-report predicate; this entry only assembles them into the plug
 * object the composition root injects. Moved here verbatim — no prompt string changed.
 */
import type { WorkFlow } from "../../work-flow.ts"
import { BELT_STEPS, beltStepsFor } from "./belt.ts"
import { exhaustedWakeDue, isExhaustedWorkReport } from "./done.ts"
import { workRecap, workRetryText, workRetryWakeText, workStartText, workWakeText } from "./texts.ts"

export const maintainFlow: WorkFlow = {
  workRecap,
  workStartText,
  workWakeText,
  workRetryText,
  workRetryWakeText,
  beltStepsFor,
  defaultBelt: BELT_STEPS,
  isExhaustedWorkReport,
  exhaustedWakeDue,
}
