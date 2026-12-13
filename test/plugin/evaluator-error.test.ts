import { describe, expect, test } from "bun:test"
import { asEvaluatorError } from "../../src/plugin/setup.ts"
import { isUsageLimitError } from "../../src/core/errors/index.ts"

/** `asEvaluatorError` normalizes an unknown evaluator failure into an `Error`; rendering the failure must
 * never throw past it (a hostile/cyclic shape would otherwise escape as a bare TypeError and lose the
 * structured 429 fields the copy loop below exists to carry). */
describe("asEvaluatorError never throws on unprintable failure values", () => {
  test("a circular record with no message still returns an Error carrying its 429 status", () => {
    const failure: Record<string, unknown> = { status: 429 }
    failure.self = failure
    const error = asEvaluatorError(failure)
    expect(error.message).toContain("status 429")
    expect((error as unknown as Record<string, unknown>).status).toBe(429)
    expect(isUsageLimitError(error)).toBe(true)
  })

  test("a record carrying a BigInt field still returns an Error carrying its 429 status", () => {
    const error = asEvaluatorError({ status: 429, detail: 10n })
    expect(error.message).toContain("status 429")
    expect((error as unknown as Record<string, unknown>).status).toBe(429)
    expect(isUsageLimitError(error)).toBe(true)
  })

  test("a record whose message getter throws still returns an Error instead of throwing", () => {
    const failure = Object.defineProperty({ status: 429 }, "message", {
      get() {
        throw new TypeError("hostile getter")
      },
    })
    // A direct call (no `not.toThrow` wrapper: Bun reads a returned Error as a throw) — a throw fails here.
    expect(asEvaluatorError(failure)).toBeInstanceOf(Error)
    expect(asEvaluatorError(Object.create(null))).toBeInstanceOf(Error)
  })

  test("ordinary failures render exactly as before", () => {
    const quota = asEvaluatorError({ status: 429, type: "provider.free-limit", message: "slow down" })
    expect(quota.message).toBe("evaluator child failed (status 429 slow down)")
    expect((quota as unknown as Record<string, unknown>).status).toBe(429)
    expect((quota as unknown as Record<string, unknown>).type).toBe("provider.free-limit")
    expect(isUsageLimitError(quota)).toBe(true)
    expect(asEvaluatorError("boom").message).toBe("evaluator child failed (boom)")
    expect(asEvaluatorError(42).message).toBe("evaluator child failed (42)")
    const original = new Error("already an error")
    expect(asEvaluatorError(original)).toBe(original)
  })

  test("a non-record value whose rendering throws still returns an Error", () => {
    const hostile = [Object.create(null)]
    expect(asEvaluatorError(hostile)).toBeInstanceOf(Error)
  })
})
