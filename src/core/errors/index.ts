/**
 * The one rendering for a dynamic value named in an error message. JSON.stringify gives a single
 * unambiguous convention — strings double-quoted, numbers/booleans/null bare, arrays and objects as
 * JSON — instead of each throw site quoting by hand. Its few unserializable inputs get a stable
 * textual fallback, so the helper never throws while building an error.
 */
function safeText(value: unknown): string {
  try {
    return String(value)
  } catch {
    return "[unprintable value]"
  }
}

export function formatValue(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`
  if (typeof value === "symbol" || typeof value === "function") return safeText(value)
  try {
    // JSON.stringify throws on bigints nested inside an object and on circular structures.
    // Render nested bigints with the same `n` suffix as the top-level case.
    const json = JSON.stringify(value, (_key, item: unknown) =>
      typeof item === "bigint" ? `${item}n` : item,
    )
    return json === undefined ? safeText(value) : json
  } catch {
    // A circular structure or a throwing toJSON must not break error construction.
    return safeText(value)
  }
}

/** Extracts a readable message from an unknown thrown value. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && "message" in error) return String((error as { message: unknown }).message)
  return String(error)
}

/**
 * Dedupe key for a repeated failure report: the same text as `String(error)`, but never throws
 * while reporting (a hostile `toString` must not break the caller's warn-once path).
 */
export function errorSignature(error: unknown): string {
  return safeText(error)
}

/**
 * Provider-facing error handling lives in `./provider/` (one responsibility per file). This module
 * re-exports it so every existing `core/errors.ts` import keeps working.
 *
 * See `src/core/provider/README.md` for the file map.
 */
export {
  classifyFailure,
  isUsageLimitError,
  isNotFoundError,
  type Classified,
  type FailureClass,
  readProviderSignal,
  parseRetryAfter,
  type ProviderSignal,
  providerReason,
  providerCode,
  retryDelayMs,
} from "../provider/index.ts"