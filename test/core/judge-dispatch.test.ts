/**
 * Retirement guard for the single judge dispatch point.
 *
 * `src/core/judging/judge-dispatch.ts` carried `classifyJudgeText`, which split verdict requests
 * from message requests so the two could never cross. It was deleted with the goal runtime and
 * judge agents when goal-loop retired its own goal machinery: `/goal` is the host's native command
 * now, and the host owns judge dispatch. The module must stay gone; if it returns, repurpose this
 * file onto its real coverage instead of passing vacuously.
 */
import { describe, expect, test } from "bun:test"

const RETIRED_MODULE = "../../src/core/judging/judge-dispatch.ts"

describe("judge dispatch is retired", () => {
  test("the module cannot be imported", async () => {
    await expect(import(RETIRED_MODULE)).rejects.toThrow()
  })
})
