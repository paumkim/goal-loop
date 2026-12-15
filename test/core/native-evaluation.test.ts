/**
 * Retirement guard for the native evaluation request.
 *
 * `src/core/prompts.ts` carried `nativeEvaluationRequest`, the `<goal-evaluation>` request that
 * wrapped the original goal, the condition and the parent summary for the judge. It was deleted
 * with the goal runtime and judge agents when goal-loop retired its own goal machinery: `/goal` is
 * the host's native command now, and the judge request is assembled by the host. The module must
 * stay gone; if it returns, repurpose this file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/prompts.ts"

describe("native evaluation request is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
