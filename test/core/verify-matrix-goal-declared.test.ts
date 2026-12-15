/**
 * Retirement guard for the goal-declared verify matrix.
 *
 * `src/core/evidence/verify-matrix.ts` carried `parseGoalDeclaredChecks`, `computeScopePolicy`,
 * `resolveVerifyChecks` and `evaluateCoveragePolicy` (the typed directive parsing, check
 * resolution and broad-goal coverage policy). It was deleted with the goal runtime and judge
 * agents when goal-loop retired its own goal machinery: `/goal` is the host's native command now,
 * and the surviving evidence code only verifies records. The module must stay gone; if it
 * returns, repurpose this file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/evidence/verify-matrix.ts"

describe("goal-declared verify matrix is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
