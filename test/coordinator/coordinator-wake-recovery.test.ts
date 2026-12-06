import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  mergeObligationKey,
  MERGE_OBLIGATION_PREFIX,
  standbyKey,
  STANDBY_PREFIX,
} from "../../src/core/coordinator/coordinator-wait.ts"
import { startStandbyWatcher } from "../../src/plugin/hooks/index.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")
const MERGE_NEXT = "merge-next --wait --target"

let dir: string

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A minimal coordinator repo with a state file and no git history to maintain. */
const setup = (leases: Record<string, unknown>, mergeLock: unknown = null) => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-recover-"))
  mkdirSync(join(dir, ".term", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".term/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  const path = join(dir, ".term/coordinator/state.json")
  const state = { version: 1, leases, mergeLock }
  writeFileSync(path, JSON.stringify(state))
  return path
}

const run = (args: string[]) => spawnSync(SCRIPT, args, { cwd: dir, encoding: "utf8" })

describe("coordinator recover sweep (CLI)", () => {
  test("reports the submitted FIFO head with the exact merge command", () => {
    const path = setup({
      older: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner", branch: "wt/older" },
      later: { status: "submitted", submittedAt: "2026-11-29T11:00:00Z", agent: "ses_later" },
      landed: { status: "done", submittedAt: "2026-11-29T09:00:00Z" },
    })
    const before = readFileSync(path, "utf8")
    const result = run(["recover", "--json"])
    expect(result.status).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.due).toHaveLength(1)
    expect(parsed.due[0]).toMatchObject({
      slug: "older",
      branch: "wt/older",
      agent: "ses_owner",
      submittedAt: "2026-11-29T10:00:00Z",
    })
    expect(parsed.due[0].command).toBe(`coordinator ${MERGE_NEXT} older`)
    expect(readFileSync(path, "utf8")).toBe(before)
  })

  test("a live merge lock defers the sweep, and an empty queue reports none", () => {
    setup({ head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    const lockDir = join(dir, ".term/coordinator/.merge-lock")
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(join(lockDir, "holder"), `slug=other-merge pid=${process.pid} started=${new Date().toISOString()}\n`)
    expect(JSON.parse(run(["recover", "--json"]).stdout).due).toEqual([])
    expect(run(["recover"]).stdout).toContain("(none)")
    rmSync(lockDir, { recursive: true, force: true })
    expect(JSON.parse(run(["recover", "--json"]).stdout).due).toHaveLength(1)
    writeFileSync(join(dir, ".term/coordinator/state.json"), JSON.stringify({ version: 1, leases: {}, mergeLock: null }))
    expect(JSON.parse(run(["recover", "--json"]).stdout).due).toEqual([])
  })

  test("human output names the lease and the landing command", () => {
    setup({ stalled: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    const out = run(["recover"]).stdout
    expect(out).toContain("stalled")
    expect(out).toContain("ses_owner")
    expect(out).toContain(`coordinator ${MERGE_NEXT} stalled`)
  })
})

interface Waker {
  tick: () => void
  storage: Map<string, unknown>
  prompts: Array<{ sessionID: string; text: string; delivery: string }>
  sends: Array<{ to: string; text: string }>
  counts: Map<string, number>
  failing: boolean
  executing: boolean
  /** Live background work (a shell or subagent) for the target session. */
  busy: boolean
  /** When true the idle probe rejects, as a hung or broken host read would. */
  probeFailing: boolean
  warnings: Array<{ message: string; fields?: Record<string, unknown> }>
}

/** Drive the 2s standby tick deterministically with in-memory storage and message/session ports. */
const waker = (statePath: string): Waker => {
  const storage = new Map<string, unknown>()
  const prompts: Waker["prompts"] = []
  const sends: Waker["sends"] = []
  const counts = new Map<string, number>()
  const counted = new Set<string>()
  const w: Waker = { tick: () => {}, storage, prompts, sends, counts, failing: false, executing: false, busy: false, probeFailing: false, warnings: [] }
  const add = (key: string, id: string) => {
    if (counted.has(key)) return
    counted.add(key)
    counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  const release = (key: string, id: string) => {
    if (!counted.delete(key)) return
    const n = counts.get(id) ?? 0
    if (n <= 1) counts.delete(id)
    else counts.set(id, n - 1)
  }
  const ctx = {
    storage: {
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      }),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
    },
    session: {
      prompt: async (input: { sessionID: string; text: string; delivery: string }) => void prompts.push(input),
    },
  }
  const real = globalThis.setInterval
  ;(globalThis as any).setInterval = (fn: () => void) => {
    w.tick = fn
    return { unref() {} }
  }
  startStandbyWatcher({
    ctx,
    log: { warn: (message: string, fields?: Record<string, unknown>) => void w.warnings.push({ message, fields }) },
    probe: false,
    coordinatorStatePath: statePath,
    coordinatorBin: "coordinator",
    controller: { isExecuting: () => w.executing },
    isBusy: async () => {
      if (w.probeFailing) throw new Error("activity probe down")
      return w.busy
    },
    messaging: { send: async (_from: string, to: string, text: string) => {
      if (w.failing) throw new Error("mailbox down")
      sends.push({ to, text })
    } },
    addStandby: add,
    releaseStandby: release,
  } as any)
  globalThis.setInterval = real
  return w
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

const writeState = (path: string, leases: Record<string, unknown>, mergeLock: unknown = null) =>
  writeFileSync(path, JSON.stringify({ version: 1, leases, mergeLock }))

describe("standby watcher recovery (plugin)", () => {
  test("a delivered wake becomes a durable obligation that re-wakes until the lease lands", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    w.storage.set(standbyKey("ses_owner", "lease"), { slug: "lease", address: "ses_owner", at: 1 })

    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.prompts).toHaveLength(1)
    expect(w.prompts[0]).toMatchObject({ sessionID: "ses_owner", delivery: "steer" })
    expect(w.prompts[0]!.text).toContain(`${MERGE_NEXT} lease`)
    expect(w.storage.has(standbyKey("ses_owner", "lease"))).toBe(false)
    const key = mergeObligationKey("ses_owner", "lease")
    expect(w.storage.has(key)).toBe(true)
    expect(w.counts.get("ses_owner")).toBe(1)

    // Even after delivery, an unmerged head stays parked and is woken again when the quiet period elapses.
    w.storage.set(key, { slug: "lease", address: "ses_owner", at: 1, notifiedAt: 0 })
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(2)
    expect(w.prompts).toHaveLength(2)

    // Only landing retires the obligation.
    writeState(path, { lease: { status: "done" } })
    w.tick()
    await settle()
    expect(w.storage.has(key)).toBe(false)
    expect(w.counts.get("ses_owner")).toBeUndefined()
  })

  test("a standby and an obligation for the same session and lease produce one wake", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    w.storage.set(standbyKey("ses_owner", "lease"), { slug: "lease", address: "ses_owner", at: 1 })
    w.storage.set(mergeObligationKey("ses_owner", "lease"), { slug: "lease", address: "ses_owner", at: 1, notifiedAt: 0 })

    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.prompts).toHaveLength(1)
    expect(w.sends[0]!.to).toBe("ses_owner")
    expect(w.prompts[0]!.sessionID).toBe("ses_owner")
  })

  test("a lost wake re-queues the submitted head from its registered session", async () => {
    const path = setup({ stalled: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    const w = waker(path)
    expect(w.storage.size).toBe(0)

    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.sends[0]!.to).toBe("ses_owner")
    expect(w.sends[0]!.text).toContain(`${MERGE_NEXT} stalled`)
    expect(w.prompts).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "stalled"))).toBe(true)

    // The sweep is idempotent: a second tick with a recent delivery does not wake again.
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
  })

  test("no wake is scheduled while a merge lock is held or the owner is executing", async () => {
    const path = setup({ head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } }, { holder: "other" })
    const w = waker(path)
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(0)
    expect(w.storage.size).toBe(0)

    writeState(path, { head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    w.executing = true
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(0)
    expect(w.storage.size).toBe(0)
    // Once the owner is idle, the next tick re-queues the still-unmerged head.
    w.executing = false
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "head"))).toBe(true)
  })

  test("a session still blocked in its merge shell is not woken again", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    const standby = standbyKey("ses_owner", "lease")
    w.storage.set(standby, { slug: "lease", address: "ses_owner", at: 1 })
    // The controller calls a blocked shell idle after 400ms of stream silence; only live background work
    // tells the watcher the session is still actively merging.
    w.busy = true

    w.tick()
    await settle()
    expect(w.sends).toHaveLength(0)
    expect(w.prompts).toHaveLength(0)
    expect(w.storage.has(standby)).toBe(true)

    // Blocked again with a durable obligation already delivered: still no re-wake.
    const obligation = mergeObligationKey("ses_owner", "lease")
    w.storage.set(obligation, { slug: "lease", address: "ses_owner", at: 1, notifiedAt: 0 })
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(0)
    expect(w.prompts).toHaveLength(0)

    // The merge shell returned and the session is idle again: one wake lands.
    w.busy = false
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.prompts).toHaveLength(1)
  })

  test("a failed delivery leaves the wait record so a later tick retries", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    const key = standbyKey("ses_owner", "lease")
    w.storage.set(key, { slug: "lease", address: "ses_owner", at: 1 })
    w.failing = true
    w.tick()
    await settle()
    expect(w.storage.has(key)).toBe(true)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(false)
    w.failing = false
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(true)
  })

  test("a stale or malformed record is ignored instead of waking the wrong lease", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    w.storage.set(`${MERGE_OBLIGATION_PREFIX}ses_owner/lease`, { slug: "other", address: "ses_owner", at: 1 })
    w.storage.set(`${STANDBY_PREFIX}broken`, { nonsense: true })
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.sends[0]!.text).toContain(`${MERGE_NEXT} lease`)
  })

  test("a failing idle probe never wakes, is reported once per failure run, and recovery re-arms the report", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    const key = standbyKey("ses_owner", "lease")
    w.storage.set(key, { slug: "lease", address: "ses_owner", at: 1 })
    w.probeFailing = true

    w.tick()
    await settle()
    w.tick()
    await settle()
    // No wake while the probe fails, and the wait record survives for the next tick.
    expect(w.sends).toHaveLength(0)
    expect(w.prompts).toHaveLength(0)
    expect(w.storage.has(key)).toBe(true)
    // The stall leaves a trace, but an unchanged repeat failure does not spam one line per tick.
    expect(w.warnings).toHaveLength(1)
    expect(w.warnings[0]!.message).toContain("idle probe failed")
    expect(w.warnings[0]!.fields).toMatchObject({ sessionID: "ses_owner" })
    expect(String(w.warnings[0]!.fields?.error)).toContain("activity probe down")

    // Recovery: the queued wake lands and no new warning fires.
    w.probeFailing = false
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.warnings).toHaveLength(1)

    // A later failure is a new run and reports again.
    w.storage.set(mergeObligationKey("ses_owner", "lease"), { slug: "lease", address: "ses_owner", at: 1, notifiedAt: 0 })
    w.probeFailing = true
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.warnings).toHaveLength(2)
  })
})
