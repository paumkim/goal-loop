/** Plain (non-array) object check; the base narrow every other guard is built on. Never throws: Array.isArray throws on a revoked proxy, and payload narrows often sit outside a caller guard, so a hostile carrier reads as "not a record". */
export const isRecord = (value: unknown): value is Record<string, unknown> => {
  try { return typeof value === "object" && value !== null && !Array.isArray(value) } catch { return false }
}
