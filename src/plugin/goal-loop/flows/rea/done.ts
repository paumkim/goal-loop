/** REA report phrases. Blocked is deliberately distinct from exhausted. */
export const REA_BLOCKED_PREFIX = "REA blocked:"
export const REA_EXHAUSTED_PREFIX = "REA exhausted:"

/**
 * A report line's payload after the `REA blocked:` / `REA exhausted:` marker, tolerating the
 * markdown decoration agents naturally add (`**REA blocked:**`, `- REA blocked: …`, a leading
 * quote): the marker must still start the line's prose, case-insensitively, so a mid-sentence
 * mention never reads as a terminal report.
 */
function reaMarkerPayload(line: string, prefix: string): string | undefined {
  const decorated = line.replace(/^\s*(?:>\s*)?(?:\*\*)?(?:[-*+]\s+)?(?:#{1,6}\s*)?(?:\*\*)?/, "")
  const word = prefix.endsWith(":") ? prefix.slice(0, -1) : prefix
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const match = new RegExp(`^${escaped}\\s*(?:\\*\\*)?\\s*:\\s*(?:\\*\\*)?\\s*(.*)$`, "i").exec(decorated)
  return match ? match[1]!.trim().replace(/\*\*$/, "").trim() : undefined
}

/** The reason on a line-start `REA blocked: <reason>` report, if present. */
export function reaBlockedReportReason(text: string | undefined): string | undefined {
  if (typeof text !== "string") return undefined
  for (const line of text.split("\n")) {
    const reason = reaMarkerPayload(line, REA_BLOCKED_PREFIX)
    if (reason !== undefined) return reason || "unspecified"
  }
  return undefined
}

/** True for REA's own exhausted phrasing, never for a blocked or maintain report. */
export function isExhaustedReaReport(text: string | undefined): boolean {
  if (typeof text !== "string" || reaBlockedReportReason(text) !== undefined) return false
  return text.split("\n").some((line) => reaMarkerPayload(line, REA_EXHAUSTED_PREFIX) !== undefined) || /\bno\s+REA\s+(?:static\s+)?findings\b/i.test(text)
}

/** Same streak rule as the other flows; REA's empty belt never owes an immediate step. */
export function exhaustedWakeDue(streak: number, beltLength: number): boolean {
  return beltLength > 1 && streak > 0 && streak <= beltLength
}
