import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { createRouter } from "../../src/runtime/events.ts"
import { SID, silentLog, testCompactor } from "./controller-harness.ts"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("event router", () => {
  test("dedupes replayed events and routes shells/subagents to the tracker", async () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor([]) })
    route({ id: "c1", type: "session.created", data: { sessionID: "child", parentID: SID } })
    route({ id: "s1", type: "session.execution.started", data: { sessionID: "child" } })
    route({ id: "sh1", type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect(await background.busy(SID)).toEqual({ subagents: 1, shells: 1 })
    route({ id: "sh2", type: "shell.exited", data: { id: "sh1", status: "exited" } })
    route({ id: "s2", type: "session.execution.succeeded", data: { sessionID: "child" } })
    expect(await background.busy(SID)).toEqual({ subagents: 0, shells: 0 })
    // A replayed event id is ignored before it can re-track the shell.
    route({ id: "sh1", type: "shell.created", data: { info: { id: "sh1", status: "running", metadata: { sessionID: SID } } } })
    expect(await background.busy(SID)).toEqual({ subagents: 0, shells: 0 })
  })

  test("shell.updated and shell.exited (even without running status) update the tracker", async () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor([]) })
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
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor([]) })
    // The created event carries id/status/metadata at the top level, no `info` wrapper.
    route({ type: "shell.created", data: { id: "sh-top", status: "running", metadata: { sessionID: SID } } })
    expect((await background.busy(SID)).shells).toBe(1)
    // A present-but-empty `info` must not mask the top-level id or owner.
    route({ type: "shell.created", data: { id: "sh-top2", status: "running", info: {}, metadata: { sessionID: SID } } })
    expect((await background.busy(SID)).shells).toBe(2)
  })

  test("a failed execution hands the failure to the work-loop callback", () => {
    const failures: Array<{ sessionID: string; message: unknown }> = []
    const route = createRouter({
      background: new BackgroundTracker({ parentOf: async () => undefined }),
      log: silentLog,
      compactor: testCompactor([]),
      onExecutionFailed: (sessionID, error) => void failures.push({ sessionID, message: error?.message }),
    })
    route({ type: "session.execution.failed", data: { sessionID: SID, error: { message: "provider exploded" } } })
    expect(failures).toEqual([{ sessionID: SID, message: "provider exploded" }])
  })

  test("settled handlers throwing do not crash the router", () => {
    const throwing = {
      executionStarted: () => {
        throw new Error("boom started")
      },
      executionEnded: () => {
        throw new Error("boom ended")
      },
      sessionCreated: () => {
        throw new Error("boom created")
      },
      sessionDeleted: () => {
        throw new Error("boom deleted")
      },
      shellCreated: () => {
        throw new Error("boom shell")
      },
    } as any
    const errors: unknown[] = []
    const route = createRouter({ background: throwing, log: { info() {}, warn() {}, error: (_m: string, e?: any) => void errors.push(e) }, compactor: testCompactor([]) })
    expect(() => route({ type: "session.execution.started", data: { sessionID: SID } })).not.toThrow()
    expect(() => route({ type: "session.execution.succeeded", data: { sessionID: SID } })).not.toThrow()
    expect(() => route({ type: "session.execution.failed", data: { sessionID: SID, error: { message: "x" } } })).not.toThrow()
    expect(() => route({ type: "session.execution.interrupted", data: { sessionID: SID } })).not.toThrow()
    expect(() => route({ type: "session.created", data: { sessionID: "x" } })).not.toThrow()
    expect(() => route({ type: "session.deleted", data: { sessionID: "x" } })).not.toThrow()
    expect(() => route({ type: "shell.created", data: { id: "sh1", status: "running" } })).not.toThrow()
    expect(errors.length).toBeGreaterThanOrEqual(6)
  })

  test("a handler throwing an unprintable value is reported, never escaping the router", () => {
    // String(error) throws on a null-prototype value; rendering the failure must not break the
    // router's own never-propagates fence (guard -> fail).
    const hostile = Object.create(null)
    const throwing = {
      executionStarted: () => {
        throw hostile
      },
    } as any
    const errors: unknown[] = []
    const route = createRouter({ background: throwing, log: { info() {}, warn() {}, error: (_m: string, e?: any) => void errors.push(e) }, compactor: testCompactor([]) })
    expect(() => route({ type: "session.execution.started", data: { sessionID: SID } })).not.toThrow()
    expect(errors).toEqual([{ error: "[unprintable value]" }])
  })

  test("a throwing sessionID getter drops the event instead of escaping the router", () => {
    const started: string[] = []
    const fake = {
      executionStarted: (sessionID: string) => void started.push(sessionID),
    } as any
    const route = createRouter({ background: fake, log: silentLog, compactor: testCompactor([]) })
    const data: Record<string, unknown> = {}
    Object.defineProperty(data, "sessionID", { get: () => { throw new Error("hostile getter") } })
    route({ type: "session.execution.started", data })
    expect(started).toEqual([])
  })

  test("a throwing type getter drops the event instead of escaping the router", () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor([]) })
    const event: Record<string, unknown> = { data: { sessionID: SID } }
    Object.defineProperty(event, "type", { get: () => { throw new Error("hostile getter") } })
    route(event as any)
  })

  test("async handlers that reject are reported, never escaping the router", async () => {
    const rejecting = {
      executionEnded: async () => {
        throw new Error("boom ended")
      },
      shellEnded: async () => {
        throw new Error("boom shell")
      },
    } as any
    const errors: unknown[] = []
    const route = createRouter({
      background: rejecting,
      log: { info() {}, warn() {}, error: (_m: string, e?: any) => void errors.push(e) },
      compactor: testCompactor([]),
    })
    route({ id: "a1", type: "session.execution.succeeded", data: { sessionID: SID } })
    await flush()
    route({ id: "a2", type: "shell.exited", data: { id: "sh1" } })
    await flush()
    expect(errors.length).toBe(2)
  })

  test("a compaction failure keeps a record's message but not an array's", () => {
    const notices: Parameters<typeof testCompactor>[0] = []
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor(notices) })
    route({ type: "session.compaction.failed", data: { sessionID: SID, error: { message: "provider exploded" } } })
    expect(notices.at(-1)?.message).toBe("provider exploded")
    route({ type: "session.compaction.failed", data: { sessionID: SID, error: Object.assign([], { message: "array message" }) } })
    expect(notices.at(-1)?.message).toBe("unknown error")
  })

  test("unique-event observer runs once after replay dedup", () => {
    const seen: string[] = []
    const route = createRouter({
      background: new BackgroundTracker({ parentOf: async () => undefined }),
      log: silentLog,
      compactor: testCompactor([]),
      onEvent: (event) => void seen.push(event.id ?? ""),
    })
    const event = { id: "usage-1", type: "session.usage.updated", created: 1, data: { sessionID: SID } }
    route(event)
    route(event)
    expect(seen).toEqual(["usage-1"])
  })

  test("grandchildren count as background work", async () => {
    const parents: Record<string, string> = { grandchild: "child", child: SID }
    const background = new BackgroundTracker({ parentOf: async (id) => parents[id] })
    background.executionStarted("grandchild")
    expect((await background.busy(SID)).subagents).toBe(1)
  })
})
