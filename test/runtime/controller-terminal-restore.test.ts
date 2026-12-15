import { beforeEach, describe, expect, test } from "bun:test"
import { finalReportDirective } from "../../src/core/prompts.ts"
import { SID, flush, MemoryStorage, harness, met, notMet } from "./controller-harness.ts"

describe("GoalController", () => {
  let h: ReturnType<typeof harness>
  beforeEach(() => {
    h = harness()
  })

  test("hasTerminalRecord is true only for a record that went terminal in this process (LXVII)", async () => {
    const first = harness()
    expect(first.controller.hasTerminalRecord(SID)).toBe(false)
    await first.set("all tests pass")
    expect(first.controller.hasTerminalRecord(SID)).toBe(false)
    first.verdicts.push(met("done"))
    await first.turn()
    expect(first.controller.get(SID)?.status).toBe("achieved")
    expect(first.controller.hasTerminalRecord(SID)).toBe(true)

    const second = harness()
    expect(second.controller.hasTerminalRecord(SID)).toBe(false)
    await second.set("another condition")
    second.controller.clear(SID)
    expect(second.controller.hasTerminalRecord(SID)).toBe(true)
    // A fresh live goal for the same session disarms the terminal signal.
    await second.set("yet another condition")
    expect(second.controller.hasTerminalRecord(SID)).toBe(false)
  })

  test("a terminal verdict arms exactly one final-report directive carrying the verdict", async () => {
    const h = harness()
    expect(h.controller.consumeFinalReport(SID)).toBeUndefined()
    await h.set("all tests pass")
    expect(h.controller.consumeFinalReport(SID)).toBeUndefined()
    h.verdicts.push(met("all checks green at HEAD abc123"))
    await h.turn()
    const directive = h.controller.consumeFinalReport(SID)
    expect(directive).toMatchObject({ status: "achieved" })
    expect(directive!.reason).toContain("all checks green at HEAD abc123")
    // One shot: the wake turn consumes it and a later user turn gets no stale instruction.
    expect(h.controller.consumeFinalReport(SID)).toBeUndefined()
    await h.set("a brand new condition")
    expect(h.controller.consumeFinalReport(SID)).toBeUndefined()
  })

  test("the final-report directive asks for one report and forbids a separate acknowledgment", () => {
    const text = finalReportDirective("achieved", "all checks green", 5)
    expect(text).toContain("after 5 iterations")
    expect(text).toContain("all checks green")
    expect(text).toMatch(/exactly ONE final report/)
    expect(text).toMatch(/no separate verdict acknowledgment/)
  })

  test("the quoted verdict reason never splits a surrogate pair", () => {
    const text = finalReportDirective("achieved", "a".repeat(399) + "\u{1F600}", 1)
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  test("an evaluated goal restores with its turn counter preserved; finished goals are not restored", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("restore me")
    first.verdicts.push(notMet())
    await first.turn()
    await first.store.flush()
    const second = harness({}, storage)
    expect(await second.controller.restore()).toBe(1)
    const goal = second.controller.get(SID)!
    // Renumbering a live goal to turn 1 on every reload re-tripped the zero-tool downgrade and produced
    // the same canned "no evidence of work" not_met forever, even when the judge saw real evidence.
    expect(goal).toMatchObject({ condition: "restore me", status: "active", turns: 1 })
    second.verdicts.push(met("recovered with fresh evidence"))
    await second.turn(0)
    expect(second.controller.get(SID)?.verdict).toBe("met")
    expect(second.controller.get(SID)?.reason).toContain("recovered with fresh evidence")

    second.controller.clear(SID)
    await second.store.flush()
    expect(await harness({}, storage).controller.restore()).toBe(0)
  })

  test("goals of deleted sessions are dropped on restore", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set()
    await first.store.flush()
    const second = harness({}, storage)
    second.setUsageFn(async () => {
      throw Object.assign(new Error("session not found"), { status: 404 })
    })
    expect(await second.controller.restore()).toBe(0)
    // Storage entry was removed, so a third restore also finds nothing.
    expect(await harness({}, storage).controller.restore()).toBe(0)
  })

  test("restore keeps goals on transient usage failure or unavailable usage", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("keep me")
    await first.store.flush()
    const second = harness({}, storage)
    second.setUsageFn(async () => {
      throw new Error("ECONNRESET socket hang up")
    })
    expect(await second.controller.restore()).toBe(1)
    expect(second.controller.get(SID)?.condition).toBe("keep me")
    expect(second.controller.get(SID)?.status).toBe("active")

    const third = harness({}, storage)
    third.setUsage(undefined)
    expect(await third.controller.restore()).toBe(1)
  })

  test("restore reseeds the spend baseline from a successful usage read", async () => {
    const storage = new MemoryStorage()
    const first = harness({}, storage)
    await first.set("restore me")
    await first.store.flush()
    const second = harness({}, storage)
    second.setUsageFn(async () => ({ cost: 3, input: 30, output: 3, reasoning: 0, cacheRead: 0, cacheWrite: 0 }))
    expect(await second.controller.restore()).toBe(1)
    expect(second.controller.get(SID)?.baseline).toMatchObject({ cost: 3, input: 30 })
  })

  test("resume at turn cap stays paused (message does not extend cap)", async () => {
    h = harness({ maxTurns: 2 })
    await h.set()
    h.verdicts.push(notMet(), notMet())
    await h.turn()
    await h.turn()
    expect(h.controller.get(SID)?.status).toBe("paused")
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("paused")
    expect(h.notices.at(-1)?.message).toContain("will not extend the cap")
  })

  test("deferred state is cleared on failure, interrupt and resume", async () => {
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    // Failure clears deferred/carried.
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionFailed(SID, { status: 401, message: "invalid api key" })
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
    // Deferred again, then interrupt clears it.
    await h.set()
    h.setWork({ subagents: 1, shells: 0 })
    await h.turn()
    expect(h.controller.snapshot(SID)?.waiting).toBeTrue()
    h.controller.onExecutionStarted(SID)
    h.controller.onExecutionInterrupted(SID, "user")
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
    expect(h.controller.get(SID)?.status).toBe("paused")
    // Resume clears any deferred state as well.
    h.controller.onUserPrompt(SID)
    expect(h.controller.get(SID)?.status).toBe("active")
    expect(h.controller.snapshot(SID)?.waiting).toBeFalse()
  })

  test("the final spend re-save emits a changed snapshot carrying the settled spend", async () => {
    await h.set()
    h.setUsage({ cost: 5, input: 500, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    h.verdicts.push(met("done"))
    await h.turn()
    await flush()
    expect(h.controller.get(SID)?.status).toBe("achieved")
    // The last changed event must carry the settled spend vs baseline — terminal goals are never
    // re-pulled by the TUI's stale-chrome guard, so this event is the only push they get.
    const last = h.changes.at(-1)
    expect(last?.spend).toBeDefined()
    expect(last?.spend?.cost).toBe(4)
  })

  test("terminal spend snapshot failure is handled, goal still finishes", async () => {
    await h.set()
    h.verdicts.push(met("done"))
    h.setUsageFn(async () => {
      throw new Error("usage unavailable")
    })
    await h.turn()
    await flush()
    expect(h.controller.get(SID)?.status).toBe("achieved")
    expect(h.controller.get(SID)?.final).toBeUndefined()
  })

  test("session deletion forgets the goal", async () => {
    await h.set()
    h.controller.onSessionDeleted(SID)
    expect(h.controller.get(SID)).toBeUndefined()
    expect(h.changes.at(-1)).toBeNull()
  })
})
