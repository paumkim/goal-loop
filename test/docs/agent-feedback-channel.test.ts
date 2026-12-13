/**
 * The agent feedback channel is filed as a backlog item, not built yet. This pin keeps the
 * entry honest while it is open: it exists in the live ledger, the ledger stays valid feeder
 * input (unique ids, known statuses, string dedupe keys), and the item carries the scoping
 * decision that makes it small (reuse the existing backlog path, no new store/server/UI) plus
 * the one genuinely new piece (cross-repo routing). Closing it later is not a failure: the
 * existence checks run only while the item is open.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const LEDGER = JSON.parse(readFileSync(join(ROOT, "docs/improvement-backlog.json"), "utf8")) as {
  items: Array<{ id: string; status: string; dedupeKeys?: unknown; finding?: string; improvement?: string }>
}
const item = LEDGER.items.find((entry) => entry.id === "agent-feedback-channel")

describe("agent feedback channel backlog entry", () => {
  test("the live ledger stays valid input for the belt harvest", () => {
    const ids = LEDGER.items.map((entry) => entry.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const entry of LEDGER.items) {
      expect(["open", "done"]).toContain(entry.status)
      if (entry.dedupeKeys !== undefined) {
        const keys: unknown = entry.dedupeKeys
        expect(Array.isArray(keys) && keys.every((key) => typeof key === "string"), `${entry.id} dedupeKeys`).toBe(true)
      }
    }
  })

  test("the item is filed with its scoping decision and the cross-repo gap", () => {
    expect(item).toBeDefined()
    if (item?.status !== "open") return
    expect(item.dedupeKeys).toEqual(["agent-feedback-channel"])
    expect(item.finding).toContain("per-repo")
    expect(item.improvement).toContain("Do not build a separate store, server or UI")
    expect(item.improvement).toContain("cross-repo routing")
  })
})
