/**
 * docs/judge-flow.md is a retirement record now: the judge child, its planner and the verdict
 * dispatch are gone. It must say so, point at the live runtime page, and keep only the surviving
 * messaging wake honest. The live wake renderer is `formatMessageWake`
 * (src/core/prompts/messaging.ts); the judge-era symbols below were deleted, so naming them would
 * teach an import that no longer exists.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { formatMessageWake } from "../../src/core/prompts/messaging.ts"

const ROOT = join(import.meta.dir, "..", "..")
const judgeFlow = readFileSync(join(ROOT, "docs", "judge-flow.md"), "utf8")

describe("judge-flow retirement record", () => {
  test("is marked historical and points at the live runtime page", () => {
    expect(judgeFlow).toContain("Historical record")
    expect(judgeFlow).toContain("runtime.html")
  })

  test("names the live message wake and never a retired judge symbol", () => {
    expect(typeof formatMessageWake).toBe("function")
    expect(judgeFlow).toContain("formatMessageWake")
    expect(judgeFlow).toContain("src/core/prompts/messaging.ts")
    for (const retired of ["spawnHostChild", "EvaluatorVerdictError", "MESSAGE_WAKE_TEXT", "evaluatorChildBySession", "planGoal"]) {
      expect(judgeFlow.includes(retired), `judge-flow.md still names retired symbol ${retired}`).toBe(false)
    }
  })
})
