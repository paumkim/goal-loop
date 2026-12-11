import { describe, expect, test } from "bun:test"
import { createRpcPump } from "../../src/tui/rpc-pump-setup.ts"

/** An iterable that yields the scripted events, then parks forever (no reconnect in the test). */
const scripted = (items: unknown[]): AsyncIterable<unknown> => ({
  [Symbol.asyncIterator]() {
    return {
      async next(): Promise<IteratorResult<unknown>> {
        if (items.length > 0) return { done: false, value: items.shift() }
        return new Promise<IteratorResult<unknown>>(() => {})
      },
    }
  },
})

/** An iterable with nothing to report: the pump parks awaiting the first event. */
const parked = (): AsyncIterable<unknown> => scripted([])

const drain = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

const captureConsoleError = () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  return {
    logged,
    restore: () => { console.error = original },
    countFor: (text: string) => logged.filter((args) => String(args[0]).includes(text)).length,
  }
}

const baseDeps = (overrides: Partial<Parameters<typeof createRpcPump>[0]> = {}): Parameters<typeof createRpcPump>[0] => ({
  subscribe: () => parked(),
  directory: () => undefined,
  put: () => {},
  statusDialogOpen: () => false,
  refreshOthers: () => {},
  onNotice: () => {},
  onTab: () => {},
  catchUp: () => {},
  ...overrides,
})

describe("createRpcPump tab stream", () => {
  test("a tab event opens the session and malformed events are ignored", async () => {
    const opened: string[] = []
    const queue = [
      { data: { sessionID: "ses_tab" } },
      { data: {} },
      { data: null },
      { data: { sessionID: 42 } },
      { data: { sessionID: "" } },
    ]
    const pump = createRpcPump({
      subscribe: (name) => (name === "tab" ? scripted(queue) : parked()),
      directory: () => undefined,
      put: () => {},
      statusDialogOpen: () => false,
      refreshOthers: () => {},
      onNotice: () => {},
      onTab: (sessionID) => opened.push(sessionID),
      catchUp: () => {},
    })
    try {
      await drain()
      // Only the one well-formed event opens a tab; every malformed shape is dropped without throwing.
      expect(opened).toEqual(["ses_tab"])
    } finally {
      pump.abort()
    }
  })

  test("a dropped changed stream is logged instead of silently re-subscribing", async () => {
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    const failing: AsyncIterable<unknown> = {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<unknown>> { throw new Error("bus gone") },
        }
      },
    }
    const pump = createRpcPump({
      subscribe: (name) => (name === "changed" ? failing : parked()),
      directory: () => undefined,
      put: () => {},
      statusDialogOpen: () => false,
      refreshOthers: () => {},
      onNotice: () => {},
      onTab: () => {},
      catchUp: () => {},
    })
    try {
      await drain()
      // The pump re-subscribes on its own, so without this trace a dead bus reads as a
      // quietly stale pill; the log line must name the stream and carry the failure.
      expect(logged.some((args) => String(args[0]).includes("rpc event stream dropped") && JSON.stringify(args[1]).includes("bus gone") && JSON.stringify(args[1]).includes("changed"))).toBe(true)
    } finally {
      pump.abort()
      console.error = original
    }
  })
})

describe("createRpcPump event-handler failures", () => {
  test("a throwing put on a changed event logs changed event handler failed and the pump survives", async () => {
    const captured = captureConsoleError()
    // A null goal is the cleared wire shape: parseChangedEvent narrows it without a full snapshot,
    // and the handler still reaches put — the injectable seam for the changed handler.
    const pump = createRpcPump(baseDeps({
      subscribe: (name) => (name === "changed" ? scripted([{ data: { sessionID: "ses_changed", goal: null } }]) : parked()),
      put: () => { throw new Error("intake exploded") },
    }))
    try {
      await drain()
      expect(captured.countFor("goal-loop: changed event handler failed")).toBe(1)
      expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "intake exploded")).toBe(true)
    } finally {
      pump.abort()
      captured.restore()
    }
  })

  test("a throwing onNotice on a notice event logs notice event handler failed", async () => {
    const captured = captureConsoleError()
    const notice = { sessionID: "ses_notice", kind: "achieved", level: "success", title: "Goal achieved", message: "condition met" }
    const pump = createRpcPump(baseDeps({
      subscribe: (name) => (name === "notice" ? scripted([{ data: notice }]) : parked()),
      onNotice: () => { throw new Error("notice sink gone") },
    }))
    try {
      await drain()
      expect(captured.countFor("goal-loop: notice event handler failed")).toBe(1)
      expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "notice sink gone")).toBe(true)
    } finally {
      pump.abort()
      captured.restore()
    }
  })

  test("a throwing onTab on a tab event logs tab event handler failed", async () => {
    const captured = captureConsoleError()
    const pump = createRpcPump(baseDeps({
      subscribe: (name) => (name === "tab" ? scripted([{ data: { sessionID: "ses_tab_throws" } }]) : parked()),
      onTab: () => { throw new Error("tab strip gone") },
    }))
    try {
      await drain()
      expect(captured.countFor("goal-loop: tab event handler failed")).toBe(1)
      expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "tab strip gone")).toBe(true)
    } finally {
      pump.abort()
      captured.restore()
    }
  })

  test("a dropped stream on every pump (changed, notice, tab) is traced through the shared pumpLog sink", async () => {
    const captured = captureConsoleError()
    const failingFor = (stream: string): AsyncIterable<unknown> => ({
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<unknown>> { throw new Error(`${stream} bus gone`) },
        }
      },
    })
    const pump = createRpcPump(baseDeps({
      subscribe: (name) => failingFor(name),
    }))
    try {
      await drain()
      for (const stream of ["changed", "notice", "tab"]) {
        expect(captured.logged.some((args) => String(args[0]).includes("goal-loop: rpc event stream dropped") && JSON.stringify(args[1]).includes(`"${stream}"`) && JSON.stringify(args[1]).includes(`${stream} bus gone`))).toBe(true)
      }
    } finally {
      pump.abort()
      captured.restore()
    }
  })

  test("a malformed event is logged once per stream while a parsed event still lands", async () => {
    const captured = captureConsoleError()
    const put: Array<[string, unknown]> = []
    const changed = [{ data: {} }, { data: {} }, { data: { sessionID: "ses_ok", goal: null } }, { data: {} }]
    const notice = [{ data: {} }, { data: {} }]
    const tab = [{ data: { sessionID: 42 } }, { data: { sessionID: "" } }]
    const pump = createRpcPump(baseDeps({
      subscribe: (name) => scripted(name === "changed" ? changed : name === "notice" ? notice : tab),
      put: (sessionID, goal) => { put.push([sessionID, goal]) },
    }))
    try {
      await drain()
      // A repeated malformed shape is one line per stream, never one per event.
      expect(captured.countFor("changed event dropped")).toBe(1)
      expect(captured.countFor("notice event dropped")).toBe(1)
      expect(captured.countFor("tab event dropped")).toBe(1)
      expect(put).toEqual([["ses_ok", null]])
    } finally {
      pump.abort()
      captured.restore()
    }
  })
})