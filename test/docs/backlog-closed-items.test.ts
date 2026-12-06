/**
 * The archived improvement ledger (specs/archive/improvement-backlog.json) was frozen
 * when the backlog subsystem was deleted, so fix leases that landed afterwards never
 * updated its statuses. The close-closed-backlogs audit verified every open item
 * against HEAD and closed the 65 already resolved, each with closure evidence
 * (implementing commit or current-HEAD location). This pin keeps the ledger honest:
 * only the two items that still describe HEAD may remain open, and spot-checked
 * closures must carry their evidence hashes.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const ledger = JSON.parse(readFileSync(join(ROOT, "specs/archive/improvement-backlog.json"), "utf8")) as {
  items: Array<{ id: string; status: string; evidence?: string[] }>
}

const byId = new Map(ledger.items.map((item) => [item.id, item]))
const evidenceOf = (id: string): string => (byId.get(id)?.evidence ?? []).join("\n")

describe("archived improvement ledger closure audit", () => {
  test("only the two still-open findings remain open", () => {
    const open = ledger.items.filter((item) => item.status === "open").map((item) => item.id).sort()
    expect(open).toEqual(["merge-next-complexity", "test-source-grep-pins"])
    expect(ledger.items.filter((item) => item.status === "done")).toHaveLength(145)
  })

  test("ids are unique and every status is open or done", () => {
    expect(new Set(ledger.items.map((item) => item.id)).size).toBe(ledger.items.length)
    for (const item of ledger.items) expect(["open", "done"]).toContain(item.status)
  })

  test("spot-checked closures carry their implementing evidence", () => {
    // A same-slug fix lease that landed without updating the archived ledger.
    expect(byId.get("branch-exists-matches-directory")?.status).toBe("done")
    expect(evidenceOf("branch-exists-matches-directory")).toContain("53344898")
    // Fixed incidentally, with no same-slug lease.
    expect(byId.get("coordinator-detection-in-worktree-root")?.status).toBe("done")
    expect(evidenceOf("coordinator-detection-in-worktree-root")).toContain("7f1f4927")
    // Obsoleted by the audit-cuts subsystem deletion.
    expect(byId.get("improvement-backlog-double-validation")?.status).toBe("done")
    expect(evidenceOf("improvement-backlog-double-validation")).toContain("c4abec39")
    // Split across three later leases (free port, signal flush, poll retry).
    expect(byId.get("e2e-random-port-and-signal-flush")?.status).toBe("done")
    expect(evidenceOf("e2e-random-port-and-signal-flush")).toContain("9d1dd2ab")
  })
})
