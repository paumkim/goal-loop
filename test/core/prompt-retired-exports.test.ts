/**
 * The prompt surface used to export a whole second contract for the judge-driven loop: loop
 * continuation/re-anchor blocks, next-goal planners, their NO_GAP / LOOP_COMPLETE sentinels and two
 * context summarisers. Only the /goal and evaluation contracts remain. These pins check the
 * actual runtime export tables, then exercise the surviving
 * `directive()` and `historyBlock()` shapes so the gate is not satisfied by an empty module.
 */
import { describe, expect, test } from "bun:test"
import * as Facade from "../../src/core/prompts.ts"
import * as Index from "../../src/core/prompts/index.ts"
import { directive } from "../../src/core/prompts.ts"
import { historyBlock } from "../../src/core/prompts/shared.ts"
import type { CommitPolicy } from "../../src/core/foundation/types.ts"

const RETIRED_BUILDERS = [
  "summarizeInSession",
  "summarizeIndependently",
  "loopContinuation",
  "loopReanchor",
  "nextGoalInSession",
  "nextGoalIndependently",
  "parseNextCondition",
  "LOOP_COMPLETE",
  "isLoopComplete",
  "NO_GAP",
  "isNoGapSentinel",
  // The singular first-id key: production dedupes by the whole backgroundResultIDs set, so a
  // first-id-only key would hide every child added by a later merge (see mirror.ts).
  "backgroundResultID",
] as const

const COMMIT: CommitPolicy = { required: false, branch: "dev", reason: "test" }

describe("retired prompt builders are not exported", () => {
  test("the runtime export tables expose no retired builder", () => {
    for (const [label, table] of [["prompts.ts", Facade], ["prompts/index.ts", Index]] as const) {
      const exported = Object.keys(table)
      expect(exported.length, `${label} must still export the live builders`).toBeGreaterThan(10)
      for (const name of RETIRED_BUILDERS) expect(exported, `${label} exports ${name}`).not.toContain(name)
    }
    expect(typeof Facade.directive).toBe("function")
    expect(typeof Index.evaluateInSession).toBe("function")
  })
})

describe("surviving prompt shapes", () => {
  test("directive() emits the /goal contract and no <loop block", () => {
    const text = directive("make the checks pass", COMMIT)
    expect(text).toContain("<goal>")
    expect(text).toContain("make the checks pass")
    expect(text).toContain("</goal>")
    expect(text).not.toContain("<loop")
    expect(text).not.toContain("</loop>")
    // The planned variant skips the fuzzy/CLI essays but still carries no loop grammar.
    const planned = directive("make the checks pass", COMMIT, true)
    expect(planned).toContain("<goal>")
    expect(planned).not.toContain("<loop")
  })

  test("historyBlock([]) is the honest empty marker and entries stay one-line verdicts", () => {
    expect(historyBlock([])).toBe("(none yet)")
    const block = historyBlock([
      { condition: "ship the docs", summary: "docs landed" },
      { condition: "fix the tests", summary: "tests green" },
    ])
    expect(block).toBe("- ship the docs — docs landed\n- fix the tests — tests green")
    expect(block).not.toContain("<loop")
  })
})

describe("retired prompt constants", () => {
  test("the re-anchor history window is not exported", async () => {
    // loopReanchor is a retired builder; its window constant must not survive as a live-looking knob.
    const shared = await import("../../src/core/prompts/shared.ts")
    expect("REANCHOR_HISTORY_INJECT_LIMIT" in shared).toBe(false)
  })
})
