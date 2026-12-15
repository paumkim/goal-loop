/** Hard caps. Every layer keeps output bounded; `truncated` reports any cut. */

/** Max events per query. */
export const LIMIT_MAX = 20
export const LIMIT_DEFAULT = 5
/** Snippet chars per event. */
export const SNIPPET_MAX_CHARS = 200
/** Summary chars per event. */
export const SUMMARY_MAX_CHARS = 160
/** Total serialized output bytes for recent/search. */
export const OUTPUT_MAX_BYTES = 8192
/** Total serialized output bytes for get_event. */
export const EVENT_OUTPUT_MAX_BYTES = 16384
/** Raw payload chars stored in SQLite. */
export const PAYLOAD_STORE_MAX_CHARS = 32768
/** Raw payload chars returned by get_event. */
export const RAW_RETURN_MAX_CHARS = 8192
/** One shell-telemetry line on the Unix socket. */
export const SOCKET_LINE_MAX_BYTES = 65536
/** One telemetry `cmd` string. */
export const CMD_MAX_CHARS = 4096
/** Session-start summary chars (~500 tokens at ~4 chars per token). */
export const SESSION_SUMMARY_MAX_CHARS = 2000
/** Max events folded into a session summary (newest kept). */
export const SESSION_SUMMARY_MAX_EVENTS = 20
/** Summary/snippet truncation marker. */
export const TRUNCATION_MARKER = "…"

export const clampLimit = (value: number | undefined, fallback: number = LIMIT_DEFAULT): number => {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(LIMIT_MAX, Math.floor(value)))
}

/**
 * Largest index <= `cut` that does not fall between the two halves of a UTF-16 surrogate pair.
 * A slice at an arbitrary code-unit index can end on a high surrogate (or start on a low one),
 * and that lone half is corrupted the moment the text is encoded: it renders as U+FFFD and
 * JSON-escapes to a 6-byte `\ud8xx` instead of the pair's 4-byte character. Every bounded text
 * cut goes through this so no cap ever manufactures half a pair.
 */
export const safeCutIndex = (text: string, cut: number): number => {
  const at = Math.max(0, Math.min(cut, text.length))
  if (at === 0 || at === text.length) return at
  const before = text.charCodeAt(at - 1)
  const after = text.charCodeAt(at)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? at - 1 : at
}

export const truncateChars = (text: string, max: number): string =>
  text.length <= max ? text : text.slice(0, safeCutIndex(text, Math.max(0, max - TRUNCATION_MARKER.length))) + TRUNCATION_MARKER
