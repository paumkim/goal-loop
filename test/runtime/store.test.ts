import { describe, expect, test } from "bun:test"
import { advanceScanCursor, systemClock } from "../../src/runtime/ports.ts"

/**
 * The two runtime helpers every controller consumer shares: the paginated-scan cursor guard and
 * the system clock. Both are production contracts with no direct pin of their own elsewhere:
 * `advanceScanCursor` exists so a malfunctioning scan fails instead of hanging, and the clock's
 * timer path is the one every goal timer runs on (tests elsewhere substitute a fake clock, so
 * the real one is otherwise never executed).
 */
describe("advanceScanCursor", () => {
  test("an absent or empty cursor is the last page", () => {
    const seen = new Set<string>()
    expect(advanceScanCursor(undefined, undefined, seen)).toBeUndefined()
    expect(advanceScanCursor("page-1", undefined, seen)).toBeUndefined()
    expect(advanceScanCursor("page-1", "", seen)).toBeUndefined()
    // Nothing was handed out, so nothing is remembered as seen.
    expect(seen.size).toBe(0)
  })

  test("a fresh cursor is handed out and remembered for the rest of the scan", () => {
    const seen = new Set<string>()
    expect(advanceScanCursor(undefined, "page-2", seen)).toBe("page-2")
    expect(advanceScanCursor("page-2", "page-3", seen)).toBe("page-3")
    expect([...seen]).toEqual(["page-2", "page-3"])
  })

  test("a cursor repeating the one just used throws instead of looping forever", () => {
    const seen = new Set<string>(["page-2"])
    expect(() => advanceScanCursor("page-2", "page-2", seen)).toThrow(/scan cursor did not advance/)
  })

  test("a cursor cycling back to an earlier page throws even when it is not the adjacent one", () => {
    const seen = new Set<string>()
    advanceScanCursor(undefined, "page-a", seen)
    advanceScanCursor("page-a", "page-b", seen)
    // page-a is not the previous cursor, so only the seen-set catches this cycle.
    expect(() => advanceScanCursor("page-b", "page-a", seen)).toThrow(/scan cursor did not advance: "page-a"/)
  })
})

describe("systemClock", () => {
  test("now() reads the wall clock", () => {
    const before = Date.now()
    const now = systemClock.now()
    const after = Date.now()
    expect(now).toBeGreaterThanOrEqual(before)
    expect(now).toBeLessThanOrEqual(after)
  })

  test("setTimeout fires the callback", async () => {
    await new Promise<void>((resolve) => systemClock.setTimeout(resolve, 1))
  })

  test("clearTimeout cancels an armed timer", async () => {
    let fired = false
    const handle = systemClock.setTimeout(() => {
      fired = true
    }, 5)
    systemClock.clearTimeout(handle)
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(fired).toBe(false)
  })

  test("a beyond-timer-range delay clamps instead of firing in ~1ms", async () => {
    // Above 2^31-1 a timer overflows (Bun fires it in ~1ms), so the system clock must clamp to the max timer delay.
    let fired = false
    const handle = systemClock.setTimeout(() => {
      fired = true
    }, Number.MAX_SAFE_INTEGER)
    try {
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(fired).toBe(false)
    } finally {
      systemClock.clearTimeout(handle)
    }
  })

  test("an armed goal timer is unref'd so it never keeps the host process alive", () => {
    const handle = systemClock.setTimeout(() => {}, 1_000) as { hasRef?: () => boolean }
    try {
      // unref() is the contract: a referenced timer would hold the host open just for a goal timer.
      expect(handle.hasRef?.()).toBe(false)
    } finally {
      systemClock.clearTimeout(handle)
    }
  })
})
