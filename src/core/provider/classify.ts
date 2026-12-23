/**
 * Failure classification: given what a provider sent, decide whether a failure is `fatal`, `transient`
 * or a `pause`, and carry the provider's stated wait through unchanged.
 *
 * `label` is the plugin's short tag for notices and the record. The provider's own sentence is *not*
 * rewritten here — `render.ts#providerReason` is the only place that shows it.
 */
import { isRecord } from "../foundation/record.ts"
import { safeCutIndex } from "../foundation/text-boundary.ts"
import type { FailureInfo } from "../foundation/types.ts"
import { readProviderSignal } from "./signal.ts"

/**
 * - `fatal`: will not clear until the user fixes something; the model cannot continue (auth, credit, context, model).
 * - `transient`: tends to clear on its own; retried with backoff (overload, network, timeouts).
 * - `pause`: a retry would only repeat it; the caller waits for the user (rate/usage limits, unknown errors).
 */
export type FailureClass = "fatal" | "transient" | "pause"

/** The verdict plus the provider's stated wait, when it gave one. */
export interface Classified {
  readonly kind: FailureClass
  readonly label: string
  /** Milliseconds the provider asked us to wait (`Retry-After` / `x-ratelimit-reset`). */
  readonly retryAfterMs?: number
}

const FATAL: ReadonlyArray<readonly [RegExp, string]> = [
  [/insufficient[\s_-]*(quota|funds|balance|credit)|credit[\s_-]*balance|out of credits?|billing|payment[\s_-]*required|exceeded your current quota/i, "credit balance exhausted"],
  [/context[\s_-]*(length|window|overflow|limit)|prompt is too long|too many tokens|maximum context|reduce the length/i, "context overflow that compaction could not clear"],
  [/unauthori[sz]ed|authenticat|invalid[\s_-]*(api[\s_-]*)?key|api key|forbidden|permission[\s_-]*denied|access[\s_-]*denied|expired[\s_-]*token/i, "authentication failure"],
  [/model.{0,40}(not[\s_-]*found|not[\s_-]*available|unavailable|does not exist|not supported|unsupported|deprecated)|unknown[\s_-]*model|no such model/i, "model not available"],
]

/**
 * A genuine provider usage/rate limit is a quota *signal*, not a phrase that merely appears in an ordinary error.
 * Recognized signals: an HTTP 429 status (numeric `status`/`code`, or "HTTP 429" in text), a provider error code
 * such as `rate_limit_error` / `tpm_rate_limit_exceeded` / `freeusagelimit`, or an assertion that a limit was
 * actually hit ("rate limit exceeded", "free usage limit reached", "too many requests"). A bare "rate limit" in a
 * hint, a negation ("no usage limit"), or a provider name followed by "usage" ("KiloCode-Free usage") is NOT a
 * signal — matching those misclassified ordinary failures as quota pauses. A generic error must never be treated as a quota pause.
 */
/** 429 in a status/code field: numeric or a bare numeric string. */
function is429(value: unknown): boolean {
  return value === 429 || (typeof value === "string" && /^\s*429\s*$/.test(value))
}

/**
 * Compact provider error codes: the limit/quota words are joined without spaces (rate_limit_error,
 * tpm_rate_limit_exceeded, provider.free-limit, freeusagelimit, too_many_requests). A *prose* phrase like
 * "rate limit settings" has spaces and is NOT a code — matching it there was the false positive that
 * misclassified ordinary failures as quota pauses. Prose is judged by QUOTA_HIT/hasUsageLimitText instead,
 * which requires an assertion that a limit was actually hit.
 */
/** Compact free-usage code shared by the structured-code and prose-error patterns. */
const FREE_USAGE_CODE = String.raw`freeusage(?:limit|error)(?:error)?`
const QUOTA_CODE = new RegExp(String.raw`\b(?:(?:rate|tpm|usage|free|request)[_-]*)+(?:limit|quota)(?:[_-]*(?:error|exceeded|reached|hit|exhausted))*\b|\b${FREE_USAGE_CODE}\b|\btoo[_-]*many[_-]*requests\b|\bquota[_-]*(?:exceeded|reached|exhausted)\b|\binsufficient[_-]*quota\b`, "i")
/** Free text asserting a limit was actually hit — not mentioned, negated, or merely configured. */
const QUOTA_HIT = /(?<!\bno\s)(?<!\bnot\s)(?<!\bnever\s)(?<!\bwithout\s)\b(?:free[\s_-]*)?(?:rate|usage|request|tpm|quota)[\s_-]*limit\b(?:\s+(?:was|is|has|have|were|been|of|for|by|at|to|the|a)){0,6}\s+(?:reached|exceeded|hit|exhausted|exceeds?)\b/i
const HTTP_429_TEXT = /\bHTTP[\s:/-]*429\b|\(\s*429\s*\)/i
const TOO_MANY_REQUESTS = /\btoo[\s_-]*many[\s_-]*requests\b/i
const FREE_USAGE_ERROR = new RegExp(String.raw`\b${FREE_USAGE_CODE}\b|\bfree[\s_-]*usage[\s_-]*limit[\s_-]*error\b`, "i")

function hasUsageLimitText(text: string): boolean {
  return HTTP_429_TEXT.test(text) || TOO_MANY_REQUESTS.test(text) || FREE_USAGE_ERROR.test(text) || QUOTA_HIT.test(text)
}

export function isUsageLimitError(error: unknown): boolean {
  if (typeof error === "string") return hasUsageLimitText(error)
  if (!isRecord(error)) return false
  const record = error
  if (is429(record.status) || is429(record.code)) return true
  // Structured provider codes/types are unambiguous; free text must assert a hit, not merely name a limit.
  const codes = [record.type, record.code, record.name].filter((v): v is string => typeof v === "string").join(" ")
  if (QUOTA_CODE.test(codes) || hasUsageLimitText(codes)) return true
  const text = [record.message, record.error].filter((v): v is string => typeof v === "string").join(" ")
  return hasUsageLimitText(text)
}

const PAUSE: ReadonlyArray<readonly [RegExp, string]> = [
  [/hook/i, "a hook ended the turn"],
]

const TRANSIENT: ReadonlyArray<readonly [RegExp, string]> = [
  [/overload|capacity|server[\s_-]*error|internal[\s_-]*error|bad[\s_-]*gateway|service[\s_-]*unavailable|temporar/i, "provider overloaded or unavailable"],
  [/timeout|timed[\s_-]*out|econnreset|econnrefused|enotfound|socket|network|fetch failed|connection|stream[\s_-]*(closed|ended|error)|aborted|eai_again/i, "dropped connection"],
]

/** Definitive not-found: the session/model genuinely does not exist (404 / "not found" / "no such session"). */
export function isNotFoundError(error: unknown): boolean {
  if (typeof error === "string") return /not[\s_-]*found|no[\s_-]*such[\s_-]*session|unknown[\s_-]*session/i.test(error)
  if (!isRecord(error)) return false
  if (error.status === 404) return true
  return /not[\s_-]*found|no[\s_-]*such[\s_-]*session|unknown[\s_-]*session|session[\s_-]*(?:not[\s_-]*found|missing|deleted)/i.test(errorFieldsText(error))
}

/** Session-specific absence wording: only this proves the session is gone, never a bare 404. */
const SESSION_NOT_FOUND = /session[\s_-]*(?:not[\s_-]*found|missing|deleted)|no[\s_-]*such[\s_-]*session|unknown[\s_-]*session/i

function errorFieldsText(error: Record<string, unknown>): string {
  return `${typeof error.type === "string" ? error.type : ""} ${typeof error.message === "string" ? error.message : ""} ${typeof error.name === "string" ? error.name : ""} ${typeof error.code === "string" ? error.code : ""}`
}

/**
 * The session itself is missing, not a model or a route. A bare 404 is ambiguous (a removed model
 * also answers 404), so only session-specific evidence counts: callers that end a durable arm on
 * this must not do so for a gone model, which has to rotate instead.
 */
export function isSessionNotFoundError(error: unknown): boolean {
  const text = typeof error === "string" ? error : isRecord(error) ? errorFieldsText(error) : ""
  return SESSION_NOT_FOUND.test(text)
}

export function classifyFailure(error: FailureInfo | undefined): Classified {
  const signal = readProviderSignal(error)
  const retryAfterMs = signal.retryAfterMs
  const out = (kind: FailureClass, label: string): Classified =>
    ({ kind, label: label.slice(0, safeCutIndex(label, 160)), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) })

  const text = `${error?.type ?? ""} ${error?.message ?? ""}`
  const status = error?.status
  // A missing session is not a missing model: it pauses for the user, it must not be labelled "model".
  if (/session[\s_-]*(?:not[\s_-]*found|missing|deleted)|no[\s_-]*such[\s_-]*session/i.test(text)) return out("pause", "session not found")
  // Credit errors arrive as 402 or as 429 with a quota message; check them before rate limits.
  for (const [pattern, label] of FATAL) if (pattern.test(text)) return out("fatal", label)
  if (status === 401 || status === 403) return out("fatal", "authentication failure")
  if (status === 402) return out("fatal", "credit balance exhausted")
  if (status === 404) return out("fatal", "model not available")
  if (status === 413) return out("fatal", "context overflow that compaction could not clear")
  // A genuine quota signal (429 / quota code / asserted hit) pauses with the long window. Check it before the
  // generic 5xx branch so a provider that wraps a quota hit in a 500 is not retried on the short transient
  // backoff. A mere mention of a limit in an unrelated error must NOT get this label/branch — it would park the
  // loop and mask a transient failure. isUsageLimitError is the single tight detector shared with the
  // work-model classifier, so both paths agree on what counts as a quota.
  if (isUsageLimitError(error)) return out("pause", "rate or usage limit")
  if (status === 429) return out("pause", "rate or usage limit")
  if (status !== undefined && (status >= 500 || status === 408)) return out("transient", "provider overloaded or unavailable")
  for (const [pattern, label] of PAUSE) if (pattern.test(text)) return out("pause", label)
  for (const [pattern, label] of TRANSIENT) if (pattern.test(text)) return out("transient", label)
  // An empty/whitespace message is absent, not a label: fall through to the type, then to the generic label. Every label is capped once in out().
  const raw = error?.message?.trim() ? error.message : error?.type
  const message = (raw ?? "unknown error").replace(/\s+/g, " ").trim()
  return out("pause", message || "unknown error")
}