/**
 * The 2026-12-08 gap audit files its findings in the live improvement backlog, and the work
 * belt's harvest step reads that ledger. This suite pins the two together: the ledger stays
 * valid feeder input (unique ids, known statuses, string dedupe keys) and every item id the
 * audit's "Filed backlog items" section names actually exists there. It checks existence, not
 * status, so closing an item later is not a test failure.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const AUDIT = readFileSync(join(ROOT, "docs/audits/repo-gap-audit-2026-12-08.md"), "utf8")
const LEDGER = JSON.parse(readFileSync(join(ROOT, "docs/improvement-backlog.json"), "utf8")) as {
  items: Array<{ id: string; status: string; dedupeKeys?: unknown }>
}

/** Ids from the audit's final section: the backticked list after its heading. */
const filedSection = AUDIT.split("## 6. Filed backlog items")[1] ?? ""
const filedIds = [...filedSection.matchAll(/`([a-z0-9-]+)`/g)].map((match) => match[1]!)

describe("repo gap audit", () => {
  test("the audit names the items it filed", () => {
    expect(filedIds.length).toBeGreaterThanOrEqual(10)
  })

  test("every filed id exists in the live backlog ledger", () => {
    const known = new Set(LEDGER.items.map((item) => item.id))
    const missing = filedIds.filter((id) => !known.has(id))
    expect(missing, `audit names ids absent from docs/improvement-backlog.json: ${missing.join(", ")}`).toEqual([])
  })

  test("the live ledger stays valid input for the belt harvest", () => {
    const ids = LEDGER.items.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of LEDGER.items) {
      expect(["open", "done"]).toContain(item.status)
      if (item.dedupeKeys !== undefined) {
        const keys: unknown = item.dedupeKeys
        expect(Array.isArray(keys) && keys.every((key) => typeof key === "string"), `${item.id} dedupeKeys`).toBe(true)
      }
    }
  })
})
