/**
 * Retirement guard: this file pinned the stream-idle judge trigger: activity resets, in-flight suppression, evaluator-child wake handling and planner interrupts.
 *
 * The server goal runtime was retired when /goal became the host's native command; the plugin keeps the work loop's background and event plumbing, compaction notices, messaging, session reports and the work RPC.
 */
import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { createRouter } from "../../src/runtime/events.ts"
import { SID, retired, silentLog, testCompactor } from "./controller-harness.ts"

describe("internal-wake is retired", () => {
  test("the retired modules cannot be imported back", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/evaluator.ts")
    await retired("../../src/harness.ts")
  })

  test("the surviving event router still routes execution events to the background tracker", async () => {
    const background = new BackgroundTracker({ parentOf: async () => undefined })
    const route = createRouter({ background, log: silentLog, compactor: testCompactor([]) })
    route({ id: "e1", type: "session.execution.started", data: { sessionID: SID } })
    expect(background.executionInFlight(SID)).toBe(true)
    route({ id: "e2", type: "session.execution.succeeded", data: { sessionID: SID } })
    expect(background.executionInFlight(SID)).toBe(false)
  })
})
