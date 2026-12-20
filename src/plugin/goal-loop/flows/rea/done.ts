/** REA report phrases. Blocked is deliberately distinct from exhausted. */
export const REA_BLOCKED_PREFIX = "REA blocked:"
export const REA_EXHAUSTED_PREFIX = "REA exhausted:"

/** The reason on a line-start `REA blocked: <reason>` report, if present. */
export function reaBlockedReportReason(text: string | undefined): string | undefined {
  if (typeof text !== "string") return undefined
  for (const line of text.split("\n")) {
    if (!line.startsWith(REA_BLOCKED_PREFIX)) continue
    return line.slice(REA_BLOCKED_PREFIX.length).trim() || "unspecified"
  }
  return undefined
}

/** True for REA's own exhausted phrasing, never for a blocked or maintain report. */
export function isExhaustedReaReport(text: string | undefined): boolean {
  if (typeof text !== "string" || reaBlockedReportReason(text) !== undefined) return false
  return text.split("\n").some((line) => line.startsWith(REA_EXHAUSTED_PREFIX)) || /\bno\s+REA\s+(?:static\s+)?findings\b/i.test(text)
}

/** Same streak rule as the other flows; REA's empty belt never owes an immediate step. */
export function exhaustedWakeDue(streak: number, beltLength: number): boolean {
  return beltLength > 1 && streak > 0 && streak <= beltLength
}
