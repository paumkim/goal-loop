/**
 * Shared TUI timing constants. Toast dwell times are named by purpose so the notice handler and the
 * error surfaces cannot drift apart.
 */

/** Error toasts: a failed action's plain-language text. */
export const TOAST_ERROR_MS = 5_000

/** Warning/error notices and a failed notice handler: long enough to read from another tab. */
export const TOAST_WARNING_MS = 8_000

/** Routine notices: a status or loop message that the transcript also records. */
export const TOAST_NOTICE_MS = 4_000
