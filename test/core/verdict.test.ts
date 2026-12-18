/**
 * Retirement guard for the judging verdict parser.
 *
 * `src/core/judging/verdict.ts` held `parseVerdict` (strict JSON, fenced JSON, synonym and
 * line-fallback parsing) and `isAlreadySatisfiedLanding`. Both were deleted with the goal runtime
 * and the judge agents when goal-loop retired its own goal machinery: `/goal` is the host's native
 * command now, so nothing in the surviving work-loop core parses a judge verdict. The module must
 * stay gone; if it ever returns, this file has to be repurposed onto its real coverage rather than
 * passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/verdict.ts"

describe("judging verdict parser is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
