/**
 * trackMarkdownLines sits close to its bloat-budget cap: 17490 of 18000 (97.2%) after the
 * opencode-style-habits lease, so a large doc addition now fails `check:bloat` at merge time.
 * This pin keeps the pressure filed: an item in the live improvement backlog names the cap
 * knob, so the next agent prunes before the ceiling instead of meeting it at merge. It checks
 * existence, not status, so closing the item after the prune is not a test failure.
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