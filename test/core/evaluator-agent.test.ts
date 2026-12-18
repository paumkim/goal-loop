/**
 * Retirement guard for the native evaluator verdict helpers.
 *
 * `src/core/judging/evaluator-agent.ts` carried `isEvaluatorReport`, `verdictFromNativeReport`,
 * `echoedCondition` and `echoMatches`, and `src/core/judging/transcript.ts` carried
 * `renderTranscript`. They were deleted with the goal runtime and judge agents when goal-loop
 * retired its own goal machinery: `/goal` is the host's native command now. The evaluator-agent
 * module must stay gone; if it returns, repurpose this file onto its real coverage instead of
 * passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/evaluator-agent.ts"

describe("native evaluator verdict helpers are retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
