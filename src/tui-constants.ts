/**
 * Shared TUI timing constants. One home for values that several copy affordances must agree on,
 * so the dialog, history rail, verdict ledger and HUD cannot drift apart.
 */

/** Milliseconds a `copied` acknowledgment stays visible before the affordance returns to rest. */
export const COPY_ACK_MS = 1600

/** Milliseconds a dossier sweep row (verify / reach / sign / seal) keeps its outcome in place. */
export const SWEEP_ACK_MS = 2400

/**
 * Toast dwell times (ms). Named by purpose so the dialog, the notice handler, the copy path and the
 * dossier actions cannot drift apart — and so the 5s error/export window stays distinct from the 6s
 * sweep-action window.
 */
export const TOAST_DIALOG_ERROR_MS = 30_000
export const TOAST_ERROR_MS = 5_000
export const TOAST_EXPORT_MS = 5_000
export const TOAST_WARNING_MS = 8_000
export const TOAST_NOTICE_MS = 4_000
export const TOAST_ACTION_MS = 6_000
export const TOAST_COPY_MS = 3_000
