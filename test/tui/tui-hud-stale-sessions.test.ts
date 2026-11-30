/**
 * Stale live / recent-terminal / expired terminal session predicates.
 */
import { now, hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs, expiredTerminalSessionIDs, STALE_LIVE_ENTRY_MS, RECENT_TERMINAL_WINDOW_MS } from "../../src/core/ui/hud.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

describe("staleUnprovenSessionIDs", () => {
  const liveEntry = (overrides: Partial<GoalSnapshot> = {}, receivedAt: number | undefined = now) =>
    ({ goal: plainGoal(overrides), receivedAt })
  test("returns sessions whose live snapshot is older than the floor", () => {
    const entries = {
      ses_1: liveEntry({}, now - STALE_LIVE_ENTRY_MS),
      ses_2: liveEntry({}, now - STALE_LIVE_ENTRY_MS - 1),
    }
    expect(staleUnprovenSessionIDs(entries, now).sort()).toEqual(["ses_1", "ses_2"])
  })
  test("excludes terminal goals", () => {
    const entries = {
      ses_achieved: liveEntry({ status: "achieved" }, now - STALE_LIVE_ENTRY_MS - 1),
      ses_cleared: liveEntry({ status: "cleared" }, now - STALE_LIVE_ENTRY_MS - 1),
    }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual([])
  })
  test("leaves fresh live snapshots alone", () => {
    const entries = { ses_fresh: liveEntry({}, now - STALE_LIVE_ENTRY_MS + 1000) }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual([])
  })
  test("a missing receivedAt counts as infinitely stale", () => {
    const entries = { ses_untimed: { goal: plainGoal() } }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual(["ses_untimed"])
  })
  test("includes a stale null-goal entry — the changed stream may have missed the arm", () => {
    const entries = { ses_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS - 1 } }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual(["ses_null"])
  })
  test("leaves a fresh null-goal entry alone", () => {
    const entries = { ses_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS + 1000 } }
    expect(staleUnprovenSessionIDs(entries, now)).toEqual([])
  })
  test("the floor is configurable", () => {
    const entries = {
      ses_live: liveEntry({}, now - 5000),
      ses_null: { goal: null, receivedAt: now - 5000 },
    }
    expect(staleUnprovenSessionIDs(entries, now, 4000).sort()).toEqual(["ses_live", "ses_null"])
    expect(staleUnprovenSessionIDs(entries, now, 10_000)).toEqual([])
  })
})

describe("staleRecentlyTerminalSessionIDs", () => {
  const terminalEntry = (overrides: Partial<GoalSnapshot> = {}, receivedAt: number | undefined = now - STALE_LIVE_ENTRY_MS - 1, terminalAt: number | undefined = now - 1000) =>
    ({ goal: plainGoal({ ...overrides, status: "achieved" }), receivedAt, terminalAt })
  test("selects a stale terminal entry inside the recent-terminal window", () => {
    const entries = { ses_done: terminalEntry() }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual(["ses_done"])
  })
  test("a terminal entry past the window is never selected, however stale it looks", () => {
    const entries = { ses_done: terminalEntry({}, now - STALE_LIVE_ENTRY_MS - 1, now - RECENT_TERMINAL_WINDOW_MS - 1) }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("a fresh terminal entry (inside the cadence) is left alone", () => {
    const entries = { ses_done: terminalEntry({}, now - STALE_LIVE_ENTRY_MS + 1000, now - 1000) }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("an entry without a terminalAt stamp is never selected", () => {
    const entries = { ses_unstamped: { goal: plainGoal({ status: "achieved" }), receivedAt: now - STALE_LIVE_ENTRY_MS - 1 } }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("null entries are never selected (the unproven predicate owns them), even with a stray stamp", () => {
    const entries = {
      ses_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS - 1, terminalAt: now - 1000 },
    }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("live entries are never selected, even with a stray stamp", () => {
    const entries = {
      ses_live: { goal: plainGoal({ status: "active" }), receivedAt: now - STALE_LIVE_ENTRY_MS - 1, terminalAt: now - 1000 },
    }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual([])
  })
  test("the window edge is inclusive — and excludes one ms past it", () => {
    const entries = { ses_edge: terminalEntry({}, now - STALE_LIVE_ENTRY_MS - 1, now - RECENT_TERMINAL_WINDOW_MS) }
    expect(staleRecentlyTerminalSessionIDs(entries, now)).toEqual(["ses_edge"])
  })
  test("the floor and window are configurable", () => {
    const entries = { ses_done: terminalEntry({}, now - 5000, now - 60_000) }
    expect(staleRecentlyTerminalSessionIDs(entries, now, 4000, 120_000)).toEqual(["ses_done"])
    expect(staleRecentlyTerminalSessionIDs(entries, now, 4000, 30_000)).toEqual([])
  })
})

describe("expiredTerminalSessionIDs", () => {
  const terminalEntry = (overrides: Partial<GoalSnapshot> = {}, receivedAt: number | undefined = now - 20 * 60_000, terminalAt: number | undefined = now - 11 * 60_000) =>
    ({ goal: plainGoal({ status: "achieved", ...overrides }), receivedAt, ...(terminalAt !== undefined ? { terminalAt } : {}) })

  test("a terminal entry past the window is expired", () => {
    const entries = { ses_done: terminalEntry() }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual(["ses_done"])
  })

  test("an entry inside the window is kept (it is still re-pulled until the window lapses)", () => {
    const entries = { ses_done: terminalEntry({}, now - STALE_LIVE_ENTRY_MS - 1, now - RECENT_TERMINAL_WINDOW_MS) }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual([])
  })

  test("the window edge is respected — one ms past it expires", () => {
    const entries = { ses_done: terminalEntry({}, now - 20 * 60_000, now - RECENT_TERMINAL_WINDOW_MS - 1) }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual(["ses_done"])
  })

  test("the kept (dialog) session is never expired", () => {
    const entries = { ses_done: terminalEntry() }
    expect(expiredTerminalSessionIDs(entries, now, "ses_done")).toEqual([])
  })

  test("null entries and live entries are never expired", () => {
    const entries = {
      ses_null: { goal: null, receivedAt: now - 20 * 60_000, terminalAt: now - 11 * 60_000 },
      ses_live: { goal: plainGoal({ status: "active" }), receivedAt: now - 20 * 60_000, terminalAt: now - 11 * 60_000 },
    }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual([])
  })

  test("an entry without a terminalAt stamp is never expired on a guess", () => {
    const entries = { ses_unstamped: { goal: plainGoal({ status: "achieved" }), receivedAt: now - 20 * 60_000 } }
    expect(expiredTerminalSessionIDs(entries, now)).toEqual([])
  })
})
