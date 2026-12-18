/**
 * Retirement guard for the judge context-size estimate.
 *
 * `src/core/judging/context-size.ts` carried `estimateContextTokens` and `inputWindow`, which read
 * the post-compaction window instead of a stale cached total. It was deleted with the goal runtime
 * and judge agents when goal-loop retired its own goal machinery: `/goal` is the host's native
 * command now, and the surviving work-loop snapshot carries the host-provided `contextSize` /
 * `contextLimit` fields instead. The module must stay gone; if it returns, repurpose this file onto
 * its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/context-size.ts"

describe("judge context-size estimate is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
