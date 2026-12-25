import { afterEach, describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  mergeObligationKey,
  MERGE_OBLIGATION_PREFIX,
  standbyKey,
  STANDBY_PREFIX,
} from "../../src/core/coordinator/coordinator-wait.ts"
import { startStandbyWatcher } from "../../src/plugin/hooks/index.ts"
import { AgentMessaging } from "../../src/runtime/messaging.ts"
import { systemClock } from "../../src/runtime/ports.ts"

const SCRIPT = join(import.meta.dir, "..", "..", "packages", "coordinator", "bin", "coordinator")
const MERGE_NEXT = "merge-next --wait --target"

let dir: string

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A minimal coordinator repo with a state file and no git history to maintain. */
const setup = (leases: Record<string, unknown>, mergeLock: unknown = null) => {
  dir = mkdtempSync(join(tmpdir(), "coordinator-recover-"))
  mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
  writeFileSync(join(dir, ".goal-loop/coordinator/config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
  const path = join(dir, ".goal-loop/coordinator/state.json")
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

  test("recover on a fresh repo (no state file yet) writes no state and takes no lock", () => {
    const path = setup({})
    // setup() pre-creates state.json; a fresh repo has none — that first-init
    // path is where ensure_state used to create state.json + .state.lock,
    // contradicting the read-only promise in the help text.
    rmSync(path)
    const lockPath = join(dir, ".goal-loop/coordinator/.state.lock")

    const fresh = run(["recover", "--json"])
    expect(fresh.status).toBe(0)
    expect(JSON.parse(fresh.stdout).due).toEqual([])
    expect(existsSync(path)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    const plain = run(["recover"])
    expect(plain.status).toBe(0)
    expect(plain.stdout).toContain("(none)")
    expect(existsSync(path)).toBe(false)
    expect(existsSync(lockPath)).toBe(false)

    // A present-but-malformed state file still fails closed and is left untouched.
    writeFileSync(path, "not json\n")
    const corrupt = run(["recover", "--json"])
    expect(corrupt.status).not.toBe(0)
    expect(corrupt.stderr).toContain("malformed")
    expect(readFileSync(path, "utf8")).toBe("not json\n")
  })

  test("a live merge lock defers the sweep, and an empty queue reports none", () => {
    setup({ head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    const lockDir = join(dir, ".goal-loop/coordinator/.merge-lock")
    mkdirSync(lockDir, { recursive: true })
    writeFileSync(join(lockDir, "holder"), `slug=other-merge pid=${process.pid} started=${new Date().toISOString()}\n`)
    expect(JSON.parse(run(["recover", "--json"]).stdout).due).toEqual([])
    expect(run(["recover"]).stdout).toContain("(none)")
    rmSync(lockDir, { recursive: true, force: true })
    expect(JSON.parse(run(["recover", "--json"]).stdout).due).toHaveLength(1)
    writeFileSync(join(dir, ".goal-loop/coordinator/state.json"), JSON.stringify({ version: 1, leases: {}, mergeLock: null }))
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
  /** The real mailbox behind the watcher stub, so tests can assert what a delivered wake leaves behind. */
  mailbox: AgentMessaging
  prompts: Array<{ sessionID: string; text: string; delivery: string }>
  sends: Array<{ to: string; text: string }>
  counts: Map<string, number>
  provedScans: string[]
  failing: boolean
  /** When true the host prompt rejects, as a refused steer would. */
  promptFailing: boolean
  /** When true draining a delivered wake rejects. */
  drainFailing: boolean
  /** Change coordinator state after wake collection but before delivery. */
  beforeDelivery?: () => void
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
  const w: Waker = { tick: () => {}, storage, mailbox: undefined as unknown as AgentMessaging, prompts, sends, counts, provedScans: [], failing: false, promptFailing: false, drainFailing: false, busy: false, probeFailing: false, warnings: [] }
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
      get: async (key: string) => storage.get(key),
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      }),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
    },
    session: {
      prompt: async (input: { sessionID: string; text: string; delivery: string }) => {
        if (w.promptFailing) throw new Error("steer refused")
        prompts.push(input)
      },
    },
  }
  const mailbox = new AgentMessaging(ctx.storage as any, systemClock)
  w.mailbox = mailbox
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
    isBusy: async () => {
      if (w.probeFailing) throw new Error("activity probe down")
      return w.busy
    },
    messaging: {
      send: async (from: string, to: string, text: string) => {
        if (w.failing) throw new Error("mailbox down")
        const sent = await mailbox.send(from, to, text)
        sends.push({ to, text })
        return sent
      },
      peek: async (to: string) => mailbox.peek(to),
      drainDelivered: async (to: string, ids: readonly string[]) => {
        if (w.drainFailing) throw new Error("drain down")
        return mailbox.drainDelivered(to, ids)
      },
    },
    addStandby: add,
    releaseStandby: release,
    proveStandbyScan: (prefix: string) => {
      w.provedScans.push(prefix)
      if (prefix === STANDBY_PREFIX) w.beforeDelivery?.()
    },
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

  test("a tick counts a continuing standby record and proves both scans", async () => {
    const path = setup({ mine: { status: "claimed" } })
    const watcher = waker(path)
    const key = standbyKey("ses_owner", "mine")
    watcher.storage.set(key, { slug: "mine", address: "ses_owner", at: 1 })

    watcher.tick()
    await settle()
    expect(watcher.counts.get("ses_owner")).toBe(1)
    expect(watcher.provedScans).toEqual(expect.arrayContaining([STANDBY_PREFIX, MERGE_OBLIGATION_PREFIX]))
    expect(watcher.prompts).toHaveLength(0)
    expect(watcher.storage.has(key)).toBe(true)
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

  test("no wake is scheduled while a merge lock is held or the owner is busy", async () => {
    const path = setup({ head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } }, { holder: "other" })
    const w = waker(path)
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(0)
    expect(w.storage.size).toBe(0)

    writeState(path, { head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    w.busy = true
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(0)
    expect(w.storage.size).toBe(0)
    // Once the owner is idle, the next tick re-queues the still-unmerged head.
    w.busy = false
    w.tick()
    await settle()
    expect(w.sends).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "head"))).toBe(true)
  })

  test("a merge started after wake collection suppresses delivery", async () => {
    const leases = {
      head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" },
      other: { status: "submitted", submittedAt: "2026-11-29T11:00:00Z", agent: "ses_other" },
    }
    const path = setup(leases)
    const w = waker(path)
    const key = standbyKey("ses_owner", "head")
    w.storage.set(key, { slug: "head", address: "ses_owner", at: 1 })
    w.beforeDelivery = () => writeState(path, leases, { slug: "other", pid: 123 })

    w.tick()
    await settle()

    expect(w.sends).toHaveLength(0)
    expect(w.prompts).toHaveLength(0)
    expect(w.storage.has(key)).toBe(true)
  })

  test("a session that becomes busy after wake collection is not woken", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    const key = standbyKey("ses_owner", "lease")
    w.storage.set(key, { slug: "lease", address: "ses_owner", at: 1 })
    w.beforeDelivery = () => { w.busy = true }

    w.tick()
    await settle()

    expect(w.sends).toHaveLength(0)
    expect(w.prompts).toHaveLength(0)
    expect(w.storage.has(key)).toBe(true)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(false)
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

  test("a delivered wake drains its mailbox copy, so no stale merge directive resurfaces for peer mail", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    const key = standbyKey("ses_owner", "lease")
    w.storage.set(key, { slug: "lease", address: "ses_owner", at: 1 })
    // Genuine peer mail already waiting in the same inbox must survive the wake's drain.
    await w.mailbox.send("ses_peer", "ses_owner", "peer hello")

    w.tick()
    await settle()
    expect(w.prompts).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(true)
    const inbox = await w.mailbox.peek("ses_owner")
    expect(inbox.map((message) => message.text)).toEqual(["peer hello"])

    // An obligation re-wake sends a fresh copy and drains that one too — copies never accumulate.
    w.storage.set(mergeObligationKey("ses_owner", "lease"), { slug: "lease", address: "ses_owner", at: 1, notifiedAt: 0 })
    w.tick()
    await settle()
    expect(w.prompts).toHaveLength(2)
    expect((await w.mailbox.peek("ses_owner")).map((message) => message.text)).toEqual(["peer hello"])
  })

  test("a refused prompt keeps the mailbox copy and the wait record for the retry", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    const key = standbyKey("ses_owner", "lease")
    w.storage.set(key, { slug: "lease", address: "ses_owner", at: 1 })
    w.promptFailing = true

    w.tick()
    await settle()
    expect(w.prompts).toHaveLength(0)
    expect(w.storage.has(key)).toBe(true)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(false)
    // The durable copy is the manual-read fallback while the steer is refused.
    expect(await w.mailbox.count("ses_owner")).toBe(1)

    w.promptFailing = false
    w.tick()
    await settle()
    expect(w.prompts).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(true)
    expect(await w.mailbox.count("ses_owner")).toBe(0)
  })

  test("a failed mailbox drain after delivery still lands the wake and leaves a trace", async () => {
    const path = setup({ lease: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z" } })
    const w = waker(path)
    w.storage.set(standbyKey("ses_owner", "lease"), { slug: "lease", address: "ses_owner", at: 1 })
    w.drainFailing = true

    w.tick()
    await settle()
    // The prompt already delivered: gating the obligation on the drain would duplicate the wake.
    expect(w.prompts).toHaveLength(1)
    expect(w.storage.has(mergeObligationKey("ses_owner", "lease"))).toBe(true)
    expect(await w.mailbox.count("ses_owner")).toBe(1)
    expect(w.warnings.map((warning) => warning.message)).toContain("goal standby wake mailbox drain failed")
  })
})

describe("recover on unreadable state (coordinator-state-read-unknowns)", () => {
  test("reports an error instead of no due lease when submitted leases cannot be read", () => {
    setup({
      head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" },
      poison: "junk",
    })
    const poisonedRecover = run(["recover", "--json"])
    expect(poisonedRecover.status).toBe(1)
    expect(poisonedRecover.stderr).toContain("could not read submitted leases")
    expect(poisonedRecover.stdout).not.toContain("due")
  })

  test("an unreadable merge-lock probe refuses instead of reporting the head due", () => {
    setup({ head: { status: "submitted", submittedAt: "2026-11-29T10:00:00Z", agent: "ses_owner" } })
    const shimDir = join(dir, "jq-shim")
    mkdirSync(shimDir, { recursive: true })
    const realJq = spawnSync("sh", ["-c", "command -v jq"], { encoding: "utf8" }).stdout.trim()
    writeFileSync(
      join(shimDir, "jq"),
      `#!/bin/sh\ncase "$*" in *"mergeInProgress // false"*) exit 5;; esac\nexec "${realJq}" "$@"\n`,
    )
    chmodSync(join(shimDir, "jq"), 0o755)
    const lockedRecover = spawnSync(SCRIPT, ["recover"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, PATH: `${shimDir}:${process.env.PATH ?? ""}` },
    })
    expect(lockedRecover.status).toBe(1)
    expect(lockedRecover.stderr).toContain("could not read the merge lock status")
    expect(lockedRecover.stdout).not.toContain("merge-next --wait --target head")
  })
})
