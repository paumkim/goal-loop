/** Reads one field of an untrusted payload without ever throwing: a throwing getter (or a nullish/non-object carrier) yields undefined, so callers' `typeof` checks and `??` fallbacks treat a hostile field as a missing one. */
export function safeField(value: unknown, key: string): unknown {
  let field: unknown
  try {
    field = value !== null && (typeof value === "object" || typeof value === "function") ? (value as Record<string, unknown>)[key] : undefined
  } catch {
    field = undefined
  }
  return field
}

/** `safeField` narrowed to a string field: the shape the id/type/status reads at the event boundary need. */
export function stringField(value: unknown, key: string): string | undefined {
  const field = safeField(value, key)
  return typeof field === "string" ? field : undefined
}
