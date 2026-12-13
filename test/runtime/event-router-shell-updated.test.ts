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

  test("a shell.updated with an unprintable status ends tracking like any non-running status", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: silentLog, compactor: testCompactor([]) })
    await h.set()
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(1)
    // String(status) throws on a null-prototype value; evaluating it as the call argument inside the
    // guard used to skip shellUpdated, leaving busy().shells > 0 and deferral looping.
    route({ type: "shell.updated", data: { info: { id: "sh1", status: Object.create(null), metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(0)
  })

  test("an array carrying record fields is not read as shell info or metadata", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: silentLog, compactor: testCompactor([]) })
    await h.set()
    // A crafted array is not a record: its props must not create a shell...
    route({ type: "shell.created", data: { info: Object.assign([], { id: "sh_arr", status: "running", metadata: { sessionID: SID } }) } })
    expect((await background.busy(SID)).shells).toBe(0)
    // ...nor attribute ownership through array-shaped metadata.
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: Object.assign([], { sessionID: SID }) } } })
    expect((await background.busy(SID)).shells).toBe(0)
  })
})
