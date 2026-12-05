/**
 * The prompt surface used to export a whole second contract for the judge-driven loop: loop
 * continuation/re-anchor blocks, next-goal planners, their NO_GAP / LOOP_COMPLETE sentinels and two
 * context summarisers. Only the /goal and evaluation contracts remain. These pins check both the
 * facade files (source text) and the actual runtime export tables, then exercise the surviving
 * `directive()` and `historyBlock()` shapes so the gate is not satisfied by an empty module.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as Facade from "../../src/core/prompts.ts"
import * as Index from "../../src/core/prompts/index.ts"
import { directive } from "../../src/core/prompts.ts"
import { historyBlock } from "../../src/core/prompts/shared.ts"
import type { CommitPolicy } from "../../src/core/foundation/types.ts"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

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
] as const

const COMMIT: CommitPolicy = { required: false, branch: "dev", reason: "test" }

describe("retired prompt builders are not exported", () => {
  test("neither prompts.ts nor prompts/index.ts re-exports a retired builder", () => {
    for (const path of ["src/core/prompts.ts", "src/core/prompts/index.ts"]) {
      const source = read(path)
      expect(source.length, `${path} must be readable`).toBeGreaterThan(100)
      for (const name of RETIRED_BUILDERS) {
        expect(new RegExp(`\\b${name}\\b`).test(source), `${path} still mentions ${name}`).toBe(false)
      }
    }
  })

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
