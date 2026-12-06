import { describe, expect, test } from "bun:test"
import type { GoalRecord } from "../../src/core/foundation/types.ts"
import { SID, flush, MemoryStorage, harness } from "./controller-harness.ts"

describe("hot reload hands the goal to the new instance without stale writes", () => {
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
    const changesBefore = h.changes.length
    const storedBefore = JSON.stringify(storage.data.get(key))
    // These events can still be routed to the old instance while the reloaded one restores the same record.
    h.controller.onUserPrompt(SID)
    h.controller.onExecutionInterrupted(SID, "user")
    // A directory move drives commit -> emit, and a bare status command drives notify: after
    // dispose none of the three publish paths (write, emitter.changed, emitter.notice) may fire.
    h.controller.noteSessionDirectory(SID, "D:/other/project")
    await h.controller.command({ sessionID: SID, text: "", delivery: "steer" })
    await flush()
    expect(JSON.stringify(storage.data.get(key))).toBe(storedBefore)
    expect(h.changes.length).toBe(changesBefore)
    expect(h.notices.length).toBe(noticesBefore)
  })
})
