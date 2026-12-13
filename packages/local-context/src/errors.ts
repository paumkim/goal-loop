/**
 * Render an unknown thrown value for a failure trace. Never throws while reporting: a hostile
 * `toString`, a null-prototype value, or a throwing `message` getter yields "[unprintable value]",
 * so rendering the failure cannot break the reporter's own fence and lose the trace entirely.
 * Local copy of the core/loop/harness helpers because this package ships standalone.
 */

/** The same text as `String(error)`, but never throws while reporting. */
export function errorSignature(error: unknown): string {
  try {
    return String(error)
  } catch {
    return "[unprintable value]"
  }
}

/** Message-only rendering: an Error contributes its message, anything else its string form. */
export function errorMessage(error: unknown): string {
  try {
    return error instanceof Error ? String(error.message) : String(error)
  } catch {
    return "[unprintable value]"
  }
}
