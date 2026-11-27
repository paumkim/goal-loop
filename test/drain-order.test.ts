/**
 * The owner's `succeeded` event resolves background state asynchronously. A drain fired alongside it must
 * wait for that resolution, or it scans before the deferral exists and leaves the verdict parked until a
 * check-in. This pins the ordering at the router boundary.
 */
import { describe, expect, test } from "bun:test"
import { createRouter } from "../src/runtime/events.ts"

const flush = () => new Promise((r) => setTimeout(r, 0))

describe("event router drain ordering", () => {
  test("the background drain runs only after turn-end resolution settles", async () => {
    const order: string[] = []
    let resolveSucceeded!: () => void
    const succeeded = new Promise<void>((resolve) => { resolveSucceeded = resolve })
    const controller = {
      noteSessionDirectory: () => {},
      ownerActive: () => false,
      onExecutionStarted: () => {},
      onToolCalled: () => {},
      onExecutionSucceeded: () => { order.push("succeeded:start"); return succeeded.then(() => void order.push("succeeded:end")) },
      onExecutionFailed: () => {},
      onExecutionInterrupted: () => {},
      onBackgroundDrained: () => { order.push("drain") },
      onSessionDeleted: () => {},
      onSessionMoved: () => {},
      onCompactionLanded: () => {},
    }
    const route = createRouter({
      controller: controller as any,
      background: {
        executionStarted: () => {}, executionEnded: () => {}, sessionCreated: () => {}, sessionDeleted: () => {},
        internalAgentOf: () => undefined, ancestorsOf: async () => [],
      } as any,
      log: { info() {}, warn() {}, error() {} } as any,
      compactor: {
        maybeCompact: () => {}, onSessionDeleted: () => {}, noteCompactionStarted: () => {}, noteCompactionEnded: () => {},
      } as any,
    })

    route({ id: "s", type: "session.execution.succeeded", data: { sessionID: "ses_1" } })
    expect(order).toEqual(["succeeded:start"])
    resolveSucceeded()
    await flush()
    expect(order).toEqual(["succeeded:start", "succeeded:end", "drain"])
  })
})
