import { describe, expect, test } from "bun:test"
import { classifyFailure, errorMessage, errorSignature, formatValue, isNotFoundError, isSessionNotFoundError, type FailureClass } from "../../src/core/errors/index.ts"

describe("classifyFailure", () => {
  test("fatal errors clear the goal", () => {
    expect(classifyFailure({ status: 401, message: "nope" }).kind).toBe("fatal")
    expect(classifyFailure({ message: "Your credit balance is too low" }).kind).toBe("fatal")
    expect(classifyFailure({ status: 429, message: "You exceeded your current quota" }).kind).toBe("fatal")
    expect(classifyFailure({ message: "prompt is too long: 210000 tokens" }).kind).toBe("fatal")
    expect(classifyFailure({ type: "provider.model-not-found", message: "model gpt-x not found" }).kind).toBe("fatal")
  })
  test("rate limits pause", () => {
    expect(classifyFailure({ status: 429, message: "slow down" }).kind).toBe("pause")
    expect(classifyFailure({ message: "Rate limit reached" }).kind).toBe("pause")
    // Genuine quota signals keep the dedicated pause label/window, including provider codes and asserted hits.
    expect(classifyFailure({ type: "rate_limit_error", message: "provider rejected the request" })).toEqual({ kind: "pause", label: "rate or usage limit" })
    expect(classifyFailure({ message: "HTTP 429 too many requests" }).label).toBe("rate or usage limit")
    // A provider may wrap an asserted quota hit in a 5xx; the quota signal must win over the generic
    // transient 5xx branch, matching isUsageLimitError on the evaluator path.
    for (const input of [
      { status: 500, message: "rate limit exceeded" },
      { status: 502, message: "Free usage limit reached" },
    ]) {
      expect(classifyFailure(input)).toEqual({ kind: "pause", label: "rate or usage limit" })
    }
  })
  test("non-quota errors that merely mention a limit are not labelled a quota pause", () => {
    // Regression: the old PAUSE pattern matched a bare "rate limit"/"usage limit"/"quota" phrase anywhere and
    // parked the goal for 15m with a misleading "rate or usage limit" label. These are ordinary errors.
    for (const message of [
      "KiloCode-Free usage is available on this key",
      "no rate limit is configured for this model",
      "rate limit settings are documented at example.com",
      "usage limit was not reached",
    ]) {
      const result = classifyFailure({ message })
      expect(result.label).not.toBe("rate or usage limit")
      expect(result.label).toBe(message)
    }
    // A transient error that happens to mention a limit is still retried quickly, not parked as a quota.
    expect(classifyFailure({ message: "rate limit check failed: fetch failed ECONNRESET" }).kind).toBe("transient")
  })
  test("overload and network errors retry", () => {
    expect(classifyFailure({ status: 529, message: "Overloaded" }).kind).toBe("transient")
    expect(classifyFailure({ message: "fetch failed: ECONNRESET" }).kind).toBe("transient")
  })
  test("unknown errors pause with their message", () => {
    // One canonical value-rendering format for every error message that names a value (workstream CXLVII).
    expect(formatValue("a b")).toBe('"a b"')
    expect(formatValue(1.5)).toBe("1.5")
    expect(formatValue(true)).toBe("true")
    expect(formatValue(null)).toBe("null")
    expect(formatValue(undefined)).toBe("undefined")
    expect(formatValue([1, "x"])).toBe('[1,"x"]')
    expect(formatValue({ k: "v" })).toBe('{"k":"v"}')
    expect(formatValue(12n)).toBe("12n")

    expect(classifyFailure({ message: "weird thing" })).toEqual({ kind: "pause", label: "weird thing" })
    expect(classifyFailure(undefined).kind).toBe("pause")
  })
  test("a long message cap never splits a surrogate pair", () => {
    const pair = "\u{1F600}"
    // The 160-unit cut would land on the pair's low half: back off and drop it whole.
    expect(classifyFailure({ message: `${"a".repeat(159)}${pair}tail` }).label).toBe("a".repeat(159))
    // A cut that lands right after a complete pair keeps it.
    expect(classifyFailure({ message: `${"a".repeat(158)}${pair}tail` }).label).toBe(`${"a".repeat(158)}${pair}`)
  })
  test("formatValue never throws on unserializable values", () => {
    // src/core/errors/index.ts promises a never-throwing renderer while building an error.
    expect(formatValue({ n: 12n })).toBe('{"n":"12n"}')
    expect(formatValue([1n, 2n])).toBe('["1n","2n"]')
    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(formatValue(circular)).toBe("[object Object]")
    const hostile = { toJSON() { throw new Error("no json") } }
    expect(formatValue(hostile)).toBe("[object Object]")
    const unprintable = { toJSON() { throw new Error("no json") }, toString() { throw new Error("no text") } }
    expect(formatValue(unprintable)).toBe("[unprintable value]")
    const badFunction = Object.assign(() => {}, { toString: () => { throw new Error("no text") } })
    expect(formatValue(badFunction)).toBe("[unprintable value]")
  })
  // Parametrized taxonomy per src/core/errors/index.ts status + pattern order (402/404/413/408/500, hook, capacity, timeout).
  const cases: Array<[string, Parameters<typeof classifyFailure>[0], FailureClass]> = [
    ["402 credit bare", { status: 402 }, "fatal"],
    ["402 payment required", { status: 402, message: "Payment Required" }, "fatal"],
    ["402 message credit", { message: "insufficient credit balance" }, "fatal"],
    ["404 model", { status: 404, message: "model gpt-x not found" }, "fatal"],
    ["404 bare model", { status: 404 }, "fatal"],
    ["404 session not found pauses, not model", { status: 404, message: "session not found" }, "pause"],
    ["413 context", { status: 413 }, "fatal"],
    ["413 context message", { status: 413, message: "prompt is too long" }, "fatal"],
    ["408 timeout", { status: 408 }, "transient"],
    ["500 server", { status: 500 }, "transient"],
    ["503 unavailable", { status: 503, message: "service unavailable" }, "transient"],
    ["529 overload", { status: 529, message: "Overloaded" }, "transient"],
    ["hook pauses", { message: "hook denied this turn" }, "pause"],
    ["capacity transient", { message: "capacity exceeded, try again" }, "transient"],
    ["timeout transient", { message: "request timed out" }, "transient"],
    ["evaluator timeout transient", { message: "evaluator timed out after 120s (attempt 1/3)" }, "transient"],
    ["AbortError transient", { message: "This operation was aborted" }, "transient"],
    ["429 bare pauses", { status: 429 }, "pause"],
    ["429 rate limit pauses", { status: 429, message: "Rate limit reached" }, "pause"],
    ["429 quota is fatal credit", { status: 429, message: "You exceeded your current quota" }, "fatal"],
    ["429 credit balance fatal", { status: 429, message: "insufficient credit" }, "fatal"],
    ["401 auth", { status: 401 }, "fatal"],
    ["403 auth", { status: 403 }, "fatal"],
    ["network transient", { message: "fetch failed: ECONNRESET" }, "transient"],
    ["unknown pauses", { message: "weird thing" }, "pause"],
  ]
  for (const [name, input, kind] of cases) {
    test(`classify: ${name}`, () => {
      expect(classifyFailure(input).kind).toBe(kind)
    })
  }
  test("isSessionNotFoundError only for session evidence, never a bare 404", () => {
    expect(isSessionNotFoundError({ status: 404, message: "session not found" })).toBeTrue()
    expect(isSessionNotFoundError(new Error("no such session"))).toBeTrue()
    expect(isSessionNotFoundError({ message: "unknown session" })).toBeTrue()
    // A bare 404 or a model 404 is ambiguous: the model may be the missing thing, and it rotates.
    expect(isSessionNotFoundError({ status: 404 })).toBeFalse()
    expect(isSessionNotFoundError({ status: 404, message: "model gpt-x not found" })).toBeFalse()
    expect(isSessionNotFoundError(new Error("ECONNRESET socket hang up"))).toBeFalse()
    expect(isSessionNotFoundError(undefined)).toBeFalse()
  })
  test("isNotFoundError only for definitive not-found", () => {
    expect(isNotFoundError({ status: 404, message: "session not found" })).toBeTrue()
    expect(isNotFoundError(new Error("session not found"))).toBeTrue()
    expect(isNotFoundError({ message: "no such session" })).toBeTrue()
    expect(isNotFoundError(new Error("ECONNRESET socket hang up"))).toBeFalse()
    expect(isNotFoundError(new Error("timeout"))).toBeFalse()
    expect(isNotFoundError(undefined)).toBeFalse()
    expect(isNotFoundError(null)).toBeFalse()
    // An array is not a record, even when it carries the fields as props.
    expect(isNotFoundError(Object.assign([], { status: 404, message: "session not found" }))).toBeFalse()
  })
})

describe("errorMessage", () => {
  test("reads a message from an Error or a plain record", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom")
    expect(errorMessage({ message: "plain" })).toBe("plain")
    expect(errorMessage("text")).toBe("text")
    expect(errorMessage(undefined)).toBe("undefined")
  })
  test("an array is not a record, even when it carries a message prop", () => {
    // The foundation isRecord excludes arrays, so an array falls back to String(array).
    expect(errorMessage(Object.assign(["a", "b"], { message: "nope" }))).toBe("a,b")
  })
  test("never throws on unprintable thrown values", () => {
    // Like formatValue/errorSignature, reporting must not break on a value String() cannot print.
    expect(errorMessage({ toString() { throw new Error("no text") } })).toBe("[unprintable value]")
    expect(errorMessage(Object.create(null))).toBe("[unprintable value]")
    expect(errorMessage({ message: Object.create(null) })).toBe("[unprintable value]")
    expect(errorMessage({ message: { toString() { throw new Error("no text") } } })).toBe("[unprintable value]")
    const badMessage = new Error("placeholder")
    ;(badMessage as { message: unknown }).message = Object.create(null)
    expect(errorMessage(badMessage)).toBe("[unprintable value]")
    const throwingGetter = Object.defineProperty({}, "message", {
      get() { throw new Error("no message") },
    })
    expect(errorMessage(throwingGetter)).toBe("[unprintable value]")
  })
})

describe("errorSignature", () => {
  test("keeps the String(error) convention for dedupe keys", () => {
    expect(errorSignature(new Error("boom"))).toBe("Error: boom")
    expect(errorSignature("plain text")).toBe("plain text")
    expect(errorSignature(undefined)).toBe("undefined")
    expect(errorSignature({ code: "EACCES" })).toBe(String({ code: "EACCES" }))
  })
  test("never throws while reporting a hostile error", () => {
    // A warn-once path must not break the caller it is reporting for.
    const hostile = { toString() { throw new Error("no text") } }
    expect(errorSignature(hostile)).toBe("[unprintable value]")
  })
})
