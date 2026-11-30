import { describe, expect, test } from "bun:test"
import type { EvaluationResult } from "../../src/runtime/ports.ts"
import { SID, flush, MemoryStorage, harness, notMet } from "./controller-harness.ts"

/**
 * Plain /goal assertions that used to live in test/runtime/loop.test.ts. The loop fixtures around them
 * are gone with the judge-driven state machine; the underlying controller behavior is not.
 */
describe("plain /goal regression coverage ported from the removed loop suite", () => {
  test("an epoch-invalidated in-flight evaluation emits changed(evaluating:false)", async () => {
    const h = harness()
    await h.set("all tests pass")
    let release!: (value: EvaluationResult) => void
    const gate = new Promise<EvaluationResult>((resolve) => { release = resolve })
    h.verdicts.push(() => gate)
    const turning = h.turn()
    await flush()
    await flush()
    expect(h.changes.some((c) => c?.evaluating === true)).toBe(true)
    h.controller.onUserPrompt(SID) // supersedes the in-flight evaluation: epoch++, abort, flag flip
    expect(h.changes.findLast((c) => c?.evaluating === false)).toBeDefined()
    release(notMet("late verdict"))
    await turning // the stale verdict is discarded cleanly, nothing throws
  })

  test("an execution interrupted while a turn defers on background work emits changed(waiting:false)", async () => {
    const h = harness()
    await h.set("all tests pass")
    h.verdicts.push(notMet())
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn(0) // evaluation deferred; firstDefer emits waiting:true
    expect(h.changes.some((c) => c?.waiting === true)).toBe(true)
    h.controller.onExecutionInterrupted(SID, "superseded")
    expect(h.changes.findLast((c) => c?.waiting === false)).toBeDefined()
  })

  test("spend falls back to the stored record for sessions this instance never adopted", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("all tests pass")
    await first.controller.dispose()

    const second = harness({}, storage)
    expect(second.controller.get(SID)).toBeUndefined()
    const spend = await second.controller.spend(SID)
    expect(spend).toBeDefined()
    // Current usage (input 100) minus the arm-time baseline (input 100): a zero diff, not undefined.
    expect(spend!.input).toBe(0)
  })

  test("list() falls back to a storage restore when memory is empty", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("all tests pass")
    await first.controller.dispose()

    const second = harness({}, storage)
    expect(second.controller.list()).toEqual([])
    expect(await second.controller.restore()).toBe(1)
    expect(second.controller.list().map((s) => s.sessionID)).toEqual([SID])
  })

  test("a cleared record never reports queued, even with a dispatch in flight", async () => {
    const h = harness()
    await h.set("all tests pass")
    h.verdicts.push(notMet("not yet"))
    await h.turn()
    expect(h.controller.snapshot(SID)?.queued).toBe(true)
    h.controller.clear(SID)
    expect(h.controller.snapshot(SID)?.queued).toBe(false)
  })
})
