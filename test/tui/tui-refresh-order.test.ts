/**
 * A mirror file is a best-effort copy of an earlier emission. Reading it next to a slow RPC let a
 * stale snapshot land last and roll the chrome back on reconnect and every stale tick. These tests
 * drive the ordered re-pull used by both paths: a slow RPC that resolves fresh must survive a mirror
 * that would answer stale immediately, and the mirror is consulted only when the RPC fails.
 *
 * Formally kept pin (residual-src-read-test-pins): the app.tsx setup-closure call sites below
 * are pending app-helpers extraction, so they have no behavioral equivalent yet.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { refreshThenStorage } from "../../src/tui.tsx"
import { mirrorMissingConvergesLive } from "../../src/tui/app-helpers.ts"
import { planningSnapshotId, type GoalSnapshot } from "../../src/core/foundation/types.ts"

const now = 1_800_000_000_000
const zero = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goal = (condition: string): GoalSnapshot => ({
  version: 1,
  id: "goal_race",
  sessionID: "ses_race",
  directory: "/work/project",
  condition,
  status: "active",
  setAt: now,
  startedAt: now,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [],
  elapsedMs: 1_000,
  evaluating: false,
  waiting: false,
})

describe("refreshThenStorage", () => {
  test("a slow fresh RPC wins and the stale mirror is never read", async () => {
    const fresh = goal("fresh condition from the server")
    const stale = goal("stale condition from the mirror file")
    const puts: string[] = []
    let mirrorReads = 0
    let release!: () => void
    const rpc = new Promise<boolean>((resolve) => { release = () => { puts.push(fresh.condition); resolve(true) } })
    const ok = refreshThenStorage(() => rpc, async () => {
      mirrorReads += 1
      puts.push(stale.condition)
      return true
    })
    await Promise.resolve()
    expect(mirrorReads).toBe(0)
    expect(puts).toEqual([])
    release()
    expect(await ok).toBe(true)
    expect(puts).toEqual([fresh.condition])
    expect(mirrorReads).toBe(0)
  })

  test("a rejected or malformed RPC falls back to the mirror, which resolves last on purpose", async () => {
    for (const rpc of [Promise.reject(new Error("rpc down")), Promise.resolve(false)]) {
      const stale = goal("stale but only available")
      const puts: string[] = []
      const ok = await refreshThenStorage(
        () => rpc,
        async () => { puts.push(stale.condition); return true },
      )
      expect(ok).toBe(true)
      expect(puts).toEqual([stale.condition])
    }
  })

  test("a failing mirror keeps the cached goal (helper resolves false, never rejects)", async () => {
    const ok = await refreshThenStorage(
      () => Promise.reject(new Error("rpc down")),
      () => Promise.reject(new Error("no mirror")),
    )
    expect(ok).toBe(false)
  })

  test("a rejected RPC pull is logged before the mirror backstops it", async () => {
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      const ok = await refreshThenStorage(
        () => Promise.reject(new Error("rpc down")),
        async () => true,
      )
      // Both fire-and-forget callers discard the boolean, so the log is the only trace when
      // the RPC bridge is wedged and every stale tick re-pulls into the same rejection.
      expect(ok).toBe(true)
      expect(logged.some((args) => String(args[0]).includes("refresh-then-storage") && args[1] instanceof Error && (args[1] as Error).message === "rpc down")).toBe(true)
    } finally {
      console.error = original
    }
  })

  test("a resolved-false (malformed) RPC pull does not log — only rejections do", async () => {
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      const ok = await refreshThenStorage(
        () => Promise.resolve(false),
        async () => true,
      )
      expect(ok).toBe(true)
      expect(logged).toEqual([])
    } finally {
      console.error = original
    }
  })

  test("a throwing error logger does not break the mirror fallback", async () => {
    const original = console.error
    console.error = () => { throw new Error("console gone") }
    try {
      const ok = await refreshThenStorage(
        () => Promise.reject(new Error("rpc down")),
        async () => true,
      )
      expect(ok).toBe(true)
    } finally {
      console.error = original
    }
  })

  test("reconnect and the stale tick both take the ordered path", () => {
    const src = readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8")
    // The two entry points are reconnect catch-up and the single-source stale helper. Both tick
    // lists route through the helper instead of calling refreshThenStorage inline.
    expect(src.match(/refreshThenStorage\(\(\) => refresh\(sessionID\), \(\) => refreshFromStorage\(sessionID\)\)/g)?.length).toBe(2)
    expect(src).not.toMatch(/void refresh\(sessionID\)\.catch\(\(\) => \{\}\)\s*\n\s*void refreshFromStorage\(sessionID\)/)
    expect(src).toMatch(/for \(const sessionID of staleUnprovenSessionIDs\(entries\(\), staleNow\)\) repullStale\(sessionID\)/)
    expect(src).toMatch(/for \(const sessionID of staleRecentlyTerminalSessionIDs\(entries\(\), staleNow\)\) repullStale\(sessionID\)/)
  })

  test("a dialog refresh landing after a session switch cannot flip the new dialog's stale banner", () => {
    const src = readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8")
    // The dialog-open refresh is async: opening session B's dialog before session A's refresh lands
    // let A's answer paint or clear the staleness banner on B. Both the resolve and reject branches
    // must apply only while the refreshed session is still the one on screen, and the old unguarded
    // one-liner must not come back.
    expect(src).toMatch(/if \(statusDialogSession\(\) === sessionID\) setDialogNoticeStale\(!fresh\)/)
    expect(src).toMatch(/if \(statusDialogSession\(\) === sessionID\) setDialogNoticeStale\(true\)/)
    expect(src).not.toMatch(/\.then\(\(fresh\) => setDialogNoticeStale\(!fresh\)\)/)
  })

  test("a missing mirror file converges only a cached live, non-planning entry", () => {
    // The clear-in-another-process case: the server removed the mirror and the RPC is dead,
    // so the absent file is the only convergence signal left for the cached live pill.
    expect(mirrorMissingConvergesLive(goal("live"), false)).toBe(true)
    expect(mirrorMissingConvergesLive({ ...goal("paused"), status: "paused" }, false)).toBe(true)
    // A file that is present but unusable (malformed, foreign) is not a clear — keep the cache.
    expect(mirrorMissingConvergesLive(goal("live"), true)).toBe(false)
    // Nothing live to converge: terminal and absent entries keep today's posture.
    expect(mirrorMissingConvergesLive({ ...goal("done"), status: "achieved" }, false)).toBe(false)
    expect(mirrorMissingConvergesLive(null, false)).toBe(false)
    expect(mirrorMissingConvergesLive(undefined, false)).toBe(false)
    // The arm-time planning placeholder has no persisted record and no mirror yet; it is not a clear.
    expect(mirrorMissingConvergesLive({ ...goal("planning"), id: planningSnapshotId("ses_race") }, false)).toBe(false)
  })

  test("refreshFromStorage converges a cached live entry when the mirror file is gone", () => {
    const src = readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8")
    // Absent file (not merely an unreadable one) plus a live cache entry routes through the
    // normal pull intake as null, so live→cleared releases the HUD arm and pin like any clear.
    expect(src).toMatch(/mirrorMissingConvergesLive\(entries\(\)\[sessionID\]\?\.goal, goalMirror\.has\(sessionID\)\)/)
    expect(src).toMatch(/put\(sessionID, null, true\)/)
  })

  test("a faulting storage refresh reaches the host log instead of folding to a silent false", () => {
    const src = readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8")
    const start = src.indexOf("const refreshFromStorage")
    const segment = src.slice(start, src.indexOf("const live =", start))
    // Mirror read faults already warn once inside the mirror and never throw here; what reaches
    // this catch is a faulting intake (put/entries), which folded to `false` with no trace while
    // both fire-and-forget callers discarded the outcome and the next tick retried the same fault.
    expect(segment).toContain('logUiError("storage refresh failed", error)')
    expect(segment).not.toMatch(/catch \{\s*return false/)
  })

  test("a hung re-pull blocks a second one for the same session", () => {
    const src = readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8")
    // A late answer from a stacked pull can last-write-win through put() and roll a live pill back,
    // hiding the current agent activity. The guard must be keyed by session and cleared in finally.
    expect(src).toMatch(/const repulling = new Set<string>\(\)/)
    expect(src).toMatch(/if \(repulling\.has\(sessionID\)\) return/)
    expect(src).toMatch(/\.finally\(\(\) => repulling\.delete\(sessionID\)\)/)
  })
})
