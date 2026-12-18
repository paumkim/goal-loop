/**
 * Retirement guard for the pre-verdict abstention gate.
 *
 * `src/core/judging/evaluation-gate.ts` carried `evaluationAbstention` and `ABSTENTION_REASON`, the
 * predicate that deferred a bare evaluation request instead of emitting a verdict. It was deleted
 * with the goal runtime and judge agents when goal-loop retired its own goal machinery: `/goal` is
 * the host's native command now. The module must stay gone; if it returns, repurpose this file onto
 * its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/evaluation-gate.ts"

describe("pre-verdict abstention gate is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
