import { describe, expect, test } from "bun:test"
import { SID, MemoryStorage, harness, notMet } from "./controller-harness.ts"

describe("background wait persists across a restart (Workstream XXVII)", () => {
  test("a deferred wait is persisted on the record and painted again after restore", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("restore me")
    first.setWork({ subagents: 1, shells: 0 })
    await first.turn()
    expect(first.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(first.controller.snapshot(SID)?.waitingSubagents).toBe(1)
    expect(first.changes.at(-1)?.waitingSubagents).toBe(1) // the TUI gets the count in the changed event
    await first.store.flush()
    const stored = storage.data.get(`goal/v1/${SID}`) as Record<string, unknown>
    expect(typeof stored.waitingSince).toBe("number")
    expect(stored.waitingSubagents).toBe(1)

    // A fresh process: runtime state is gone, so only the record can paint the wait.
    const second = harness({}, storage)
    expect(await second.controller.restore()).toBe(1)
    expect(second.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(second.controller.snapshot(SID)?.waitingSubagents).toBe(1)
  })

  test("a restored wait flips to active on the first post-reload heartbeat, pushed as an immediate changed event", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("restore me")
    first.setWork({ subagents: 1, shells: 0 })
    await first.turn()
    await first.store.flush()

    const second = harness({}, storage)
    expect(await second.controller.restore()).toBe(1)
    expect(second.controller.snapshot(SID)?.waiting).toBeTrue()
    const before = second.changes.length
    // The mirror still paints `waiting` from before the reload; the first heartbeat must push the flip
    // as a changed event instead of leaving the TUI to discover it on its 15s tick.
    second.controller.onExecutionStarted(SID)
    expect(second.controller.snapshot(SID)?.waiting).toBeFalse()
    expect(second.changes.length).toBe(before + 1)
    expect(second.changes.at(-1)?.waiting).toBeFalse()
  })

  test("the background-drain path clears a restored wait and drops the persisted twin", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("restore me")
    first.setWork({ subagents: 1, shells: 0 })
    await first.turn()
    await first.store.flush()

    const second = harness({}, storage)
    expect(await second.controller.restore()).toBe(1)
    second.setWork({ subagents: 0, shells: 0 })
    second.verdicts.push(notMet())
    // The child's end event routes here: the drain must find the restored deferral, clear it and evaluate.
    await second.controller.onBackgroundDrained()
    expect(second.requests).toHaveLength(1)
    expect(second.controller.snapshot(SID)?.waiting).toBeFalse()
    expect(second.controller.snapshot(SID)?.waitingSubagents).toBeUndefined()
    await second.store.flush()
    const stored = storage.data.get(`goal/v1/${SID}`) as Record<string, unknown>
    expect(stored.waitingSince).toBeUndefined()
    expect(stored.waitingSubagents).toBeUndefined()
    // A third process sees no wait.
    const third = harness({}, storage)
    expect(await third.controller.restore()).toBe(1)
    expect(third.controller.snapshot(SID)?.waiting).toBeFalse()
  })

  test("a busy-check rejection during drain is logged, kept waiting, and retried until it can evaluate", async () => {
    const warns: Array<{ message: string; extra?: unknown }> = []
    const log = {
      info() {},
      warn(message: string, extra?: unknown) {
        warns.push({ message, extra })
      },
      error() {},
    }
    const h = harness({ log })
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    h.setWork({ subagents: 0, shells: 0 })
    h.setBusyError(new Error("busy check failed"))
    h.verdicts.push(notMet("recovered"))
    await h.controller.onBackgroundDrained()
    expect(h.requests).toHaveLength(0)
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    expect(warns.some((e) => e.message === "goal busy check failed; will retry")).toBeTrue()
    expect(h.notices.some((n) => n.kind === "retry" && n.message.includes("Could not check background work state"))).toBeTrue()

    h.setBusyError(undefined)
    await h.clock.advance(15_000)
    expect(h.requests).toHaveLength(1)
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
  })
})
