/** Plain (non-array) object check; the base narrow every other guard is built on. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
