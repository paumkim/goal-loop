/**
 * Retirement guard for the arm-time goal planner.
 *
 * `src/core/judging/planner.ts` carried `planGoalRequest`, `parsePlanReply`, `needsDistillation`,
 * `provenanceLine` and the plan-size caps: the planner that distilled a raw `/goal` body into a
 * condition plus scope before judging. It was deleted with the goal runtime and judge agents when
 * goal-loop retired its own goal machinery: `/goal` is the host's native command now. The module
 * must stay gone; if it returns, repurpose this file onto its real coverage instead of passing
 * vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/planner.ts"

describe("arm-time goal planner is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
