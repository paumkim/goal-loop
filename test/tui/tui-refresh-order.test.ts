/**
 * A mirror file is a best-effort copy of an earlier emission. Reading it next to a slow RPC let a
 * stale snapshot land last and roll the chrome back on reconnect and every stale tick. These tests
 * drive the ordered re-pull used by both paths: a slow RPC that resolves fresh must survive a mirror
 * that would answer stale immediately, and the mirror is consulted only when the RPC fails.
 *
 * The behaviors that used to live in the `app.tsx` setup closures — the storage refresher, the
 * guarded session puller, the dialog notice refresher, and the stale-session loops — now live in
 * factories in `src/tui/app-helpers.ts` and are tested behaviorally here.
 */
import { describe, expect, test } from "bun:test"
import { refreshThenStorage } from "../../src/tui.tsx"
import { createDialogNoticeRefresher, createSessionPuller, createStorageRefresher, expireEntriesAndSweepActivity, mirrorMissingConvergesLive, pullUnprovenSessions, repullStaleSessions } from "../../src/tui/app-helpers.ts"
import { RECENT_TERMINAL_WINDOW_MS, STALE_LIVE_ENTRY_MS } from "../../src/core/ui/hud.ts"
import { NO_ACTIVITY, type ActivityMap } from "../../src/tui/intent.ts"
import type { GoalSnapshotCacheEntry } from "../../src/core/telemetry/entries.ts"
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

})

const flushMicrotasks = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const deferredBoolean = () => {
  let resolve!: (value: boolean) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<boolean>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const captureConsoleError = async (run: () => Promise<boolean>): Promise<{ result: boolean; logged: unknown[][] }> => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    return { result: await run(), logged }
  } finally {
    console.error = original
  }
}

describe("createStorageRefresher", () => {
  test("a mirror hit puts the goal and resolves true without consulting the cached goal", async () => {
    const mirrored = goal("from the mirror")
    const puts: Array<[string, GoalSnapshot | null, boolean]> = []
    let cachedGoalCalls = 0
    const refreshFromStorage = createStorageRefresher({
      readMirror: () => mirrored,
      mirrorPresent: () => false,
      cachedGoal: () => { cachedGoalCalls += 1; return undefined },
      put: (sessionID, landed, fromPull) => { puts.push([sessionID, landed, fromPull]) },
    })
    expect(await refreshFromStorage("ses_a")).toBe(true)
    expect(puts).toEqual([["ses_a", mirrored, true]])
    expect(cachedGoalCalls).toBe(0)
  })

  test("an absent mirror converges a cached live entry to null through the pull intake", async () => {
    const puts: Array<[string, GoalSnapshot | null, boolean]> = []
    const refreshFromStorage = createStorageRefresher({
      readMirror: () => undefined,
      mirrorPresent: () => false,
      cachedGoal: () => goal("cached live"),
      put: (sessionID, landed, fromPull) => { puts.push([sessionID, landed, fromPull]) },
    })
    expect(await refreshFromStorage("ses_a")).toBe(true)
    expect(puts).toEqual([["ses_a", null, true]])
  })

  test("an absent mirror leaves a cached terminal entry alone", async () => {
    const puts: Array<[string, GoalSnapshot | null, boolean]> = []
    const refreshFromStorage = createStorageRefresher({
      readMirror: () => undefined,
      mirrorPresent: () => false,
      cachedGoal: () => ({ ...goal("done"), status: "achieved" }),
      put: (sessionID, landed, fromPull) => { puts.push([sessionID, landed, fromPull]) },
    })
    expect(await refreshFromStorage("ses_a")).toBe(false)
    expect(puts).toEqual([])
  })

  test("a disabled mirror (mirrorPresent undefined) resolves false without consulting the cache", async () => {
    const puts: Array<[string, GoalSnapshot | null, boolean]> = []
    let cachedGoalCalls = 0
    const refreshFromStorage = createStorageRefresher({
      readMirror: () => undefined,
      mirrorPresent: undefined,
      cachedGoal: () => { cachedGoalCalls += 1; return goal("cached live") },
      put: (sessionID, landed, fromPull) => { puts.push([sessionID, landed, fromPull]) },
    })
    expect(await refreshFromStorage("ses_a")).toBe(false)
    expect(puts).toEqual([])
    expect(cachedGoalCalls).toBe(0)
  })

  test("a faulting intake (put throws) logs to the host log and resolves false", async () => {
    const refreshFromStorage = createStorageRefresher({
      readMirror: () => goal("from the mirror"),
      mirrorPresent: () => false,
      cachedGoal: () => undefined,
      put: () => { throw new Error("intake down") },
    })
    const { result, logged } = await captureConsoleError(() => refreshFromStorage("ses_a"))
    expect(result).toBe(false)
    expect(logged.some((args) => String(args[0]).includes("storage refresh failed") && args[1] instanceof Error && (args[1] as Error).message === "intake down")).toBe(true)
  })

  test("a faulting cached-goal read logs to the host log and resolves false", async () => {
    const refreshFromStorage = createStorageRefresher({
      readMirror: () => undefined,
      mirrorPresent: () => false,
      cachedGoal: () => { throw new Error("cache down") },
      put: () => { throw new Error("put must not be reached") },
    })
    const { result, logged } = await captureConsoleError(() => refreshFromStorage("ses_a"))
    expect(result).toBe(false)
    expect(logged.some((args) => String(args[0]).includes("storage refresh failed") && args[1] instanceof Error && (args[1] as Error).message === "cache down")).toBe(true)
  })
})

describe("createSessionPuller", () => {
  test("pull takes the RPC answer when it resolves true and never consults storage", async () => {
    let storageCalls = 0
    const { pull } = createSessionPuller({
      refresh: async () => true,
      refreshFromStorage: async () => { storageCalls += 1; return false },
    })
    expect(await pull("ses_a")).toBe(true)
    expect(storageCalls).toBe(0)
  })

  test("pull falls back to storage when the RPC pull rejects, and takes storage's result", async () => {
    const logged: unknown[][] = []
    const original = console.error
    console.error = (...args: unknown[]) => { logged.push(args) }
    try {
      const storageCalls: string[] = []
      const { pull } = createSessionPuller({
        refresh: () => Promise.reject(new Error("rpc down")),
        refreshFromStorage: async (sessionID) => { storageCalls.push(sessionID); return true },
      })
      expect(await pull("ses_a")).toBe(true)
      expect(storageCalls).toEqual(["ses_a"])
    } finally {
      console.error = original
    }
  })

  test("pull falls back to storage when the RPC pull resolves false", async () => {
    const storageCalls: string[] = []
    const { pull } = createSessionPuller({
      refresh: async () => false,
      refreshFromStorage: async (sessionID) => { storageCalls.push(sessionID); return true },
    })
    expect(await pull("ses_a")).toBe(true)
    expect(storageCalls).toEqual(["ses_a"])
  })

  test("pullGuarded blocks a second pull for a hung session, allows another session, and re-pulls after the first settles", async () => {
    const { promise: hung, resolve: releaseHung } = deferredBoolean()
    const refreshCalls: string[] = []
    const { pullGuarded } = createSessionPuller({
      refresh: (sessionID) => {
        refreshCalls.push(sessionID)
        return sessionID === "ses_a" && refreshCalls.filter((sid) => sid === "ses_a").length === 1 ? hung : Promise.resolve(true)
      },
      refreshFromStorage: async () => true,
    })
    pullGuarded("ses_a")
    pullGuarded("ses_a")
    pullGuarded("ses_b")
    expect(refreshCalls).toEqual(["ses_a", "ses_b"])
    releaseHung(true)
    await flushMicrotasks()
    pullGuarded("ses_a")
    expect(refreshCalls).toEqual(["ses_a", "ses_b", "ses_a"])
    await flushMicrotasks()
  })

  test("pullGuarded clears its guard even when the pull resolves false via storage", async () => {
    const refreshCalls: string[] = []
    const { pullGuarded } = createSessionPuller({
      refresh: async (sessionID) => { refreshCalls.push(sessionID); return false },
      refreshFromStorage: async () => false,
    })
    pullGuarded("ses_a")
    pullGuarded("ses_a")
    await flushMicrotasks()
    pullGuarded("ses_a")
    expect(refreshCalls).toEqual(["ses_a", "ses_a"])
    await flushMicrotasks()
  })
})

describe("createDialogNoticeRefresher", () => {
  test("a same-session resolve true clears the notice-stale flag", async () => {
    const pending = deferredBoolean()
    const staleFlags: boolean[] = []
    const refreshDialogNotice = createDialogNoticeRefresher({
      refresh: () => pending.promise,
      currentDialogSession: () => "ses_a",
      setNoticeStale: (stale) => { staleFlags.push(stale) },
    })
    refreshDialogNotice("ses_a")
    pending.resolve(true)
    await flushMicrotasks()
    expect(staleFlags).toEqual([false])
  })

  test("a same-session resolve false sets the notice-stale flag without logging (the banner is the trace)", async () => {
    const pending = deferredBoolean()
    const staleFlags: boolean[] = []
    const logged: Array<[string, unknown]> = []
    const refreshDialogNotice = createDialogNoticeRefresher({
      refresh: () => pending.promise,
      currentDialogSession: () => "ses_a",
      setNoticeStale: (stale) => { staleFlags.push(stale) },
      logError: (where, error) => { logged.push([where, error]) },
    })
    refreshDialogNotice("ses_a")
    pending.resolve(false)
    await flushMicrotasks()
    expect(staleFlags).toEqual([true])
    expect(logged).toEqual([])
  })

  test("a same-session reject sets the notice-stale flag and logs the rejection", async () => {
    const pending = deferredBoolean()
    const staleFlags: boolean[] = []
    const logged: Array<[string, unknown]> = []
    const refreshDialogNotice = createDialogNoticeRefresher({
      refresh: () => pending.promise,
      currentDialogSession: () => "ses_a",
      setNoticeStale: (stale) => { staleFlags.push(stale) },
      logError: (where, error) => { logged.push([where, error]) },
    })
    refreshDialogNotice("ses_a")
    pending.reject(new Error("rpc down"))
    await flushMicrotasks()
    expect(staleFlags).toEqual([true])
    expect(logged).toHaveLength(1)
    expect(logged[0]?.[0]).toBe("dialog notice refresh failed")
    expect(String(logged[0]?.[1])).toContain("rpc down")
  })

  test("a refresh landing after a session switch never flips the new dialog's banner (resolve branch)", async () => {
    const pending = deferredBoolean()
    const staleFlags: boolean[] = []
    let currentSession: string | undefined = "ses_a"
    const refreshDialogNotice = createDialogNoticeRefresher({
      refresh: () => pending.promise,
      currentDialogSession: () => currentSession,
      setNoticeStale: (stale) => { staleFlags.push(stale) },
    })
    refreshDialogNotice("ses_a")
    currentSession = "ses_b"
    pending.resolve(true)
    await flushMicrotasks()
    expect(staleFlags).toEqual([])
  })

  test("a refresh landing after a session switch never flips the new dialog's banner (reject branch)", async () => {
    const pending = deferredBoolean()
    const staleFlags: boolean[] = []
    let currentSession: string | undefined = "ses_a"
    const refreshDialogNotice = createDialogNoticeRefresher({
      refresh: () => pending.promise,
      currentDialogSession: () => currentSession,
      setNoticeStale: (stale) => { staleFlags.push(stale) },
      logError: () => {},
    })
    refreshDialogNotice("ses_a")
    currentSession = "ses_b"
    pending.reject(new Error("rpc down"))
    await flushMicrotasks()
    expect(staleFlags).toEqual([])
  })
})

describe("stale-session loops", () => {
  test("repullStaleSessions re-pulls stale live, stale null, and recently-terminal entries — not fresh ones", () => {
    const entries = {
      ses_stale_live: { goal: goal("stale live"), receivedAt: now - STALE_LIVE_ENTRY_MS - 1 },
      ses_stale_null: { goal: null, receivedAt: now - STALE_LIVE_ENTRY_MS - 1 },
      ses_recent_terminal: { goal: { ...goal("done"), status: "achieved" as const }, receivedAt: now - STALE_LIVE_ENTRY_MS - 1, terminalAt: now - 1000 },
      ses_fresh_live: { goal: goal("fresh live"), receivedAt: now },
    }
    const repulled: string[] = []
    repullStaleSessions(entries, now, (sessionID) => { repulled.push(sessionID) })
    expect(repulled).toEqual(["ses_stale_live", "ses_stale_null", "ses_recent_terminal"])
  })

  test("pullUnprovenSessions pulls fresh live and null entries (minAge 0) but not terminal ones", () => {
    const entries = {
      ses_fresh_live: { goal: goal("fresh live"), receivedAt: now },
      ses_fresh_null: { goal: null, receivedAt: now },
      ses_terminal: { goal: { ...goal("done"), status: "achieved" as const }, receivedAt: now, terminalAt: now },
    }
    const pulled: string[] = []
    pullUnprovenSessions(entries, now, (sessionID) => { pulled.push(sessionID); return Promise.resolve(true) })
    expect(pulled).toEqual(["ses_fresh_live", "ses_fresh_null"])
  })
})

describe("the clock tick's end-of-life pass", () => {
  const terminal = (terminalAt?: number): GoalSnapshotCacheEntry => ({
    goal: { ...goal("done"), status: "achieved" as const },
    receivedAt: now,
    ...(terminalAt !== undefined ? { terminalAt } : {}),
  })
  const entries: Record<string, GoalSnapshotCacheEntry> = {
    ses_live: { goal: goal("still working"), receivedAt: now },
    ses_fresh_terminal: terminal(now - 1_000),
    ses_lapsed_terminal: terminal(now - RECENT_TERMINAL_WINDOW_MS - 1),
    ses_lapsed_kept: terminal(now - RECENT_TERMINAL_WINDOW_MS - 1),
    ses_null: { goal: null, receivedAt: now },
    ses_no_stamp: { goal: { ...goal("old done"), status: "achieved" as const }, receivedAt: now },
  }
  const activity: ActivityMap = {
    ses_live: NO_ACTIVITY,
    ses_lapsed_terminal: NO_ACTIVITY,
    ses_absent: NO_ACTIVITY,
  }
  const run = (overrides: { entries?: Record<string, GoalSnapshotCacheEntry>; activity?: ActivityMap; keepSessionID?: string | undefined } = {}) => {
    const sourceEntries = overrides.entries ?? entries
    const sourceActivity = overrides.activity ?? activity
    let nextEntries: Record<string, GoalSnapshotCacheEntry> | undefined
    let nextActivity: ActivityMap | undefined
    expireEntriesAndSweepActivity({
      entries: sourceEntries,
      nowMs: now,
      keepSessionID: "keepSessionID" in overrides ? overrides.keepSessionID : "ses_lapsed_kept",
      setEntries: (update) => { nextEntries = update(sourceEntries) },
      setActivity: (update) => { nextActivity = update(sourceActivity) },
    })
    return { nextEntries: nextEntries!, nextActivity: nextActivity! }
  }

  test("expires only lapsed terminal entries (the open dialog's record excepted) and sweeps activity to the survivors", () => {
    const { nextEntries, nextActivity } = run()
    expect(Object.keys(nextEntries).sort()).toEqual([
      "ses_fresh_terminal",
      "ses_lapsed_kept",
      "ses_live",
      "ses_no_stamp",
      "ses_null",
    ])
    // The in-flight-only activity of the expired session has no fade timer; the sweep is what clears it.
    expect(nextActivity).toEqual({ ses_live: NO_ACTIVITY })
  })

  test("the entries updater ignores its argument: expiry comes from the tick's single read, not the setter's view", () => {
    let update: ((previous: Record<string, GoalSnapshotCacheEntry>) => Record<string, GoalSnapshotCacheEntry>) | undefined
    expireEntriesAndSweepActivity({ entries, nowMs: now, keepSessionID: undefined, setEntries: (u) => { update = u }, setActivity: () => {} })
    const result = update!({ ses_bogus: { goal: null, receivedAt: 0 } })
    expect(result).not.toHaveProperty("ses_bogus")
    expect(result).not.toHaveProperty("ses_lapsed_terminal")
    expect(result).toHaveProperty("ses_live")
  })

  test("a pass with nothing to expire returns the same objects, so no repaint is scheduled", () => {
    const liveEntries = { ses_live: { goal: goal("still working"), receivedAt: now } }
    const liveActivity: ActivityMap = { ses_live: NO_ACTIVITY }
    const { nextEntries, nextActivity } = run({ entries: liveEntries, activity: liveActivity, keepSessionID: undefined })
    expect(nextEntries).toBe(liveEntries)
    expect(nextActivity).toBe(liveActivity)
  })

  test("the pass never mutates the tick's read, and feeding its output back changes nothing", () => {
    const entriesBefore = structuredClone(entries)
    const activityBefore = structuredClone(activity)
    const first = run()
    expect(entries).toEqual(entriesBefore)
    expect(activity).toEqual(activityBefore)
    const second = run({ entries: first.nextEntries, activity: first.nextActivity })
    expect(second.nextEntries).toBe(first.nextEntries)
    expect(second.nextActivity).toBe(first.nextActivity)
  })
})
