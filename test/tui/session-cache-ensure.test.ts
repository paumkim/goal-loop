/**
 * `ensure` is the lazy first-view pull. A resolved-false (malformed) answer already fell back to the
 * mirror, but a rejecting RPC — the wedged-bridge 500 storm this fallback exists for — landed in
 * `.catch`, which only released the retry marker: the mirror was never consulted on first view and
 * the rejection left no trace. These tests drive `createSessionCache.ensure` directly.
 */
import { describe, expect, test } from "bun:test"
import { createSessionCache } from "../../src/tui/session-cache.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import type { GoalSnapshotCacheEntry } from "../../src/core/telemetry/entries.ts"

const liveSnapshot = (): GoalSnapshot =>
  ({
    version: 1,
    id: "goal-1",
    sessionID: "ses_ensure",
    directory: "/work/project",
    condition: "tests pass",
    status: "active",
    setAt: 1_000,
    startedAt: 1_000,
    turns: 2,
    stall: 0,
    retries: 0,
    checkins: 0,
    baseline: { cost: 0.5, input: 10, output: 20, reasoning: 5, cacheRead: 1, cacheWrite: 2 },
    history: [{ turn: 1, verdict: "not_met", reason: "close", at: 900 }],
    elapsedMs: 60_000,
    evaluating: true,
    waiting: false,
  }) as unknown as GoalSnapshot

const flush = async () => {
  for (let tick = 0; tick < 3; tick++) await new Promise((resolve) => setTimeout(resolve, 0))
}

const harness = (deps: {
  readonly fetch: (sessionID: string) => Promise<unknown>
  readonly refreshFromStorage: (sessionID: string) => Promise<boolean>
  readonly releaseCompletion?: (sessionID: string) => void
}) => {
  let state: Record<string, GoalSnapshotCacheEntry> = {}
  const cache = createSessionCache({
    fetch: deps.fetch,
    entries: () => state,
    setEntries: ((updater: unknown) => {
      state =
        typeof updater === "function"
          ? (updater as (previous: typeof state) => typeof state)(state)
          : (updater as typeof state)
      return state
    }) as never,
    statusDialogSession: () => undefined,
    releaseCompletion: deps.releaseCompletion ?? (() => {}),
    noteTerminal: () => {},
    dropTerminal: () => {},
    refreshFromStorage: deps.refreshFromStorage,
  })
  return { cache, entries: () => state }
}

const captureConsoleError = () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  return {
    logged,
    restore: () => { console.error = original },
    countFor: (text: string) => logged.filter((args) => String(args[0]).includes(text)).length,
  }
}

describe("createSessionCache.ensure — first-view pull fallback", () => {
  test("a rejecting fetch falls back to storage and logs the rejection", async () => {
    const captured = captureConsoleError()
    const storageCalls: string[] = []
    try {
      const { cache } = harness({
        fetch: () => Promise.reject(new Error("rpc down")),
        refreshFromStorage: async (sessionID) => { storageCalls.push(sessionID); return true },
      })
      cache.ensure("ses_ensure")
      await flush()
      // The mirror is the backstop for exactly this case; pre-fix the rejection bypassed it.
      expect(storageCalls).toEqual(["ses_ensure"])
      expect(captured.countFor("ensure pull failed")).toBe(1)
      expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "rpc down")).toBe(true)
    } finally {
      captured.restore()
    }
  })

  test("the same rejection on retry does not re-log; a different error does", async () => {
    const captured = captureConsoleError()
    let failure = new Error("rpc down")
    try {
      const { cache } = harness({
        fetch: () => Promise.reject(failure),
        refreshFromStorage: async () => true,
      })
      cache.ensure("ses_ensure")
      await flush()
      // The marker is released on failure, so the next view retries the pull — that retry must
      // not repeat the same log line every render while the bridge stays wedged.
      cache.ensure("ses_ensure")
      await flush()
      expect(captured.countFor("ensure pull failed")).toBe(1)
      failure = new Error("rpc still down, differently")
      cache.ensure("ses_ensure")
      await flush()
      expect(captured.countFor("ensure pull failed")).toBe(2)
    } finally {
      captured.restore()
    }
  })

  test("a malformed (resolved-false) pull still falls back to storage without logging a pull failure", async () => {
    const captured = captureConsoleError()
    const storageCalls: string[] = []
    try {
      const { cache } = harness({
        fetch: () => Promise.resolve({}),
        refreshFromStorage: async (sessionID) => { storageCalls.push(sessionID); return true },
      })
      cache.ensure("ses_ensure")
      await flush()
      expect(storageCalls).toEqual(["ses_ensure"])
      expect(captured.countFor("ensure pull failed")).toBe(0)
    } finally {
      captured.restore()
    }
  })

  test("a successful pull never consults storage and clears the logged failure", async () => {
    const captured = captureConsoleError()
    let fail = true
    const storageCalls: string[] = []
    try {
      const { cache, entries } = harness({
        fetch: () => (fail ? Promise.reject(new Error("rpc down")) : Promise.resolve({ goal: liveSnapshot() })),
        refreshFromStorage: async (sessionID) => { storageCalls.push(sessionID); return false },
      })
      cache.ensure("ses_ensure")
      await flush()
      fail = false
      cache.ensure("ses_ensure")
      await flush()
      expect(entries()["ses_ensure"]?.goal?.condition).toBe("tests pass")
      // Storage was consulted only for the failed first pull, never for the successful retry.
      expect(storageCalls).toEqual(["ses_ensure"])
    } finally {
      captured.restore()
    }
  })

  test("a rejecting storage fallback is logged, not swallowed", async () => {
    const captured = captureConsoleError()
    try {
      const { cache } = harness({
        fetch: () => Promise.reject(new Error("rpc down")),
        refreshFromStorage: () => Promise.reject(new Error("mirror exploded")),
      })
      cache.ensure("ses_ensure")
      await flush()
      expect(captured.countFor("ensure storage refresh failed")).toBe(1)
    } finally {
      captured.restore()
    }
  })
})

describe("createSessionCache.put — snapshot ack probe failure", () => {
  test("a throwing releaseCompletion on the live→terminal intake logs and the terminal snapshot still lands", () => {
    const captured = captureConsoleError()
    try {
      const { cache, entries } = harness({
        fetch: () => Promise.resolve({}),
        refreshFromStorage: async () => false,
        releaseCompletion: () => { throw new Error("chrome release gone") },
      })
      // Preset a live entry so the next intake is the live→terminal transition the probe guards.
      cache.put("ses_ensure", liveSnapshot())
      expect(entries()["ses_ensure"]?.goal?.status).toBe("active")
      cache.put("ses_ensure", { ...liveSnapshot(), status: "achieved" } as GoalSnapshot)
      expect(captured.countFor("goal-loop: snapshot ack probe failed")).toBe(1)
      expect(captured.logged.some((args) => args[1] instanceof Error && (args[1] as Error).message === "chrome release gone")).toBe(true)
      // The probe is best-effort chrome: intake continues past it and applies the snapshot.
      expect(entries()["ses_ensure"]?.goal?.status).toBe("achieved")
    } finally {
      captured.restore()
    }
  })
})
