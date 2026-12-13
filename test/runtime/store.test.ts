import { describe, expect, test } from "bun:test"
import type { GoalRecord } from "../../src/core/foundation/types.ts"
import type { StoragePort } from "../../src/runtime/ports.ts"
import { advanceScanCursor, systemClock } from "../../src/runtime/ports.ts"
import { GoalStore, keyFor, sameDirectory } from "../../src/runtime/store.ts"

class MemoryStorage implements StoragePort {
  data = new Map<string, unknown>()
  get = async (key: string) => structuredClone(this.data.get(key))
  set = async (key: string, value: unknown) => void this.data.set(key, structuredClone(value))
  remove = async (key: string) => void this.data.delete(key)
  scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...this.data]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value: structuredClone(value) })),
  })
}

const record = (overrides: Partial<GoalRecord> = {}): GoalRecord => ({
  version: 1,
  id: "goal-1",
  sessionID: "ses_1",
  directory: "/work/project",
  condition: "tests pass",
  status: "active",
  setAt: 1_000,
  startedAt: 1_000,
  turns: 2,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [],
  ...overrides,
})

describe("sameDirectory", () => {
  test("treats trailing slashes and mixed separators as equal", () => {
    expect(sameDirectory("/work/project", "/work/project/")).toBe(true)
    expect(sameDirectory("/work/project", "/work//project")).toBe(true)
    expect(sameDirectory("C:\\work\\project", "C:/work/project")).toBe(true)
  })

  test("distinguishes different directories", () => {
    expect(sameDirectory("/work/a", "/work/b")).toBe(false)
  })

  test("the Windows branch compares case-insensitively (drive letter and path)", () => {
    expect(sameDirectory("C:\\Work\\Project\\", "c:/work/project", "win32")).toBe(true)
    expect(sameDirectory("C:\\work\\a", "C:\\work\\b", "win32")).toBe(false)
  })

  test("posix stays case-sensitive: two differently-cased paths are different directories", () => {
    expect(sameDirectory("/Work/Project", "/work/project", "linux")).toBe(false)
    expect(sameDirectory("/Work/Project", "/Work/Project/", "darwin")).toBe(true)
  })
})

/**
 * The production restore path (controller/records.ts): every live record from the store,
 * then the caller's own directory filter. The store exposes no directory-scoped read.
 */
const liveIn = async (store: GoalStore, directory: string): Promise<GoalRecord[]> =>
  (await store.loadLiveAll()).filter((entry) => sameDirectory(entry.directory, directory))

describe("GoalStore.loadLiveAll with the restore directory filter", () => {
  test("returns only live records owned by the directory", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    const live = record({ sessionID: "ses_a", status: "active" })
    const paused = record({ sessionID: "ses_b", status: "paused" })
    const achieved = record({ sessionID: "ses_c", status: "achieved" })
    const otherDirectory = record({ sessionID: "ses_d", status: "active", directory: "/elsewhere" })
    for (const entry of [live, paused, achieved, otherDirectory]) await store.save(entry)
    await store.flush()
    const found = await liveIn(store, "/work/project/")
    expect(found.map((entry) => entry.sessionID).sort()).toEqual(["ses_a", "ses_b"])
  })

  test("skips malformed records instead of failing the restore, but reports them once", async () => {
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    storage.data.set(keyFor("ses_broken"), { nope: true })
    storage.data.set(keyFor("ses_ok"), record({ sessionID: "ses_ok", status: "paused" }))
    const found = await liveIn(store, "/work/project")
    expect(found.map((entry) => entry.sessionID)).toEqual(["ses_ok"])
    expect(errors.map(String)).toEqual(["Error: goal record has invalid shape"])
  })

  test("returns nothing when no directory matches", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    await store.save(record())
    await store.flush()
    expect(await liveIn(store, "/nowhere")).toEqual([])
  })

  test("a failed scan reaches onError and rejects instead of resolving [] like a missing record", async () => {
    // A rejected scan is neither empty nor missing: folding it to [] (even traced) made a
    // transient host failure indistinguishable from "no live goals" during restore, so the
    // caller reads proved-empty. Unknown must reject; the onError trace still fires.
    const failure = new Error("storage unavailable")
    const storage = new MemoryStorage()
    storage.data.set(keyFor("ses_ok"), record({ sessionID: "ses_ok" }))
    storage.scan = async () => { throw failure }
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    await expect(store.loadLiveAll()).rejects.toThrow("storage unavailable")
    expect(errors).toEqual([failure])
  })

  test("a throwing onError hook cannot mask a failed scan", async () => {
    const storage = new MemoryStorage()
    storage.scan = async () => { throw new Error("storage unavailable") }
    const store = new GoalStore(storage, () => { throw new Error("hook broken") })
    await expect(store.loadLiveAll()).rejects.toThrow("storage unavailable")
  })

  test("a scan cursor that does not advance rejects as a torn scan instead of reading as complete, not an endless loop", async () => {
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    storage.scan = async () => ({ entries: [{ key: keyFor("ses_ok"), value: record({ sessionID: "ses_ok" }) }], next: "cursor" })
    await expect(store.loadLiveAll()).rejects.toThrow("scan cursor did not advance")
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain("scan cursor did not advance")
  })

  test("a scan cycling back to an earlier cursor rejects as a torn scan instead of paging forever", async () => {
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    let page = 0
    // The cycle is not adjacent: page-b points back to page-a, which only the seen-set catches.
    const cursors = ["page-a", "page-b", "page-a"]
    storage.scan = async () => ({ entries: [{ key: keyFor(`ses_${page}`), value: record({ sessionID: `ses_${page}` }) }], next: cursors[page++] })
    await expect(store.loadLiveAll()).rejects.toThrow("scan cursor did not advance")
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toContain('"page-a"')
  })

  test("a scan torn on a later page discards earlier pages instead of reading as complete", async () => {
    const failure = new Error("storage unavailable")
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    let call = 0
    storage.scan = async () => {
      call++
      if (call === 1) return { entries: [{ key: keyFor("ses_ok"), value: record({ sessionID: "ses_ok" }) }], next: "cursor" }
      throw failure
    }
    await expect(store.loadLiveAll()).rejects.toThrow("storage unavailable")
    expect(errors).toEqual([failure])
  })
})

describe("GoalStore.load", () => {
  test("returns the stored record, undefined for missing or malformed values", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    expect(await store.load("ses_none")).toBeUndefined()
    storage.data.set(keyFor("ses_broken"), { nope: true })
    expect(await store.load("ses_broken")).toBeUndefined()
    await store.save(record({ sessionID: "ses_ok", status: "paused" }))
    await store.flush()
    expect((await store.load("ses_ok"))?.sessionID).toBe("ses_ok")
  })

  test("an array carrying goal fields is still not a record", async () => {
    // foundation isRecord excludes arrays; the GoalRecord validator must inherit that, or a
    // JSON array with goal-shaped properties would be restored as if it were a goal.
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    storage.get = async () => Object.assign([], record({ sessionID: "ses_array" }))
    expect(await store.load("ses_array")).toBeUndefined()
    expect(errors.map(String)).toEqual(["Error: goal record has invalid shape"])
  })

  test("a failed read reaches onError and rejects instead of resolving undefined like a missing record", async () => {
    // A rejected storage get is neither missing nor malformed: folding it to undefined (even
    // traced) made a transient host failure indistinguishable from "no such goal" — peek then
    // answered proved-absent. Unknown must reject so gates can defer/retry; trace still fires.
    const failure = new Error("storage unavailable")
    const storage = new MemoryStorage()
    storage.get = async () => { throw failure }
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    await expect(store.load("ses_1")).rejects.toThrow("storage unavailable")
    expect(errors).toEqual([failure])
  })

  test("a throwing onError hook cannot mask a failed read", async () => {
    const storage = new MemoryStorage()
    storage.get = async () => { throw new Error("storage unavailable") }
    const store = new GoalStore(storage, () => { throw new Error("hook broken") })
    await expect(store.load("ses_1")).rejects.toThrow("storage unavailable")
  })

  test("missing values stay silent; a malformed value is reported once until a valid record clears it", async () => {
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    storage.data.set(keyFor("ses_broken"), { nope: true })
    expect(await store.load("ses_none")).toBeUndefined()
    expect(await store.load("ses_broken")).toBeUndefined()
    expect(await store.load("ses_broken")).toBeUndefined()
    expect(errors.map(String)).toEqual(["Error: goal record has invalid shape"])
    // The scan paths share the same dedupe: re-seeing the same corrupt record there stays silent.
    await store.loadLiveAll()
    await store.pruneAllDirectories(Date.now())
    expect(errors).toHaveLength(1)
    // A valid record clears the memory, so corrupting it again reports afresh.
    await store.save(record({ sessionID: "ses_broken" }))
    await store.flush()
    expect((await store.load("ses_broken"))?.sessionID).toBe("ses_broken")
    storage.data.set(keyFor("ses_broken"), { nope: true })
    expect(await store.load("ses_broken")).toBeUndefined()
    expect(errors.map(String)).toEqual(["Error: goal record has invalid shape", "Error: goal record has invalid shape"])
  })
})

describe("GoalStore probe mode (read-only)", () => {
  test("saves and removes are dropped; reads still work", async () => {
    const storage = new MemoryStorage()
    const live = new GoalStore(storage, () => {})
    await live.save(record({ sessionID: "ses_live", status: "active" }))
    await live.flush()
    expect(storage.data.has(keyFor("ses_live"))).toBe(true)

    const probe = new GoalStore(storage, () => { throw new Error("probe onError must not fire for dropped writes") }, { readOnly: true })
    // A probe save is a no-op: it reports success so callers behave, but nothing is written.
    expect(await probe.save(record({ sessionID: "ses_probe", status: "active" }))).toBe(true)
    expect(await probe.remove("ses_live")).toBe(true)
    expect(storage.data.has(keyFor("ses_probe"))).toBe(false)
    expect(storage.data.has(keyFor("ses_live"))).toBe(true)
    // Reads pass through untouched.
    expect((await probe.load("ses_live"))?.sessionID).toBe("ses_live")
    expect((await liveIn(probe, "/work/project")).map((entry) => entry.sessionID)).toEqual(["ses_live"])
  })
})

describe("GoalStore.loadLiveAll regression: under-validated records", () => {
  test("a live record missing `directory` is skipped, not fatal to the whole restore", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    const broken = record({ sessionID: "ses_no_dir" }) as unknown as Record<string, unknown>
    delete broken.directory
    storage.data.set(keyFor("ses_no_dir"), broken)
    storage.data.set(keyFor("ses_ok"), record({ sessionID: "ses_ok", status: "paused" }))
    const found = await liveIn(store, "/work/project")
    expect(found.map((entry) => entry.sessionID)).toEqual(["ses_ok"])
  })

  test("a live record with a non-string `directory` is skipped too", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    storage.data.set(keyFor("ses_dir_42"), { ...record({ sessionID: "ses_dir_42" }), directory: 42 })
    storage.data.set(keyFor("ses_ok"), record({ sessionID: "ses_ok", status: "paused" }))
    const found = await liveIn(store, "/work/project")
    expect(found.map((entry) => entry.sessionID)).toEqual(["ses_ok"])
  })

  test("records the wire guard would drop whole are malformed here too, except legacy missing history", async () => {
    // The store shares the wire core validator: an unknown status, a missing id, non-finite
    // counters/stamps, a malformed optional, or a malformed history entry must fold to absent
    // (reported once per session), not be restored and then dropped/invisible downstream.
    // A legacy record with no `history` at all still loads: adoption normalizes it to [].
    const storage = new MemoryStorage()
    const errors: unknown[] = []
    const store = new GoalStore(storage, (error) => errors.push(error))
    const noId = record({ sessionID: "ses_no_id" }) as unknown as Record<string, unknown>
    delete noId.id
    const noHistory = record({ sessionID: "ses_legacy" }) as unknown as Record<string, unknown>
    delete noHistory.history
    const corrupt: Record<string, unknown>[] = [
      { ...record({ sessionID: "ses_bad_status" }), status: "bogus" },
      noId,
      { ...record({ sessionID: "ses_nan_turns" }), turns: NaN },
      { ...record({ sessionID: "ses_inf_started" }), startedAt: Infinity },
      { ...record({ sessionID: "ses_nan_waiting" }), waitingSince: NaN },
      { ...record({ sessionID: "ses_bad_entry" }), history: [{ turn: 1, verdict: "done", reason: "r", at: 1 }] },
    ]
    for (const entry of corrupt) storage.data.set(keyFor(entry.sessionID as string), entry)
    storage.data.set(keyFor("ses_legacy"), noHistory)
    storage.data.set(keyFor("ses_ok"), record({ sessionID: "ses_ok", status: "paused" }))
    const found = await liveIn(store, "/work/project")
    expect(found.map((entry) => entry.sessionID).sort()).toEqual(["ses_legacy", "ses_ok"])
    expect(errors).toHaveLength(corrupt.length)
    expect(await store.load("ses_bad_status")).toBeUndefined()
    expect((await store.load("ses_legacy"))?.sessionID).toBe("ses_legacy")
  })
})

describe("GoalStore.pruneAllDirectories with confirmed learning outcomes", () => {
  test("deletes logged terminal records at any age/count, keeps live and unlogged ones", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    const loggedFresh = record({ sessionID: "ses_logged", id: "goal_logged", status: "achieved", startedAt: 100_000, endedAt: 100_000 })
    const loggedAged = record({ sessionID: "ses_aged", id: "goal_aged", status: "failed", startedAt: 1, endedAt: 1 })
    const unloggedFresh = record({ sessionID: "ses_unlogged", id: "goal_unlogged", status: "cleared", startedAt: 100_000, endedAt: 100_000 })
    const live = record({ sessionID: "ses_live", id: "goal_live", status: "active" })
    for (const r of [loggedFresh, loggedAged, unloggedFresh, live]) await store.save(r)
    await store.flush()
    const report = await store.pruneAllDirectories(100_000, (dir) =>
      dir === "/work/project" ? new Set(["goal_logged", "goal_aged", "goal_live"]) : undefined,
    )
    expect(report.droppedLogged).toBe(2)
    expect(storage.data.has(keyFor(loggedFresh.sessionID))).toBe(false)
    expect(storage.data.has(keyFor(loggedAged.sessionID))).toBe(false)
    expect(storage.data.has(keyFor(unloggedFresh.sessionID))).toBe(true)
    expect(storage.data.has(keyFor(live.sessionID))).toBe(true) // a live record is never deleted, even if its ID is logged
    expect(report.scanned).toBe(3) // all terminal records are counted, logged or not (the live one is not a candidate)
  })

  test("without a journal resolver nothing is dropped by the logged rule", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    await store.save(record({ sessionID: "ses_fresh", status: "achieved", startedAt: 100_000, endedAt: 100_000 }))
    await store.flush()
    const report = await store.pruneAllDirectories(100_000)
    expect(report.droppedLogged).toBe(0)
    expect(report.pruned).toBe(0)
    expect(storage.data.has(keyFor("ses_fresh"))).toBe(true)
  })
})

describe("GoalStore.pruneAllDirectories with a non-advancing scan cursor", () => {
  test("throws instead of looping forever; callers catch and warn (pruning on a torn scan reads as complete)", async () => {
    const storage = new MemoryStorage()
    const store = new GoalStore(storage, () => {})
    storage.scan = async () => ({ entries: [], next: "cursor" })
    await expect(store.pruneAllDirectories(100_000)).rejects.toThrow(/scan cursor did not advance/)
  })
})

describe("GoalStore.flush", () => {
  test("flush drains writes enqueued while it is awaiting", async () => {
    const storage = new MemoryStorage()
    const written: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((r) => (releaseFirst = r))
    let releaseSecond!: () => void
    const secondGate = new Promise<void>((r) => (releaseSecond = r))
    storage.set = async (key: string, value: unknown) => {
      written.push(key)
      if (key === keyFor("ses_first")) await firstGate
      if (key === keyFor("ses_second")) await secondGate
      storage.data.set(key, structuredClone(value))
    }
    const store = new GoalStore(storage, () => {})
    void store.save(record({ sessionID: "ses_first" }))
    let flushDone = false
    const flushing = store.flush().then(() => {
      flushDone = true
    })
    void store.save(record({ sessionID: "ses_second" })) // enqueued during flush await
    releaseFirst() // first write completes; second body starts and blocks on secondGate
    await new Promise((resolve) => setTimeout(resolve, 0)) // let microtasks settle
    // With the bug, flush resolved while the second write is still in flight.
    expect(flushDone).toBe(false)
    expect(written).toContain(keyFor("ses_second"))
    releaseSecond()
    await flushing
    expect(flushDone).toBe(true)
    expect(written).toEqual([keyFor("ses_first"), keyFor("ses_second")])
  })
})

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
