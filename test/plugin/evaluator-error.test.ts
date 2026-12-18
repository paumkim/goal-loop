import { describe, expect, test } from "bun:test"
import { isUsageLimitError } from "../../src/core/errors/index.ts"

/**
 * The evaluator's `asEvaluatorError` normalizer is retired with the judge: nothing in goal-loop turns a
 * child failure into a rendered Error any more. The provider quota detector it fed survives, and it is
 * the one shared classifier for work-loop model rotation, so it still has to read hostile failure shapes
 * (cyclic records, BigInt fields, throwing getters, revoked carriers) without throwing: a 429 must stay a
 * 429 even when the value cannot be printed.
 */
describe("isUsageLimitError never throws on unprintable failure values", () => {
  test("a circular record with no message still reads as a 429", () => {
    const failure: Record<string, unknown> = { status: 429 }
    failure.self = failure
    expect(isUsageLimitError(failure)).toBe(true)
  })

  test("a record carrying a BigInt field still reads as a 429", () => {
    expect(isUsageLimitError({ status: 429, detail: 10n })).toBe(true)
  })

  test("a record whose message getter throws still classifies by status instead of throwing", () => {
    const failure = Object.defineProperty({ status: 429 }, "message", {
      get() {
        throw new TypeError("hostile getter")
      },
    })
    // A direct call (no `not.toThrow` wrapper: Bun reads a returned Error as a throw) - a throw fails here.
    expect(isUsageLimitError(failure)).toBe(true)
    expect(isUsageLimitError(Object.create(null))).toBe(false)
  })

  test("ordinary failures classify exactly as before", () => {
    expect(isUsageLimitError({ status: 429, type: "provider.free-limit", message: "slow down" })).toBe(true)
    expect(isUsageLimitError("boom")).toBe(false)
    expect(isUsageLimitError(42)).toBe(false)
    expect(isUsageLimitError(new Error("already an error"))).toBe(false)
  })

  test("a non-record value whose rendering throws still returns false", () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    expect(isUsageLimitError([Object.create(null)])).toBe(false)
    expect(isUsageLimitError(handle.proxy)).toBe(false)
  })
})
