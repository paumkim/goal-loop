/**
 * The judge-independence decision is history: the consensus vote and the judge
 * were retired with the goal machinery. This guard keeps the record honest in
 * both directions:
 *   - docs/judge-flow.md may mention the old decision, but must not present
 *     `evaluator.consensus` as a live option to configure;
 *   - the closed backlog item keeps its decision evidence instead of silently
 *     reopening or vanishing.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const judgeFlow = readFileSync(join(ROOT, "docs", "judge-flow.md"), "utf8")
const backlog = JSON.parse(readFileSync(join(ROOT, "docs", "improvement-backlog.json"), "utf8")) as {
  items: Array<{ id: string; status: string; evidence?: string[] }>
}

describe("judge independence decision stays historical", () => {
  test("judge-flow.md does not present evaluator.consensus as a live option", () => {
    expect(judgeFlow).toContain("Historical record")
    expect(judgeFlow).not.toContain("`evaluator.consensus` stays **1**")
    expect(judgeFlow).not.toContain("Opt-in per repo/loop")
  })

  test("the backlog item is closed with the decision evidence", () => {
    const item = backlog.items.find((entry) => entry.id === "judge-independence-default")
    expect(item, "judge-independence-default missing from docs/improvement-backlog.json").toBeDefined()
    expect(item?.status).toBe("done")
    expect((item?.evidence ?? []).join("\n")).toContain("Decided in judge-independence-default")
  })
})
