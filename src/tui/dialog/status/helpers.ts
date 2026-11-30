import { type GoalSnapshot } from "../../../core/foundation/types.ts"

/** Other rows the elsewhere block paints — the dust settles at four; beyond that the block gains a `+N more` line. */
export const FOREIGN_ROWS_VISIBLE = 4

/**
 * In-modal failure acknowledgment. Host toasts do not render above the modal, so a failed copy/save/
 * verify/reach/sign/seal/section click would otherwise be invisible. The failure rides the SAME
 * always-mounted affordance cell the success ack uses — plain ASCII in every mode, never a new row.
 */
export const FAILURE_ACK = "! failed"
/** The sweep rows paint their ack as a suffix on the row text; the leading space matches the ` (✓ ...)` grammar. */
export const SWEEP_FAILURE_ACK = ` ${FAILURE_ACK}`
/** Pure ack decision for one row: a failure wins over a stale success for the same key; resting is null. */
export const rowAck = (key: string, copied: string | null, failed: string | null, success: string): string | null =>
  failed === key ? FAILURE_ACK : copied === key ? success : null

/**
 * The foreign live goals: active or paused, never the dialog's own session, terminal states never listed.
 * One predicate for both consumers — the dialog paints it, the dialog keymap arms its digit chords from it —
 * so a row on screen and the key that jumps to it can never disagree.
 */
export const foreignLiveRows = (others: readonly GoalSnapshot[] | undefined, ownSessionID: string | undefined): readonly GoalSnapshot[] =>
  (others ?? []).filter((o) => (o.status === "active" || o.status === "paused") && o.sessionID !== ownSessionID)
