/**
 * Retirement guard for the planner reply parser in the priority-two suite.
 *
 * `src/core/judging/planner.ts` carried `parsePlanReply` and `needsDistillation` (plain-line
 * replies, brace handling, fence extraction, scope extraction). It was deleted with the goal
 * runtime and judge agents when goal-loop retired its own goal machinery: `/goal` is the host's
 * native command now. The module must stay gone; if it returns, repurpose this file onto its real
 * coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/planner.ts"

describe("planner reply parsing is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
