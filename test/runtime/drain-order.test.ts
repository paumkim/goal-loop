/**
 * Retirement guard: this file pinned the judged turn end and its drain ordering,
 * which the stream-idle judge trigger drove. The controller that owned both is gone.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { createRouter } from "../../src/runtime/events.ts"
import { SID, retired, silentLog, testCompactor } from "./controller-harness.ts"

describe("drain-order is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller.ts")
  })

  test("the router still dedupes a replayed event id", async () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor([]) })
    const event = { id: "same", type: "shell.created", data: { id: "sh1", status: "running", metadata: { sessionID: SID } } }
    route(event)
    route(event)
    expect((await background.busy(SID)).shells).toBe(1)
  })
})
