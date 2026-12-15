/**
 * Retirement guard for the subagent-report filtering of judge evidence.
 *
 * `src/core/judging/transcript.ts` carried `withoutSubagentReports`, `renderParentSummary`,
 * `hasParentReport` and `currentTurnStart`, which kept a delegated child's completion report out of
 * the parent's judge evidence (and `evaluation-gate.ts` consumed the result). Both modules were
 * deleted with the goal runtime and judge agents when goal-loop retired its own goal machinery:
 * `/goal` is the host's native command now. The module must stay gone; if it returns, repurpose
 * this file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/transcript.ts"

describe("subagent-report filtering of judge evidence is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
