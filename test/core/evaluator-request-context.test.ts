/**
 * Retirement guard for goal-grammar stripping around the judge request.
 *
 * `src/core/prompts.ts` carried `isGoalEvaluationMessage`, `stripGoalContext`, `stripGoalEvaluations`
 * and `nativeEvaluationRequest`: the context-hook grammar that had to keep a judge's own
 * `<goal-evaluation>` request even when the armed condition quoted a rendered `<goal>` kickoff. It
 * was deleted with the goal runtime and judge agents when goal-loop retired its own goal machinery:
 * `/goal` is the host's native command now. The module must stay gone; if it returns, repurpose this
 * file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/prompts.ts"

describe("goal-grammar stripping around the judge request is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
