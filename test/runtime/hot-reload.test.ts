import { describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import type { GoalRecord } from "../../src/core/foundation/types.ts"
import { SID, flush, MemoryStorage, harness } from "./controller-harness.ts"

describe("hot reload hands the goal to the new instance without stale writes", () => {
  test("commit, emit and notify share one disposal predicate", async () => {
    const source = await readFile(join(import.meta.dir, "..", "..", "src", "runtime", "controller", "core.ts"), "utf8")
    expect(source.match(/private canPublish\(\)/g) ?? []).toHaveLength(1)
    expect(source.match(/if \(!this\.canPublish\(\)\)/g) ?? []).toHaveLength(3)
    expect(source).not.toContain("this.disposed && !this.draining")
  })

  test("a disposed controller ignores late events instead of overwriting a restored goal", async () => {
    const storage = new MemoryStorage()
    const h = harness({}, storage)
    await h.set("restore the check")
    const key = `goal/v1/${SID}`
    const seeded = storage.data.get(key) as GoalRecord
    seeded.checkins = 3
    seeded.waitingSince = 1_000_000
    storage.data.set(key, seeded)
    await h.controller.dispose()

    const noticesBefore = h.notices.length
    const storedBefore = JSON.stringify(storage.data.get(key))
    // These events can still be routed to the old instance while the reloaded one restores the same record.
    h.controller.onUserPrompt(SID)
    h.controller.onExecutionInterrupted(SID, "user")
    await flush()
    expect(JSON.stringify(storage.data.get(key))).toBe(storedBefore)
    expect(h.notices.length).toBe(noticesBefore)
  })
})
