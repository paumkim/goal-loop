import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { createRouter } from "../../src/runtime/events.ts"
import { SID, flush, idle, silentLog, testCompactor, harness, notMet } from "./controller-harness.ts"

describe("event router", () => {
  test("dedupes replayed events and routes shells/subagents to the tracker", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: { info() {}, warn() {}, error() {} }, compactor: testCompactor([]) })
    await h.set()
    route({ type: "session.created", data: { sessionID: "child", parentID: SID } })
    route({ type: "session.execution.started", data: { sessionID: "child" } })
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect(await background.busy(SID)).toEqual({ subagents: 1, shells: 1 })
    route({ type: "shell.exited", data: { id: "sh1", status: "exited" } })
    route({ id: "e1", type: "session.execution.succeeded", data: { sessionID: "child" } })
    expect(await background.busy(SID)).toEqual({ subagents: 0, shells: 0 })

    h.verdicts.push(notMet())
    // The judge fires on stream idle now; a replayed delta id is deduped before it can arm a second timer.
    route({ id: "e2", type: "session.text.delta", data: { sessionID: SID, delta: "done" } })
    route({ id: "e2", type: "session.text.delta", data: { sessionID: SID, delta: "done" } })
    await idle()
    expect(h.requests).toHaveLength(1)
  })

  test("shell.updated and shell.exited (even without running status) update the tracker", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: { info() {}, warn() {}, error() {} }, compactor: testCompactor([]) })
    await h.set()
    route({ type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(1)
    // Updated to a non-running status ends it.
    route({ type: "shell.updated", data: { info: { id: "sh1", status: "exited", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(0)
    // Updated to running with an owner tracks it again.
    route({ type: "shell.updated", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect((await background.busy(SID)).shells).toBe(1)
    // shell.exited without any status field still ends it.
    route({ type: "shell.exited", data: { id: "sh1" } })
    expect((await background.busy(SID)).shells).toBe(0)
  })

  test("shell.created reads the id/owner at the top level too, not only under info", async () => {
    const h = harness()
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: { info() {}, warn() {}, error() {} }, compactor: testCompactor([]) })
    await h.set()
    // The created event carries id/status/metadata at the top level, no `info` wrapper.
    route({ type: "shell.created", data: { id: "sh-top", status: "running", metadata: { sessionID: SID } } })
    expect((await background.busy(SID)).shells).toBe(1)
    // A present-but-empty `info` must not mask the top-level id or owner.
    route({ type: "shell.created", data: { id: "sh-top2", status: "running", info: {}, metadata: { sessionID: SID } } })
    expect((await background.busy(SID)).shells).toBe(2)
  })

  test("settled handlers throwing do not crash the router", () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const throwing = {
      hasRecord: async () => true,
      onExecutionStarted: () => {
        throw new Error("boom started")
      },
      onToolCalled: () => {
        throw new Error("boom tool")
      },
      onExecutionSucceeded: async () => {
        throw new Error("boom succeeded")
      },
      onExecutionFailed: () => {
        throw new Error("boom failed")
      },
      onExecutionInterrupted: () => {
        throw new Error("boom interrupted")
      },
      onBackgroundDrained: () => {
        throw new Error("boom drain")
      },
      onSessionDeleted: () => {
        throw new Error("boom deleted")
      },
    } as any
    const errors: unknown[] = []
    const route = createRouter({ controller: throwing, background, log: { info() {}, warn() {}, error: (_m: string, e?: any) => void errors.push(e) }, compactor: testCompactor([]) })
    expect(() => route({ type: "session.execution.started", data: { sessionID: SID } })).not.toThrow()
    expect(() => route({ type: "session.execution.failed", data: { sessionID: SID, error: { message: "x" } } })).not.toThrow()
    expect(() => route({ type: "session.execution.interrupted", data: { sessionID: SID, reason: "user" } })).not.toThrow()
    expect(() => route({ type: "session.tool.called", data: { sessionID: SID } })).not.toThrow()
    expect(errors.length).toBeGreaterThanOrEqual(3)
  })

  test("a handler throwing an unprintable value is reported, never escaping the router", () => {
    // String(error) throws on a null-prototype value; rendering the failure must not break the
    // router's own never-propagates fence (guard -> fail).
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const hostile = Object.create(null)
    const throwing = {
      hasRecord: async () => true,
      onExecutionStarted: () => {
        throw hostile
      },
    } as any
    const errors: unknown[] = []
    const route = createRouter({ controller: throwing, background, log: { info() {}, warn() {}, error: (_m: string, e?: any) => void errors.push(e) }, compactor: testCompactor([]) })
    expect(() => route({ type: "session.execution.started", data: { sessionID: SID } })).not.toThrow()
    expect(errors).toEqual([{ error: "[unprintable value]" }])
  })

  test("an unprintable interrupted reason still reaches the controller instead of stranding the goal", () => {
    // String(reason) throws on a null-prototype value; evaluating it as the call argument inside the
    // guard used to skip onExecutionInterrupted entirely, leaving the goal running forever.
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const reasons: string[] = []
    const fake = {
      hasRecord: async () => true,
      onExecutionInterrupted: (_sessionID: string, reason: string) => void reasons.push(reason),
      onBackgroundDrained: () => {},
    } as any
    const route = createRouter({ controller: fake, background, log: silentLog, compactor: testCompactor([]) })
    route({ type: "session.execution.interrupted", data: { sessionID: SID, reason: Object.create(null) } })
    expect(reasons).toEqual(["[unprintable value]"])
  })

  test("a throwing reason getter still reaches the controller with the default reason", () => {
    // Reading data.reason throws before errorSignature ever runs; inside the guard that used to skip
    // onExecutionInterrupted entirely, stranding the goal running.
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const reasons: string[] = []
    const fake = {
      hasRecord: async () => true,
      onExecutionInterrupted: (_sessionID: string, reason: string) => void reasons.push(reason),
      onBackgroundDrained: () => {},
    } as any
    const route = createRouter({ controller: fake, background, log: silentLog, compactor: testCompactor([]) })
    const data: Record<string, unknown> = { sessionID: SID }
    Object.defineProperty(data, "reason", { get: () => { throw new Error("hostile getter") } })
    route({ type: "session.execution.interrupted", data })
    expect(reasons).toEqual(["user"])
  })

  test("a throwing sessionID getter drops the event instead of escaping the router", () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const started: string[] = []
    const fake = {
      hasRecord: async () => true,
      onExecutionStarted: (sessionID: string) => void started.push(sessionID),
    } as any
    const route = createRouter({ controller: fake, background, log: silentLog, compactor: testCompactor([]) })
    const data: Record<string, unknown> = {}
    Object.defineProperty(data, "sessionID", { get: () => { throw new Error("hostile getter") } })
    route({ type: "session.execution.started", data })
    expect(started).toEqual([])
  })

  test("a revoked-proxy location carrier is treated as missing instead of escaping the router preamble", () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const started: string[] = []
    const fake = {
      hasRecord: async () => true,
      onExecutionStarted: (sessionID: string) => void started.push(sessionID),
    } as any
    const route = createRouter({ controller: fake, background, log: silentLog, compactor: testCompactor([]) })
    // The preamble narrows data.location through asRecord/isRecord outside the guard; a revoked
    // proxy there made Array.isArray throw straight out of the router, past the safeField hardening.
    const handle = Proxy.revocable({}, {})
    handle.revoke()
    route({ type: "session.execution.started", data: { sessionID: SID, location: handle.proxy } })
    expect(started).toEqual([SID])
  })

  test("a throwing type getter drops the event instead of escaping the router", () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const fake = { hasRecord: async () => true } as any
    const route = createRouter({ controller: fake, background, log: silentLog, compactor: testCompactor([]) })
    const event: Record<string, unknown> = { data: { sessionID: SID } }
    Object.defineProperty(event, "type", { get: () => { throw new Error("hostile getter") } })
    route(event as any)
  })

  test("async handlers that reject are reported, never escaping the router", async () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const rejecting = {
      hasRecord: async () => true,
      onExecutionSucceeded: async () => {
        throw new Error("boom succeeded")
      },
      onBackgroundDrained: async () => {
        throw new Error("boom drain")
      },
    } as any
    const failingCompactor = testCompactor([])
    const errors: unknown[] = []
    const route = createRouter({
      controller: rejecting,
      background,
      log: { info() {}, warn() {}, error: (_m: string, e?: any) => void errors.push(e) },
      compactor: failingCompactor,
    })
    route({ id: "a1", type: "session.text.delta", data: { sessionID: SID, delta: "x" } })
    await idle()
    route({ id: "a2", type: "session.compaction.ended", data: { sessionID: SID } })
    await flush()
    // 2 reports: the idle turn-end rejection and the drain hook's own rejection — the drain is wired and its
    // failures are reported, never escaping the router. Compaction landing is compactor-lifecycle only now.
    expect(errors.length).toBe(2)
  })

  test("a compaction failure keeps a record's message but not an array's", async () => {
    const h = harness()
    const notices: Parameters<typeof testCompactor>[0] = []
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ controller: h.controller, background, log: { info() {}, warn() {}, error() {} }, compactor: testCompactor(notices) })
    await h.set()
    route({ type: "session.compaction.failed", data: { sessionID: SID, error: { message: "provider exploded" } } })
    expect(notices.at(-1)?.message).toBe("provider exploded")
    route({ type: "session.compaction.failed", data: { sessionID: SID, error: Object.assign([], { message: "array message" }) } })
    expect(notices.at(-1)?.message).toBe("unknown error")
  })

  test("grandchildren count as background work", async () => {
    const parents: Record<string, string> = { grandchild: "child", child: SID }
    const background = new BackgroundTracker({ parentOf: async (id) => parents[id] })
    background.executionStarted("grandchild")
    expect((await background.busy(SID)).subagents).toBe(1)
  })

  test("a healthy store still short-circuits identical commits on the no-op marker", async () => {
    const h = harness()
    let saveCalls = 0
    const original = h.store.save.bind(h.store)
    h.store.save = async (record) => {
      saveCalls++
      return original(record)
    }
    await h.set("all tests pass")
    expect(saveCalls).toBe(1)
    h.controller.onUserPrompt(SID)
    await flush()
    // Identical record: no second durable write.
    expect(saveCalls).toBe(1)
  })
})
