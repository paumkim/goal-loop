import { describe, expect, test } from "bun:test"
import { EVALUATOR_AGENT_ID } from "../../src/core/judging/evaluator-agent.ts"
import { PLAN_COMPLETION_KIND } from "../../src/core/judging/planner.ts"
import { BackgroundTracker } from "../../src/runtime/background.ts"
import { SID } from "./controller-harness.ts"

describe("background tracker", () => {
  const startChild = (tracker: BackgroundTracker, id: string, parentID = SID) => {
    tracker.sessionCreated(id, parentID)
    tracker.executionStarted(id)
  }

  test("the evaluator verdict and arm-time plan children do not count as delegated workers", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => SID })
    startChild(tracker, "judge")
    startChild(tracker, "plan")
    startChild(tracker, "worker")
    // Before registration every running descendant is a subagent, the harness children included.
    expect(await tracker.busy(SID)).toEqual({ subagents: 3, shells: 0 })

    // The plugin registers each internal child by id. Both the verdict and the arm-time plan run on the single
    // Evaluator agent; the plan tag is a completion kind, never a second agent identity.
    tracker.noteInternal("judge", EVALUATOR_AGENT_ID)
    tracker.noteInternal("plan", PLAN_COMPLETION_KIND)
    expect(await tracker.busy(SID)).toEqual({ subagents: 1, shells: 0 })
    expect(tracker.internalAgentOf("judge")).toBe(EVALUATOR_AGENT_ID)
    expect(tracker.internalAgentOf("plan")).toBe(PLAN_COMPLETION_KIND)
    expect(tracker.internalAgentOf("worker")).toBeUndefined()

    // A failed busy check would still fail closed; only the real worker keeps the verdict deferred.
    tracker.executionEnded("worker")
    expect(await tracker.busy(SID)).toEqual({ subagents: 0, shells: 0 })
  })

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

  test("re-registering a reused child is idempotent and deletion forgets its identity", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => SID })
    startChild(tracker, "judge")
    tracker.noteInternal("judge", "evaluator")
    tracker.noteInternal("judge", EVALUATOR_AGENT_ID) // same reused child on a later verdict
    expect(await tracker.busy(SID)).toEqual({ subagents: 0, shells: 0 })

    tracker.sessionDeleted("judge")
    expect(tracker.internalAgentOf("judge")).toBeUndefined()
    expect(await tracker.busy(SID)).toEqual({ subagents: 0, shells: 0 })
    startChild(tracker, "judge")
    expect(await tracker.busy(SID)).toEqual({ subagents: 1, shells: 0 })
  })
})
