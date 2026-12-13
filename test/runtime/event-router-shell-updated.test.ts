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

  test("a throwing info getter falls back to the top-level id/status instead of escaping the router", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: silentLog, compactor: testCompactor([]) })
    await h.set()
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(1)
    // The info read sits outside the guard; a throwing getter used to propagate out of route()
    // and skip the update, leaving busy().shells stuck.
    const data: Record<string, unknown> = { id: "sh1", status: "exited" }
    Object.defineProperty(data, "info", { get: () => { throw new Error("hostile getter") } })
    route({ type: "shell.updated", data })
    expect((await background.busy(SID)).shells).toBe(0)
  })

  test("a throwing status getter falls back to the top-level status", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: silentLog, compactor: testCompactor([]) })
    await h.set()
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    route({ type: "shell.updated", data: { info: { id: "sh1", status: "exited", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(0)
    // info.status throws before the ?? fallback can run; the guard caught it and shellUpdated was
    // skipped entirely. The top-level running status must re-track the shell instead.
    const info: Record<string, unknown> = { id: "sh1", metadata: { sessionID: SID } }
    Object.defineProperty(info, "status", { get: () => { throw new Error("hostile getter") } })
    route({ type: "shell.updated", data: { info, status: "running" } })
    expect((await background.busy(SID)).shells).toBe(1)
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
