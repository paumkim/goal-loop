/**
 * Retirement guard for the native evaluator report guards.
 *
 * `src/core/judging/evaluator-agent.ts` carried `verdictFromNativeReport` (foreign-rubric key
 * rejection, cached-verdict parsing) plus `isEvaluatorReport`, `echoedCondition` and `echoMatches`.
 * It was deleted with the goal runtime and judge agents when goal-loop retired its own goal
 * machinery: `/goal` is the host's native command now. The module must stay gone; if it returns,
 * repurpose this file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/evaluator-agent.ts"

describe("native evaluator report guards are retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
