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
})