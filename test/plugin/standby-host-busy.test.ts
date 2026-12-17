/**
 * The merge-turn wake must never land in a session that is still executing — in particular a session
 * blocked in its own long `merge-next --wait` shell. The in-memory controller + background tracker are
 * per plugin instance and go blank on every host plugin reload; the host's `Session.Info.time` stamps
 * (`busy` = start of the most recent execution, `idle` = end of the last completed one) survive.
 */
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { hostSessionBusy, startStandbyWatcher } from "../../src/plugin/hooks/standby.ts"
import {
  MERGE_OBLIGATION_PREFIX,
  STANDBY_PREFIX,
  mergeObligationKey,
  mergeTurnWakeText,
  standbyKey,
} from "../../src/core/coordinator/coordinator-wait.ts"

const BIN = "coordinator"

function harness(
  sessionInfo: unknown,
  opts: {
    isBusy?: boolean
    isExecuting?: boolean
    lifetime?: AbortSignal
    abortOnScan?: AbortController
    /** First `session.get` never resolves (a hung host read). */
    hangFirstGet?: boolean
    /** First `storage.scan` never resolves (a hung host read). */
    hangFirstScan?: boolean
    /** `session.get` rejects, as a broken host read would. */
    getFailing?: boolean
    /** First `session.get` waits this long (real time) before returning `sessionInfo`. */
    delayFirstGetMs?: number
    probeTimeoutMs?: number
    /** Skip writing the coordinator state file, so the tick's state read proves absent. */
    writeState?: boolean
    /** Raw state-file content, for an unreadable/corrupt file (defaults to the valid state above). */
    stateJson?: string
    /** Place the state file at `<dir>/.goal-loop/coordinator/state.json` inside a fake repo, so the main repo resolves. */
    stateInRepo?: boolean
    /** Entries the standby-prefix scan returns. */
    standbyEntries?: Array<{ key: string; value: unknown }>
    /** Entries the merge-obligation-prefix scan returns. */
    obligationEntries?: Array<{ key: string; value: unknown }>
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "standby-host-busy-"))
  const stateDir = opts.stateInRepo ? join(dir, ".goal-loop", "coordinator") : dir
  if (opts.stateInRepo) {
    mkdirSync(stateDir, { recursive: true })
    mkdirSync(join(dir, ".git"), { recursive: true })
  }
  const statePath = join(stateDir, "state.json")
  const state = {
    leases: { mine: { status: "submitted", submittedAt: "2026-12-02T00:00:00Z", session: "ses_1" } },
    mergeLock: null,
  }
  if (opts.writeState !== false) writeFileSync(statePath, opts.stateJson ?? JSON.stringify(state))
  const prompts: Array<{ sessionID: string; text: string }> = []
  const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
  const stores = new Map<string, unknown>()
  let getCalls = 0
  let scanCalls = 0
  let getFailing = opts.getFailing ?? false
  let currentSessionInfo: unknown = sessionInfo
  const ctx = {
    storage: {
      scan: async ({ prefix }: { prefix: string }) => {
        scanCalls += 1
        if (opts.hangFirstScan && scanCalls === 1) return await new Promise<never>(() => {})
        opts.abortOnScan?.abort()
        const entries =
          prefix === STANDBY_PREFIX ? (opts.standbyEntries ?? []) : prefix === MERGE_OBLIGATION_PREFIX ? (opts.obligationEntries ?? []) : []
        return { entries }
      },
      set: async (key: string, value: unknown) => { stores.set(key, value) },
      remove: async (key: string) => { stores.delete(key) },
    },
    session: {
      get: async () => {
        getCalls += 1
        if (getFailing) throw new Error("host session read down")
        if (opts.hangFirstGet && getCalls === 1) return await new Promise<never>(() => {})
        if (opts.delayFirstGetMs !== undefined && getCalls === 1) await new Promise<void>((resolve) => setTimeout(resolve, opts.delayFirstGetMs))
        return currentSessionInfo
      },
      prompt: async (input: { sessionID: string; text: string }) => { prompts.push({ sessionID: input.sessionID, text: input.text }) },
    },
  }
  const realSetInterval = globalThis.setInterval
  let tick: (() => void) | undefined
  ;(globalThis as any).setInterval = (fn: () => void) => { tick = fn; return { unref() {} } }
  const watcher = startStandbyWatcher({
    ctx: ctx as any,
    log: { warn: (message: string, fields?: Record<string, unknown>) => void warnings.push({ message, fields }), info() {}, debug() {}, error() {} } as any,
    probe: false,
    lifetime: opts.lifetime,
    coordinatorStatePath: statePath,
    coordinatorBin: BIN,
    messaging: { send: async () => {} } as any,
    isBusy: async () => opts.isBusy ?? false,
    probeTimeoutMs: opts.probeTimeoutMs,
    addStandby: () => {},
    releaseStandby: () => {},
  })
  globalThis.setInterval = realSetInterval
  const run = async () => {
    const before = prompts.length
    tick!()
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    return prompts.slice(before)
  }
  const cleanup = () => { clearInterval(watcher); rmSync(dir, { recursive: true, force: true }) }
  const setGetFailing = (failing: boolean) => { getFailing = failing }
  const setSessionInfo = (info: unknown) => { currentSessionInfo = info }
  const promptsSoFar = (): number => prompts.length
  return { run, cleanup, stores, warnings, setGetFailing, setSessionInfo, promptsSoFar }
}

describe("merge-turn wake honors host-authoritative execution state", () => {
  test("control: an idle session with a clear tracker is woken for its merge turn", async () => {
    const suite = harness({ time: { created: 1 } }) // never executed → no busy stamp
    try {
      const wakes = await suite.run()
      expect(wakes).toHaveLength(1)
      expect(wakes[0]?.sessionID).toBe("ses_1")
      expect(wakes[0]?.text).toBe(mergeTurnWakeText("mine", BIN))
    } finally { suite.cleanup() }
  })

  test("a session whose execution is still in flight is NOT woken (busy > idle)", async () => {
    // started after the previous run ended → in flight. This is the merge-next --wait screenshot case.
    const suite = harness({ time: { busy: 1000, idle: 500 } })
    try {
      expect(await suite.run()).toHaveLength(0)
    } finally { suite.cleanup() }
  })

  test("a session whose first execution is still in flight is NOT woken (no idle yet)", async () => {
    const suite = harness({ time: { busy: 1000 } })
    try {
      expect(await suite.run()).toHaveLength(0)
    } finally { suite.cleanup() }
  })

  test("host busy wins even when the in-memory tracker is blank (post-reload)", async () => {
    // fresh plugin instance: isBusy=false, isExecuting=false, but host says busy.
    const suite = harness({ time: { busy: 2000, idle: 1000 } }, { isBusy: false, isExecuting: false })
    try {
      expect(await suite.run()).toHaveLength(0)
    } finally { suite.cleanup() }
  })

  test("a tick already torn down before it runs does not wake", async () => {
    const teardown = new AbortController()
    teardown.abort()
    const suite = harness({ time: { created: 1 } }, { lifetime: teardown.signal })
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.stores.size).toBe(0)
    } finally { suite.cleanup() }
  })

  test("teardown landing while a tick scans suppresses its wake and leaves the record untouched", async () => {
    // Dispose clears the interval but cannot cancel the async tick already in flight; the dying
    // instance must not steer the session (the fresh instance re-delivers from the untouched record).
    const teardown = new AbortController()
    const suite = harness({ time: { created: 1 } }, { lifetime: teardown.signal, abortOnScan: teardown })
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.stores.size).toBe(0)
    } finally { suite.cleanup() }
  })

  test("a hung host busy read times out instead of wedging the tick guard forever", async () => {
    // The tick holds standbyTickRunning across the probe; without the bound the first hung get
    // would make every later tick return at the guard and the lease would never wake.
    const suite = harness({ time: { created: 1 } }, { hangFirstGet: true, probeTimeoutMs: 20 })
    try {
      expect(await suite.run()).toHaveLength(0) // first probe hangs; the timeout settles the tick
      await suite.run() // the timeout may land during this flush; the guard must be clear by the next tick
      const wakes = await suite.run()
      expect(wakes).toHaveLength(1)
      expect(wakes[0]?.sessionID).toBe("ses_1")
    } finally { suite.cleanup() }
  })

  test("a beyond-timer-range probe bound clamps instead of timing out a slow host read in ~1ms", async () => {
    // Above 2^31-1 the bound's timer overflows (Bun fires it in ~1ms), so a 150ms host read must still settle this tick and wake.
    const suite = harness({ time: { created: 1 } }, { delayFirstGetMs: 150, probeTimeoutMs: Number.MAX_SAFE_INTEGER })
    try {
      await suite.run() // one tick only; its first host read takes ~150ms real time
      await new Promise<void>((resolve) => setTimeout(resolve, 300))
      expect(suite.promptsSoFar()).toBe(1)
    } finally { suite.cleanup() }
  })

  test("a hung storage scan times out instead of wedging the tick guard forever", async () => {
    const suite = harness({ time: { created: 1 } }, { hangFirstScan: true, probeTimeoutMs: 20 })
    try {
      expect(await suite.run()).toHaveLength(0)
      await suite.run()
      const wakes = await suite.run()
      expect(wakes).toHaveLength(1)
      expect(wakes[0]?.sessionID).toBe("ses_1")
    } finally { suite.cleanup() }
  })

  test("a completed execution (idle >= busy) does not block the wake", async () => {
    const suite = harness({ time: { busy: 1000, idle: 2000 } })
    try {
      expect(await suite.run()).toHaveLength(1)
    } finally { suite.cleanup() }
  })

  test("a rejecting host busy read never wakes, is reported once per failure run, and recovery re-arms the report", async () => {
    const suite = harness({ time: { created: 1 } }, { getFailing: true })
    try {
      // Folding the rejection to "not busy" would wake on the first tick; fail-closed must not.
      expect(await suite.run()).toHaveLength(0)
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings).toHaveLength(1)
      expect(suite.warnings[0]!.message).toContain("idle probe failed")
      expect(suite.warnings[0]!.fields).toMatchObject({ sessionID: "ses_1" })
      expect(String(suite.warnings[0]!.fields?.error)).toContain("host session read down")

      suite.setGetFailing(false)
      expect(await suite.run()).toHaveLength(1)
      expect(suite.warnings).toHaveLength(1)

      // A later failure is a new run and reports again (and still does not wake).
      suite.setGetFailing(true)
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings).toHaveLength(2)
    } finally { suite.cleanup() }
  })

  test("a host-busy block is reported once per block run and recovery re-arms the report", async () => {
    const suite = harness({ time: { busy: 2000, idle: 1000 } })
    try {
      const blocked = () => suite.warnings.filter((warning) => warning.message.includes("idle blocked"))
      expect(await suite.run()).toHaveLength(0)
      expect(await suite.run()).toHaveLength(0)
      // A permanently stale busy stamp suppresses every wake; the stall must leave exactly one trace.
      expect(blocked()).toHaveLength(1)
      expect(blocked()[0]!.fields).toMatchObject({ sessionID: "ses_1", blocker: "host-busy" })

      // Recovery (the stamp clears and the wake lands) re-arms the report for a later block.
      suite.setSessionInfo({ time: { busy: 1000, idle: 2000 } })
      expect(await suite.run()).toHaveLength(1)
      expect(blocked()).toHaveLength(1)
      suite.setSessionInfo({ time: { busy: 3000, idle: 2000 } })
      expect(await suite.run()).toHaveLength(0)
      expect(blocked()).toHaveLength(2)
    } finally { suite.cleanup() }
  })

  test("a missing coordinator state file is a quiet no-op tick", async () => {
    const suite = harness({ time: { created: 1 } }, { writeState: false })
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings).toHaveLength(0)
    } finally { suite.cleanup() }
  })

  test("a corrupt coordinator state file is warned about and never woken", async () => {
    // A corrupt file reads as "not your turn" on every tick: without the trace a parked session is
    // never woken for its merge turn and nothing says why. The wait record must stay put too.
    const suite = harness(
      { time: { created: 1 } },
      {
        stateJson: "{ not json",
        standbyEntries: [{ key: standbyKey("ses_1", "mine"), value: { slug: "mine", address: "ses_1", at: 1 } }],
      },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings.some((warning) => warning.message === "goal coordinator state read failed")).toBe(true)
      expect(suite.stores.size).toBe(0)
    } finally { suite.cleanup() }
  })

  test("an unreadable session location counts as same-repo, never foreign", async () => {
    // The repo resolves from the state path, so the location read runs; it rejects like a broken host
    // read. Unknown must keep the pre-existing same-repo behavior: the record is still handled here.
    const suite = harness(
      { time: { created: 1 } },
      {
        stateInRepo: true,
        getFailing: true,
        standbyEntries: [{ key: standbyKey("ses_1", "mine"), value: { slug: "mine", address: "ses_1", at: 1 } }],
      },
    )
    try {
      // The busy probe fails closed too, so no wake lands; the point is that the tick neither throws
      // nor treats the session as foreign (which would skip the retire/probe path entirely).
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings.some((warning) => warning.message.includes("idle probe failed"))).toBe(true)
    } finally { suite.cleanup() }
  })

  test("an invalid merge-obligation record is warned about and dropped", async () => {
    const suite = harness(
      { time: { created: 1 } },
      { obligationEntries: [{ key: mergeObligationKey("ses_1", "mine"), value: { nope: true } }] },
    )
    try {
      // The poisoned record is dropped; the recovery sweep may still re-queue the live head lease,
      // so the assertion is the warning, not the wake count.
      await suite.run()
      expect(suite.warnings.some((warning) => warning.message.includes("merge obligation record has invalid shape"))).toBe(true)
    } finally { suite.cleanup() }
  })
})

describe("hostSessionBusy timestamp shapes (host wire coercion)", () => {
  // `stamp` accepts the host's wire number, an ISO string, a Date, or a DateTime.Utc-style object.
  // Every shape must decide "busy" identically: an unreadable busy stamp falls back to not busy,
  // while a readable one keeps the busy > idle comparison.
  const ctxWithStamps = (time: unknown) =>
    ({
      session: { get: async () => ({ time }) },
    }) as any

  test("ISO string stamps coerce like numbers", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: "2026-12-13T00:00:02Z", idle: "2026-12-13T00:00:01Z" }), "ses_1")).toBe(true)
    expect(await hostSessionBusy(ctxWithStamps({ busy: "2026-12-13T00:00:01Z", idle: "2026-12-13T00:00:02Z" }), "ses_1")).toBe(false)
  })

  test("Date stamps coerce like numbers", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: new Date(2_000), idle: new Date(1_000) }), "ses_1")).toBe(true)
    expect(await hostSessionBusy(ctxWithStamps({ busy: new Date(1_000), idle: new Date(2_000) }), "ses_1")).toBe(false)
  })

  test("DateTime-style objects read epochMilliseconds and epochMillis", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: { epochMilliseconds: 2_000 }, idle: { epochMillis: 1_000 } }), "ses_1")).toBe(true)
    expect(await hostSessionBusy(ctxWithStamps({ busy: { epochMillis: 1_000 }, idle: { epochMilliseconds: 2_000 } }), "ses_1")).toBe(false)
    // A non-finite first field falls through to the other spelling instead of reading as no stamp.
    expect(await hostSessionBusy(ctxWithStamps({ busy: { epochMilliseconds: Number.NaN, epochMillis: 2_000 }, idle: 1_000 }), "ses_1")).toBe(true)
  })

  test("mixed shapes compare on one clock", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: "2026-12-13T00:00:02Z", idle: new Date(Date.parse("2026-12-13T00:00:01Z")) }), "ses_1")).toBe(true)
  })

  test("an unreadable busy stamp reads as no execution", async () => {
    for (const busy of ["not a date", Number.NaN, Number.POSITIVE_INFINITY, true, {}, { epochMilliseconds: "2000" }]) {
      expect(await hostSessionBusy(ctxWithStamps({ busy, idle: 1_000 }), "ses_1")).toBe(false)
    }
  })

  test("equal busy and idle stamps read as completed", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: 1_000, idle: 1_000 }), "ses_1")).toBe(false)
    // Equal instants in different shapes still compare equal.
    expect(await hostSessionBusy(ctxWithStamps({ busy: "2026-12-13T00:00:01Z", idle: Date.parse("2026-12-13T00:00:01Z") }), "ses_1")).toBe(false)
  })

  test("the ended-after discount applies to a coerced stamp too", async () => {
    // The execution's terminal event was observed after its busy stamp: abort residue, not a live turn.
    expect(await hostSessionBusy(ctxWithStamps({ busy: new Date(2_000) }), "ses_1", { endedAfterMs: 3_000 })).toBe(false)
    expect(await hostSessionBusy(ctxWithStamps({ busy: { epochMilliseconds: 2_000 } }), "ses_1", { endedAfterMs: 1_000 })).toBe(true)
  })
})

describe("hostSessionBusy stale bound (work watcher probe)", () => {
  const NOW = 1_000_000
  const BOUND = 60_000
  const ctxWithStamps = (time: unknown) =>
    ({
      session: { get: async () => ({ time }) },
    }) as any

  test("a fresh busy stamp still blocks, bound or not", async () => {
    const ctx = ctxWithStamps({ busy: NOW - 1_000, idle: NOW - 5_000 })
    expect(await hostSessionBusy(ctx, "ses_1", { nowMs: NOW, staleAfterMs: BOUND })).toBe(true)
    expect(await hostSessionBusy(ctx, "ses_1")).toBe(true)
  })

  test("a busy stamp older than the bound does not block when the caller passes the bound", async () => {
    // The compaction-aborted reset turn: busy > idle forever, yet nothing is executing.
    expect(await hostSessionBusy(ctxWithStamps({ busy: NOW - 120_000, idle: NOW - 125_000 }), "ses_1", { nowMs: NOW, staleAfterMs: BOUND })).toBe(false)
    expect(await hostSessionBusy(ctxWithStamps({ busy: NOW - 120_000 }), "ses_1", { nowMs: NOW, staleAfterMs: BOUND })).toBe(false)
  })

  test("without the bound an old busy stamp still blocks (standby merge-wait semantics)", async () => {
    expect(await hostSessionBusy(ctxWithStamps({ busy: NOW - 3_600_000, idle: NOW - 3_605_000 }), "ses_1")).toBe(true)
  })

  test("a completed execution never blocks, bound or not", async () => {
    const ctx = ctxWithStamps({ busy: NOW - 5_000, idle: NOW - 1_000 })
    expect(await hostSessionBusy(ctx, "ses_1", { nowMs: NOW, staleAfterMs: BOUND })).toBe(false)
    expect(await hostSessionBusy(ctx, "ses_1")).toBe(false)
  })
})
