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
