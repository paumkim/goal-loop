/**
 * Once markdownLines counted the verbatim workstream archive, it sat near its cap (17490 of
 * 18000). The live budget now measures live Markdown only (specs/archive/ excluded), which
 * resolved the pressure without deleting history. This pin keeps the backlog item reachable
 * either way: it is the on-demand note the work belt reads, not a status assertion.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")
const ledger = JSON.parse(read("docs/improvement-backlog.json")) as {
  items: Array<{ id: string; evidence?: string[] }>
}
const findItem = () => ledger.items.find((entry) => entry.id === "markdown-budget-headroom")
describe("markdown budget headroom", () => {
  test("the live backlog tracks the markdownLines pressure", () => {
    expect(findItem(), "backlog item markdown-budget-headroom is missing").toBeDefined()
  })
  test("the item points at the cap knob so the note stays actionable", () => {
    const evidence = (findItem()?.evidence ?? []).join("\n")
    expect(evidence).toContain("script/gate/bloat-budget.json")
  })
})