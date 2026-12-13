/**
 * Extracts readable text from an unknown thrown value. Never throws while
 * reporting: a hostile `toString`, a null-prototype value, or a throwing
 * `message` getter yields "[unprintable value]", so rendering a failure can
 * never break the caller's never-crash path (driver failed outcome, hook
 * pause-save, probeVersion's "Never throws").
 */
export function errorText(error: unknown): string {
  try {
    return error instanceof Error ? String(error.message) : String(error);
  } catch {
    return "[unprintable value]";
  }
}
