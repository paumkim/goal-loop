/**
 * One provider response, normalized, with the raw material kept so callers can show the provider's own
 * words instead of a rewrite.
 *
 * Providers disagree about the shape: OpenAI nests `{ error: { message, type, code } }`, Anthropic uses
 * `{ type: "error", error: { type, message } }`, Google uses `{ error: { code, message, status } }`,
 * and errors may also arrive as a plain thrown `Error`, a string, or a streamed SSE error object.
 * `readProviderSignal` flattens every shape into this one record without editing the text.
 */
import { isArray, isRecord } from "../foundation/record.ts"

/** Milliseconds per unit in a `Retry-After` style duration (`12ms`, `1.5s`, `2m`, `1h`). */
const UNIT_MS: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }

/** One unit-suffixed duration part, matched from a sticky index so the whole value must be consumed. */
const DURATION_PART = /(\d+(?:\.\d+)?)\s*(ms|s|m|h)/iy

/** How long a provider asked us to wait, in milliseconds, or `undefined` when it did not say. */
export interface ProviderSignal {
  readonly status?: number
  /** Provider machine code, e.g. `insufficient_quota`, `rate_limit_error`, `RESOURCE_EXHAUSTED`. */
  readonly code?: string
  /** Provider error type, e.g. `error`, `overloaded_error`. */
  readonly type?: string
  /** The provider's own sentence, verbatim. */
  readonly message?: string
  /** The untouched error body, so a caller can print it exactly if `message` is empty. */
  readonly raw?: unknown
  /** `Retry-After` / `x-ratelimit-reset` converted to milliseconds. */
  readonly retryAfterMs?: number
}

type Loose = Record<string, unknown>

const asRecord = (value: unknown): Loose | undefined => (isRecord(value) ? value : undefined)

const firstString = (...values: unknown[]): string | undefined => {
  for (const value of values) if (typeof value === "string" && value.trim() !== "") return value
  return undefined
}

/** A numeric status/code field, accepting `"429"` as well as `429`. */
const asNumber = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && /^\s*\d+\s*$/.test(value) && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

/** Sum one or more unit-suffixed parts (`12ms`, `1.5s`, `6m0s`, `1h2m3s`); undefined unless the whole text parses. */
function parseDurationMs(text: string): number | undefined {
  let total = 0
  let index = 0
  while (index < text.length) {
    DURATION_PART.lastIndex = index
    const part = DURATION_PART.exec(text)
    if (!part) return undefined
    const factor = UNIT_MS[part[2]!.toLowerCase()]
    if (factor === undefined) return undefined
    const amount = Number(part[1])
    if (!Number.isFinite(amount * factor)) return undefined
    total += amount * factor
    index = DURATION_PART.lastIndex
  }
  return Number.isFinite(total) ? Math.max(0, Math.round(total)) : undefined
}

/**
 * Parse a `Retry-After` or `x-ratelimit-reset*` value.
 *
 * Accepts seconds (`20`), a duration (`12ms`, `1.5s`, `2m`, `1h`, or a compound `6m0s` / `1h2m3s`),
 * an HTTP date (`Wed, 21 Oct 2026 07:28:00 GMT`) and an ISO timestamp. Returns milliseconds, never
 * negative, or `undefined` when the value is not a wait.
 */
export function parseRetryAfter(value: unknown, now = Date.now()): number | undefined {
  if (typeof value === "number") return value >= 0 && Number.isFinite(value * 1_000) ? Math.floor(value * 1_000) : undefined
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!text) return undefined
  // Duration with an explicit unit: 12ms, 1.5s, 2m, 1h, 6m0s.
  const duration = parseDurationMs(text)
  if (duration !== undefined) return duration
  // Plain number: the HTTP spec defines Retry-After seconds as an integer.
  if (/^\d+(?:\.\d+)?$/.test(text)) return Number.isFinite(Number(text) * 1_000) ? Math.max(0, Math.round(Number(text) * 1_000)) : undefined
  // HTTP date or ISO timestamp.
  const at = Date.parse(text)
  if (!Number.isNaN(at)) return Math.max(0, at - now)
  return undefined
}

/** A `retryAfterMs` field is already milliseconds; keep it finite and non-negative, floor it. NOT `Retry-After` seconds. */
function asRetryAfterMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
}

/** A `retry-after-ms` header is milliseconds by name (unlike `Retry-After` seconds). */
function parseRetryAfterMsHeader(value: unknown): number | undefined {
  if (typeof value === "number") return asRetryAfterMs(value)
  if (typeof value !== "string") return undefined
  const text = value.trim()
  if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined
  return asRetryAfterMs(Number(text))
}

/** Case-insensitive header read; arrays take the first value. */
function header(headers: Loose | undefined, name: string): string | undefined {
  if (!headers) return undefined
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue
    if (isArray(value)) return firstString(value[0])
    return firstString(value)
  }
  return undefined
}

/** The provider's stated wait across the header names the common vendors use, first match wins. */
function retryAfterFromHeaders(headers: Loose | undefined, now: number): number | undefined {
  for (const name of [
    "retry-after",
    "retry-after-ms",
    "x-ratelimit-reset-requests",
    "x-ratelimit-reset-tokens",
    "x-ratelimit-reset",
    "anthropic-ratelimit-requests-reset",
    "anthropic-ratelimit-tokens-reset",
  ]) {
    const raw = header(headers, name)
    const wait = name === "retry-after-ms" ? parseRetryAfterMsHeader(raw) : parseRetryAfter(raw, now)
    if (wait !== undefined) return wait
  }
  return undefined
}

/**
 * Flatten one thrown value (or `FailureInfo`) plus optional response headers into a `ProviderSignal`.
 * Nothing here rewrites the provider's message; `render.ts` is the only place that decides how to show it.
 */
export function readProviderSignal(error: unknown, headers?: unknown, now = Date.now()): ProviderSignal {
  const fromHeaders = retryAfterFromHeaders(asRecord(headers), now)
  if (typeof error === "string") {
    return { message: error, raw: error, ...(fromHeaders !== undefined ? { retryAfterMs: fromHeaders } : {}) }
  }
  const record = asRecord(error)
  if (!record) return fromHeaders !== undefined ? { retryAfterMs: fromHeaders } : {}
  const nested = asRecord(record.error)
  const status = asNumber(record.status) ?? asNumber(nested?.status)
  const code = firstString(record.code, nested?.code)
  const type = firstString(record.type, record.name, nested?.type)
  const message = firstString(record.message, nested?.message, record.detail, record.error, record.reason)
  const retryAfterMs = fromHeaders ?? asRetryAfterMs(record.retryAfterMs) ?? asRetryAfterMs(nested?.retryAfterMs)
  return {
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(type !== undefined ? { type } : {}),
    ...(message !== undefined ? { message } : {}),
    raw: error,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
  }
}