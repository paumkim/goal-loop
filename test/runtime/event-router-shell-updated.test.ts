import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { createRouter } from "../../src/runtime/events.ts"
import { SID, silentLog, testCompactor, harness } from "./controller-harness.ts"

describe("event router status-less shell.updated regression", () => {
  test("a shell.updated with no status anywhere keeps tracking the shell; shell.exited ends it", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: silentLog, compactor: testCompactor([]) })
    await h.set()
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(1)
    route({ type: "shell.updated", data: { info: { id: "sh1" } } })
    expect((await background.busy(SID)).shells).toBe(1)
    route({ type: "shell.exited", data: { id: "sh1" } })
    expect((await background.busy(SID)).shells).toBe(0)
  })
})
