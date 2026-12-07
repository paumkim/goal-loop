import { describe, expect, test } from "bun:test"
import { hostSessionBusy } from "../../src/plugin/hooks/standby.ts"
import { BackgroundTracker } from "../../src/runtime/background.ts"

/**
 * Regression pins for the work-loop wake firing into a busy session (2026-12-07, ses_db253…):
 * retry wakes landed at 06:03:54Z/06:04:53Z while assistant steps streamed every ~2.5s. Two signals
 * conspired: `controller.isExecuting` drops its marker 400ms after the last stream delta (the
 * stream-idle judge trigger) and never re-adds it within the same execution, and the work watcher
 * discounted the host busy stamp by age alone (`staleAfterMs: WORK_IDLE_MS`) — so any execution
 * older than ~2 minutes with tool gaps read "completely idle" forever. The fix discounts the stamp
 * only on an observed terminal event (`endedAfterMs`), plus the tracker's terminal-event-fed
 * in-flight flag. Age alone must never read as idle.
 */

const trackerWithClock = (start: number) => {
  let now = start
  const tracker = new BackgroundTracker({ parentOf: async () => undefined, now: () => now })
  return { tracker, setNow: (value: number) => { now = value } }
}

describe("BackgroundTracker execution in-flight / last-end stamps", () => {
  test("in-flight from started until the terminal event, regardless of stream gaps", () => {
    const { tracker } = trackerWithClock(1_000)
    expect(tracker.executionInFlight("ses_1")).toBe(false)
    tracker.executionStarted("ses_1")
    expect(tracker.executionInFlight("ses_1")).toBe(true)
    // No delta/tool heartbeat re-arms or clears this: only executionEnded does.
    tracker.executionEnded("ses_1")
    expect(tracker.executionInFlight("ses_1")).toBe(false)
  })

  test("lastExecutionEndedAt records the observed end and a new execution clears it", () => {
    const { tracker, setNow } = trackerWithClock(1_000)
    expect(tracker.lastExecutionEndedAt("ses_1")).toBeUndefined()
    tracker.executionStarted("ses_1")
    setNow(5_000)
    tracker.executionEnded("ses_1")
    expect(tracker.lastExecutionEndedAt("ses_1")).toBe(5_000)

    tracker.executionStarted("ses_1")
    expect(tracker.lastExecutionEndedAt("ses_1")).toBeUndefined()
  })

  test("session deletion clears both the in-flight flag and the end stamp", () => {
    const { tracker } = trackerWithClock(1_000)
    tracker.executionStarted("ses_1")
    tracker.executionEnded("ses_1")
    tracker.executionStarted("ses_2")
    tracker.sessionDeleted("ses_1")
    tracker.sessionDeleted("ses_2")
    expect(tracker.lastExecutionEndedAt("ses_1")).toBeUndefined()
    expect(tracker.executionInFlight("ses_2")).toBe(false)
  })

  test("an end stamp is per-session: another session's end never discounts this one", () => {
    const { tracker } = trackerWithClock(1_000)
    tracker.executionStarted("ses_other")
    tracker.executionEnded("ses_other")
    expect(tracker.lastExecutionEndedAt("ses_1")).toBeUndefined()
    expect(tracker.executionInFlight("ses_1")).toBe(false)
  })
})

describe("hostSessionBusy endedAfterMs discount (work watcher probe)", () => {
  const ctxWithStamps = (time: unknown) =>
    ({
      session: { get: async () => ({ time }) },
    }) as any

  test("an old busy stamp with no observed end still blocks — age alone never reads idle", async () => {
    // The live-turn case: execution started long ago, host still busy, nothing ended. This is the
    // exact shape the age-based stale bound used to wave through into a busy session.
    expect(await hostSessionBusy(ctxWithStamps({ busy: 1_000, idle: 500 }), "ses_1", { endedAfterMs: undefined })).toBe(true)
    expect(await hostSessionBusy(ctxWithStamps({ busy: 1_000 }), "ses_1", {})).toBe(true)
  })

  test("an end observed at/after the busy stamp discounts it (compaction-abort residue)", async () => {
    // The turn ended (terminal event seen) but the host never stamped idle: busy > idle forever,
    // yet nothing is executing — the wake must not stall on the residue.
    expect(await hostSessionBusy(ctxWithStamps({ busy: 1_000, idle: 500 }), "ses_1", { endedAfterMs: 1_000 })).toBe(false)
    expect(await hostSessionBusy(ctxWithStamps({ busy: 1_000, idle: 500 }), "ses_1", { endedAfterMs: 9_999 })).toBe(false)
    expect(await hostSessionBusy(ctxWithStamps({ busy: 1_000 }), "ses_1", { endedAfterMs: 1_500 })).toBe(false)
  })

  test("an end from a previous execution does not discount a newer busy stamp", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: 5_000, idle: 500 }), "ses_1", { endedAfterMs: 1_000 })).toBe(true)
  })

  test("a completed execution never blocks, observed end or not", async () => {
    const ctx = ctxWithStamps({ busy: 1_000, idle: 5_000 })
    expect(await hostSessionBusy(ctx, "ses_1", { endedAfterMs: undefined })).toBe(false)
    expect(await hostSessionBusy(ctx, "ses_1", { endedAfterMs: 9_999 })).toBe(false)
  })
})
