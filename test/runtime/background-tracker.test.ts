import { describe, expect, test } from "bun:test"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { SID } from "./controller-harness.ts"

describe("background tracker", () => {

  test("a rejecting parent lookup is reported once, rejects busy() as unknown instead of not-a-descendant, and deletion re-arms the report", async () => {
    const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
    let failing = true
    const tracker = new BackgroundTracker({
      parentOf: async () => {
        if (failing) throw new Error("host session read down")
        return SID
      },
      log: { info() {}, error() {}, warn: (message: string, fields?: Record<string, unknown>) => void warnings.push({ message, fields }) } as any,
    })
    // Running, but its parent link was never event-fed (created before listening), so busy()
    // must consult parentOf — the host-read path under test.
    tracker.executionStarted("worker")

    // Folding the rejection to undefined silently reads as "not a descendant" (0 subagents),
    // and every evaluation gate then judges while the worker still runs. Unknown must reject:
    // busy() callers already fail closed (defer/retry) on a rejected check. Exactly one warning
    // per failure run still leaves the trace.
    await expect(tracker.busy(SID)).rejects.toThrow("host session read down")
    await expect(tracker.busy(SID)).rejects.toThrow("host session read down")
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.message).toContain("background parent lookup failed")
    expect(warnings[0]!.fields).toMatchObject({ sessionID: "worker" })
    expect(String(warnings[0]!.fields?.error)).toContain("host session read down")

    // Recovery: the lookup succeeds, the worker counts again, and no new warning fires.
    failing = false
    expect(await tracker.busy(SID)).toEqual({ subagents: 1, shells: 0 })
    expect(warnings).toHaveLength(1)

    // Deletion forgets the cached parent and the reported failure, so a reused id whose
    // lookup fails again is a new run and reports again (still unknown, still rejecting).
    tracker.sessionDeleted("worker")
    tracker.executionStarted("worker")
    failing = true
    await expect(tracker.busy(SID)).rejects.toThrow("host session read down")
    expect(warnings).toHaveLength(2)
  })

  test("a throwing warn logger cannot mask the lookup failure busy() rejects with", async () => {
    const tracker = new BackgroundTracker({
      parentOf: async () => { throw new Error("host session read down") },
      log: { info() {}, error() {}, warn() { throw new Error("logger broken") } } as any,
    })
    tracker.executionStarted("worker")
    await expect(tracker.busy(SID)).rejects.toThrow("host session read down")
  })

  test("busy counts running descendants and shells for the owning session only", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => "ses_owner" })
    tracker.executionStarted("ses_worker")
    tracker.sessionCreated("ses_worker", "ses_owner")
    tracker.shellCreated("sh-1", "running", "ses_owner")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 1, shells: 1 })
    expect(await tracker.busy("ses_worker")).toEqual({ subagents: 0, shells: 0 })
  })
  test("shell status updates track running shells and drop ended ones", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined })
    tracker.shellCreated("sh-1", "running", "ses_owner")
    tracker.shellUpdated("sh-1", "running", "ses_other")
    tracker.shellUpdated("sh-1", "", "ses_other")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })
    tracker.shellEnded("sh-1")
    expect(await tracker.busy("ses_other")).toEqual({ subagents: 0, shells: 0 })
  })
  test("execution stamps follow terminal events and deletion clears them", () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined, now: () => 42 })
    tracker.executionStarted("ses_a")
    expect(tracker.executionInFlight("ses_a")).toBe(true)
    expect(tracker.lastExecutionEndedAt("ses_a")).toBeUndefined()
    tracker.executionEnded("ses_a")
    expect(tracker.executionInFlight("ses_a")).toBe(false)
    expect(tracker.lastExecutionEndedAt("ses_a")).toBe(42)
    tracker.sessionDeleted("ses_a")
    expect(tracker.lastExecutionEndedAt("ses_a")).toBeUndefined()
  })
})
