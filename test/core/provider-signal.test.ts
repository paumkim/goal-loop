import { describe, expect, test } from "bun:test"
import { parseRetryAfter, readProviderSignal } from "../../src/core/provider/signal.ts"
import { retryDelayMs } from "../../src/core/provider/retry.ts"

describe("readProviderSignal retryAfterMs", () => {
  test("a retryAfterMs field is already milliseconds, not Retry-After seconds", () => {
    expect(readProviderSignal({ status: 429, retryAfterMs: 5000 }).retryAfterMs).toBe(5000)
    expect(readProviderSignal({ status: 429, retryAfterMs: 5000 }).retryAfterMs).not.toBe(5_000_000)
    expect(readProviderSignal({ status: 429, retryAfterMs: 0 }).retryAfterMs).toBe(0)
    expect(readProviderSignal({ status: 429, retryAfterMs: 12.9 }).retryAfterMs).toBe(12)
  })

  test("a retryAfterMs field rejects non-finite, negative, and non-number values", () => {
    expect(readProviderSignal({ status: 429, retryAfterMs: Number.NaN }).retryAfterMs).toBeUndefined()
    expect(readProviderSignal({ status: 429, retryAfterMs: Number.POSITIVE_INFINITY }).retryAfterMs).toBeUndefined()
    expect(readProviderSignal({ status: 429, retryAfterMs: -1 }).retryAfterMs).toBeUndefined()
    expect(readProviderSignal({ status: 429, retryAfterMs: "5000" }).retryAfterMs).toBeUndefined()
  })

  test("readProviderSignal output feeds retryDelayMs without a 1000x inflation", () => {
    expect(retryDelayMs(readProviderSignal({ status: 429, retryAfterMs: 5000 }), 1000)).toBe(5000)
  })

  test("retryDelayMs falls back to the plugin schedule when the provider said nothing usable", () => {
    // No header and no field: the provider gave no wait, so the fallback applies.
    expect(retryDelayMs(readProviderSignal({ status: 429 }), 1000)).toBe(1000)
    // Rejected values never leak through: a negative or non-finite wait is not a delay.
    expect(retryDelayMs({ retryAfterMs: -1 }, 1000)).toBe(1000)
    expect(retryDelayMs({ retryAfterMs: Number.NaN }, 1000)).toBe(1000)
    expect(retryDelayMs({ retryAfterMs: Number.POSITIVE_INFINITY }, 1000)).toBe(1000)
    // A fractional wait is floored, and the fallback is never negative.
    expect(retryDelayMs({ retryAfterMs: 12.9 }, 1000)).toBe(12)
    expect(retryDelayMs({}, -5)).toBe(0)
  })

  test("header-derived Retry-After seconds are still converted to milliseconds", () => {
    expect(readProviderSignal({ status: 429 }, { "retry-after": "2" }).retryAfterMs).toBe(2000)
    expect(readProviderSignal({ status: 429 }, { "retry-after": "150ms" }).retryAfterMs).toBe(150)
  })

  test("the retry-after-ms header is already milliseconds, not seconds", () => {
    expect(readProviderSignal({ status: 429 }, { "retry-after-ms": "1500" }).retryAfterMs).toBe(1500)
    expect(readProviderSignal({ status: 429 }, { "Retry-After-Ms": "12.9" }).retryAfterMs).toBe(12)
    expect(readProviderSignal({ status: 429 }, { "retry-after-ms": "0" }).retryAfterMs).toBe(0)
    expect(readProviderSignal({ status: 429 }, { "retry-after-ms": "-1" }).retryAfterMs).toBeUndefined()
    expect(readProviderSignal({ status: 429 }, { "retry-after-ms": "soon" }).retryAfterMs).toBeUndefined()
  })

  test("a valid Retry-After still wins over retry-after-ms, and an unusable one falls through", () => {
    expect(readProviderSignal({ status: 429 }, { "retry-after": "2", "retry-after-ms": "150" }).retryAfterMs).toBe(2000)
    expect(readProviderSignal({ status: 429 }, { "retry-after": "bad", "retry-after-ms": "150" }).retryAfterMs).toBe(150)
  })

  test("compound duration headers such as x-ratelimit-reset-tokens parse to milliseconds", () => {
    expect(readProviderSignal({ status: 429 }, { "x-ratelimit-reset-tokens": "6m0s" }).retryAfterMs).toBe(360_000)
    expect(readProviderSignal({ status: 429 }, { "x-ratelimit-reset-requests": "1h2m3s" }).retryAfterMs).toBe(3_723_000)
  })

  test("a retryAfterMs field is honored even when no status was found", () => {
    expect(readProviderSignal({ retryAfterMs: 5000 }).retryAfterMs).toBe(5000)
    expect(readProviderSignal({ retryAfterMs: 0 }).retryAfterMs).toBe(0)
  })

  test("a nested error.retryAfterMs is honored, top level wins over nested", () => {
    expect(readProviderSignal({ error: { retryAfterMs: 7000 } }).retryAfterMs).toBe(7000)
    expect(readProviderSignal({ status: 429, error: { retryAfterMs: 7000 } }).retryAfterMs).toBe(7000)
    expect(readProviderSignal({ status: 429, retryAfterMs: 5000, error: { retryAfterMs: 7000 } }).retryAfterMs).toBe(5000)
  })

  test("a retry-after header wins over a retryAfterMs field", () => {
    expect(readProviderSignal({ status: 429, retryAfterMs: 5000 }, { "retry-after": "1" }).retryAfterMs).toBe(1000)
  })
})

describe("parseRetryAfter", () => {
  test("bare numbers are Retry-After seconds; explicit units carry their own scale", () => {
    expect(parseRetryAfter(2)).toBe(2000)
    expect(parseRetryAfter("2")).toBe(2000)
    expect(parseRetryAfter("12ms")).toBe(12)
    expect(parseRetryAfter("1.5s")).toBe(1500)
    expect(parseRetryAfter("2m")).toBe(120_000)
    expect(parseRetryAfter("1h")).toBe(3_600_000)
  })

  test("compound durations sum their units", () => {
    expect(parseRetryAfter("6m0s")).toBe(360_000)
    expect(parseRetryAfter("1m30s")).toBe(90_000)
    expect(parseRetryAfter("1h2m3s")).toBe(3_723_000)
    expect(parseRetryAfter("1.5h")).toBe(5_400_000)
  })

  test("a malformed compound duration is undefined, never parsed partially", () => {
    expect(parseRetryAfter("6m0")).toBeUndefined()
    expect(parseRetryAfter("1m banana")).toBeUndefined()
    expect(parseRetryAfter("1m-30s")).toBeUndefined()
  })
})

describe("parseRetryAfter dates and rejects", () => {
  const now = Date.parse("2026-10-21T07:27:00Z")

  test("an HTTP date and an ISO timestamp are waits from now, and a past date clamps to zero", () => {
    expect(parseRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT", now)).toBe(60_000)
    expect(parseRetryAfter("2026-10-21T07:28:30Z", now)).toBe(90_000)
    expect(parseRetryAfter("2026-10-21T07:26:00Z", now)).toBe(0)
  })

  test("values that are not a wait are undefined, never NaN or negative", () => {
    expect(parseRetryAfter("soon", now)).toBeUndefined()
    expect(parseRetryAfter("", now)).toBeUndefined()
    expect(parseRetryAfter("   ", now)).toBeUndefined()
    expect(parseRetryAfter(-5)).toBeUndefined()
    expect(parseRetryAfter(Number.POSITIVE_INFINITY)).toBeUndefined()
    expect(parseRetryAfter("9".repeat(400), now)).toBeUndefined()
    expect(parseRetryAfter(1e306)).toBeUndefined()
    expect(parseRetryAfter(`${"1"}${"0".repeat(305)}h`)).toBeUndefined()
    expect(parseRetryAfter(null)).toBeUndefined()
    expect(parseRetryAfter({ retryAfter: 2 })).toBeUndefined()
  })

  test("a numeric wait is floored to whole milliseconds", () => {
    expect(parseRetryAfter(1.2345)).toBe(1234)
  })
})

describe("readProviderSignal headers and plain errors", () => {
  test("a header name matches case-insensitively and an array value takes its first entry", () => {
    expect(readProviderSignal({ status: 429 }, { "Retry-After": "2" }).retryAfterMs).toBe(2000)
    expect(readProviderSignal({ status: 429 }, { "retry-after": ["2", "9"] }).retryAfterMs).toBe(2000)
  })

  test("headers with no wait name add no retryAfterMs", () => {
    expect(readProviderSignal({ status: 500 }, { "x-request-id": "abc" }).retryAfterMs).toBeUndefined()
  })

  test("a thrown string stays verbatim and keeps the header wait", () => {
    expect(readProviderSignal("boom", { "retry-after": "1" })).toEqual({ message: "boom", raw: "boom", retryAfterMs: 1000 })
    expect(readProviderSignal("boom")).toEqual({ message: "boom", raw: "boom" })
  })

  test("a non-object error still yields the header wait", () => {
    expect(readProviderSignal(42, { "retry-after": "1" })).toEqual({ retryAfterMs: 1000 })
    expect(readProviderSignal(undefined)).toEqual({})
  })

  test("a digit-string status that overflows number range is no status at all", () => {
    expect(readProviderSignal({ status: "429" }).status).toBe(429)
    expect(readProviderSignal({ status: "9".repeat(400) }).status).toBeUndefined()
  })

  test("a revoked header array reads as absent instead of throwing", () => {
    const handle = Proxy.revocable(["1"], {})
    handle.revoke()
    expect(readProviderSignal({ status: 429 }, { "retry-after": handle.proxy }).retryAfterMs).toBeUndefined()
  })

  test("an array is not a record, even when it carries signal fields as props", () => {
    expect(readProviderSignal(Object.assign([], { status: 429, message: "too many requests" }))).toEqual({})
    expect(readProviderSignal({ status: 500 }, Object.assign([], { "retry-after": "1" })).retryAfterMs).toBeUndefined()
    expect(readProviderSignal({ error: Object.assign([], { message: "nested boom" }) }).message).toBeUndefined()
  })
})
