/**
 * A turn is judged when its provider stream goes idle, not when `session.execution.succeeded` arrives.
 * Turn-end resolution is asynchronous, so the drain must wait for it. This pins both facts at the router
 * boundary.
 */
import { describe, expect, test } from "bun:test"
import { createRouter, STREAM_IDLE_MS } from "../../src/runtime/events.ts"

const flush = () => new Promise((r) => setTimeout(r, 0))
const idle = () => new Promise((r) => setTimeout(r, STREAM_IDLE_MS + 40))

describe("event router drain ordering", () => {
  test("the judged turn end and its drain run after the stream goes idle", async () => {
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
    }
    const route = createRouter({
      controller: controller as any,
      background: {
        executionStarted: () => {}, executionEnded: () => {}, sessionCreated: () => {}, sessionDeleted: () => {},
        internalAgentOf: () => undefined,
      } as any,
      log: { info() {}, warn() {}, error() {} } as any,
      compactor: {
        onSessionDeleted: () => {}, noteCompactionStarted: () => {}, noteCompactionEnded: () => {},
      } as any,
    })

    // A terminal event alone is not a judge trigger: the report may still be streaming. It may drain,
    // but it must not resolve a turn end.
    route({ id: "s", type: "session.execution.succeeded", data: { sessionID: "ses_1" } })
    expect(order.filter((step) => step.startsWith("succeeded"))).toEqual([])
    // The stream has to go quiet first.
    order.length = 0
    route({ id: "d", type: "session.text.delta", data: { sessionID: "ses_1", delta: "hi" } })
    expect(order).toEqual([])
    await idle()
    expect(order).toEqual(["succeeded:start"])
    resolveSucceeded()
    await flush()
    expect(order).toEqual(["succeeded:start", "succeeded:end", "drain"])
  })
})