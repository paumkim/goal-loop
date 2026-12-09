/**
 * Pins the judge-independence-default decision (2026-12-09): the independent second vote
 * stays opt-in (`evaluator.consensus` default 1).
 *
 * The decision is recorded, not implemented, so this gate pins its durable anchors:
 *   - the code default is still the single native judge (a flip to 2 must be a deliberate
 *     change that also updates the rationale);
 *   - docs/judge-flow.md keeps the recorded decision and its three reasons;
 *   - the backlog item is closed with the decision evidence instead of silently reopening.
 *
 * Red without the decision record (the section is absent and the item is open), green with it.
 * The behavioral consensus paths themselves are pinned in test/runtime/evaluator.test.ts.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULTS } from "../../src/core/foundation/config.ts"

const ROOT = join(import.meta.dir, "..", "..")
const judgeFlow = readFileSync(join(ROOT, "docs", "judge-flow.md"), "utf8")
const backlog = JSON.parse(readFileSync(join(ROOT, "docs", "improvement-backlog.json"), "utf8")) as {
  items: Array<{ id: string; status: string; evidence?: string[] }>
}

describe("judge independence stays opt-in", () => {
  test("the default is the single native judge", () => {
    expect(DEFAULTS.consensus).toBe(1)
  })

  test("judge-flow.md records the decision and why a 2 default is not honest", () => {
    expect(judgeFlow).toContain("## Consensus default")
    expect(judgeFlow).toContain("`evaluator.consensus` stays **1**")
    // The three evidence-backed reasons: fail-closed without a model, inherit shares the
    // worker's model, and the second vote is a paid extra generation.
    expect(judgeFlow).toContain("fails closed")
    expect(judgeFlow).toContain("buys no independence")
    expect(judgeFlow).toContain("free-tier gate")
  })

  test("the backlog item is closed with the decision evidence", () => {
    const item = backlog.items.find((entry) => entry.id === "judge-independence-default")
    expect(item, "judge-independence-default missing from docs/improvement-backlog.json").toBeDefined()
    expect(item?.status).toBe("done")
    expect((item?.evidence ?? []).join("\n")).toContain("Decided in judge-independence-default")
  })
})
