import { beforeEach, describe, expect, test } from "bun:test"
import type { EvaluationResult } from "../../src/runtime/ports.ts"
import { SID, flush, harness, notMet } from "./controller-harness.ts"

describe("GoalController", () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  test("pause causes persist on the record and clear on resume", async () => {
    h = harness({ stallTurns: 2 })
    await h.set()
    h.verdicts.push(notMet(), notMet())
    await h.turn(0)
    await h.turn(0)
    expect(h.controller.get(SID)?.status).toBe("paused")
    expect(h.controller.get(SID)?.pauseCause).toBe("stall")
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.get(SID)?.pauseCause).toBeUndefined()

    h = harness({ maxTurns: 1 })
    await h.set()
    h.verdicts.push(notMet())
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("paused")
    expect(h.controller.get(SID)?.pauseCause).toBe("cap")
  })

  test("user interrupt records the user cause; resume clears it", async () => {
    await h.set()
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionInterrupted(SID, "user")
    expect(h.controller.get(SID)?.status).toBe("paused")
    expect(h.controller.get(SID)?.pauseCause).toBe("user")
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.pauseCause).toBeUndefined()
  })

  test("hard turn limit pauses", async () => {
    h = harness({ maxTurns: 2 })
    await h.set()
    h.verdicts.push(notMet(), notMet())
    await h.turn()
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("paused")
    expect(h.controller.get(SID)?.reason).toContain("2-turn")
  })

  test("clear and aliases; status reports", async () => {
    await h.controller.command({ sessionID: SID, text: "", delivery: "steer" })
    expect(h.notices.at(-1)?.title).toBe("No goal set")
    await h.set()
    await h.controller.command({ sessionID: SID, text: "cancel", delivery: "steer" })
    expect(h.controller.get(SID)?.status).toBe("cleared")
    expect(h.notices.at(-1)?.message).toBe("all tests pass")
    await h.controller.command({ sessionID: SID, text: "off", delivery: "steer" })
    expect(h.notices.at(-1)?.title).toBe("No goal set")
  })

  test("a new goal replaces the active one", async () => {
    await h.set("first")
    await h.set("second")
    expect(h.controller.get(SID)?.condition).toBe("second")
    expect(h.notices.at(-1)?.title).toBe("Goal replaced")
  })

  test("clearing during evaluation drops the stale verdict", async () => {
    await h.set()
    let release!: (r: EvaluationResult) => void
    h.verdicts.push(() => new Promise((resolve) => (release = resolve)))
    h.controller.onExecutionStarted(SID)
    const ending = h.controller.onExecutionSucceeded(SID)
    await flush()
    expect(h.controller.snapshot(SID)?.evaluating).toBeTrue()
    h.controller.clear(SID)
    release(notMet())
    await ending
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.controller.get(SID)?.status).toBe("cleared")
  })

  test("a user turn starting mid-evaluation supersedes it", async () => {
    await h.set()
    let release!: (r: EvaluationResult) => void
    h.verdicts.push(() => new Promise((resolve) => (release = resolve)))
    const ending = h.controller.onExecutionSucceeded(SID)
    await flush()
    h.controller.onExecutionStarted(SID)
    release(notMet())
    await ending
    expect(h.calls.synthetic).toHaveLength(0)
    expect(h.controller.get(SID)?.turns).toBe(0)
  })

  test("a duplicate succeeded event is dropped as a straggler while the first turn is evaluating", async () => {
    const info: string[] = []
    h = harness({ log: { info: (m: string) => void info.push(m), warn() {}, error() {} } })
    await h.set()
    h.verdicts.push(() => new Promise(() => {})) // first evaluation stays in flight
    h.controller.onExecutionStarted(SID)
    h.controller.onToolCalled(SID)
    void h.controller.onExecutionSucceeded(SID)
    await flush()
    info.length = 0
    await h.controller.onExecutionSucceeded(SID)
    // Without a consumed-success marker the second success bumps the epoch and re-enters evaluation,
    // superseding the first attempt for one logical turn.
    expect(info.some((line) => line.includes("straggler dropped"))).toBe(true)
  })

})
