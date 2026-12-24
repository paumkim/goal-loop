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
import { mergeTurnWakeTextWithUnverifiedChecks } from "../../src/core/coordinator/merge-wake-failed-checks.ts"
import {
  MERGE_OBLIGATION_PREFIX,
  MERGE_WAKE_PREFIX,
  STANDBY_PREFIX,
  mergeObligationKey,
  mergeTurnWakeText,
  readCoordinatorState,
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
    /** State reader override, used to abort during the fresh-state read. */
    readState?: typeof readCoordinatorState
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
    /** `messaging.send` rejects, as a broken mailbox would. */
    sendFailing?: boolean
    /** Change activity, state, or teardown while the mailbox send is in flight. */
    onSend?: () => void | Promise<void>
    /** `session.prompt` (the steer) rejects, as a refused delivery would. */
    promptFailing?: boolean
    /** Inbox `messaging.peek` returns; also enables `messaging.drainDelivered`. */
    inbox?: Array<{ id: string; text: string }>
    /** `messaging.drainDelivered` rejects, as a broken mailbox drain would. */
    drainFailing?: boolean
    /** Raw `advancement.jsonl` content written next to the state file. */
    advancementJson?: string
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
  if (opts.advancementJson !== undefined) writeFileSync(join(stateDir, "advancement.jsonl"), opts.advancementJson)
  const prompts: Array<{ sessionID: string; text: string }> = []
  const sent: string[] = []
  const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
  const stores = new Map<string, unknown>()
  const removed: string[] = []
  const drained: string[] = []
  const released: string[] = []
  const added: string[] = []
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
      remove: async (key: string) => { removed.push(key); stores.delete(key) },
    },
    session: {
      get: async () => {
        getCalls += 1
        if (getFailing) throw new Error("host session read down")
        if (opts.hangFirstGet && getCalls === 1) return await new Promise<never>(() => {})
        if (opts.delayFirstGetMs !== undefined && getCalls === 1) await new Promise<void>((resolve) => setTimeout(resolve, opts.delayFirstGetMs))
        return currentSessionInfo
      },
      prompt: async (input: { sessionID: string; text: string }) => {
        if (opts.promptFailing) throw new Error("steer refused")
        prompts.push({ sessionID: input.sessionID, text: input.text })
      },
    },
  }
  const messaging = {
    send: async (_from: string, sessionID: string, _text: string) => {
      sent.push(sessionID)
      await opts.onSend?.()
      if (opts.sendFailing) throw new Error("mailbox down")
      return { id: "msg-1" }
    },
    ...(opts.inbox ? { peek: async () => opts.inbox! } : {}),
    ...(opts.inbox || opts.drainFailing
      ? {
          drainDelivered: async (_sessionID: string, ids: string[]) => {
            if (opts.drainFailing) throw new Error("drain down")
            drained.push(...ids)
          },
        }
      : {}),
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
    readState: opts.readState,
    coordinatorBin: BIN,
    messaging: messaging as any,
    isBusy: async () => opts.isBusy ?? false,
    probeTimeoutMs: opts.probeTimeoutMs,
    addStandby: (key: string) => { added.push(key) },
    releaseStandby: (key: string) => { released.push(key) },
  })
  globalThis.setInterval = realSetInterval
  const run = async (duringTick?: () => Promise<void>) => {
    const before = prompts.length
    tick!()
    await duringTick?.()
    for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
    return prompts.slice(before)
  }
  const cleanup = () => { clearInterval(watcher); rmSync(dir, { recursive: true, force: true }) }
  const setGetFailing = (failing: boolean) => { getFailing = failing }
  const setSessionInfo = (info: unknown) => { currentSessionInfo = info }
  const promptsSoFar = (): number => prompts.length
  return { run, cleanup, stores, sent, warnings, removed, drained, released, added, setGetFailing, setSessionInfo, promptsSoFar, getCalls: () => getCalls, statePath }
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

  test("teardown during the fresh-state read suppresses delivery and leaves records untouched", async () => {
    const teardown = new AbortController()
    const key = standbyKey("ses_1", "mine")
    let stateReads = 0
    let notifyFreshReadStarted!: () => void
    let releaseFreshRead!: () => void
    let notifyFreshReadFinished!: () => void
    const freshReadStarted = new Promise<void>((resolve) => { notifyFreshReadStarted = resolve })
    const freshReadRelease = new Promise<void>((resolve) => { releaseFreshRead = resolve })
    const freshReadFinished = new Promise<void>((resolve) => { notifyFreshReadFinished = resolve })
    const suite = harness(
      { time: { created: 1 } },
      {
        lifetime: teardown.signal,
        standbyEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 1 } }],
        readState: async (path, onError) => {
          stateReads += 1
          if (stateReads !== 2) return readCoordinatorState(path, onError)
          notifyFreshReadStarted()
          try {
            await freshReadRelease
            return await readCoordinatorState(path, onError)
          } finally {
            notifyFreshReadFinished()
          }
        },
      },
    )
    try {
      expect(await suite.run(async () => {
        await freshReadStarted
        teardown.abort()
        releaseFreshRead()
        await freshReadFinished
      })).toHaveLength(0)
      expect(stateReads).toBe(2)
      expect(suite.sent).toHaveLength(0)
      expect(suite.stores.size).toBe(0)
      expect(suite.removed).not.toContain(key)
    } finally { suite.cleanup() }
  })

  test("a session that becomes busy during the fresh-state read is not woken", async () => {
    const key = standbyKey("ses_1", "mine")
    let stateReads = 0
    let suite: ReturnType<typeof harness>
    suite = harness(
      { time: { created: 1 } },
      {
        standbyEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 1 } }],
        readState: async (path, onError) => {
          stateReads += 1
          if (stateReads === 2) suite.setSessionInfo({ time: { busy: 2000, idle: 1000 } })
          return readCoordinatorState(path, onError)
        },
      },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.sent).toHaveLength(0)
      expect(suite.stores.size).toBe(0)
      expect(suite.removed).not.toContain(key)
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

describe("standby record hygiene and delivery edges", () => {
  const validStandby = { slug: "mine", address: "ses_1", at: 1 }
  const landedState = JSON.stringify({
    leases: { mine: { status: "done", submittedAt: "2026-12-02T00:00:00Z", session: "ses_1" } },
    mergeLock: null,
  })

  test("a session that becomes busy during the mailbox send is not steered and keeps its records", async () => {
    const key = standbyKey("ses_1", "mine")
    let suite: ReturnType<typeof harness>
    suite = harness(
      { time: { created: 1 } },
      {
        standbyEntries: [{ key, value: validStandby }],
        onSend: () => suite.setSessionInfo({ time: { busy: 2000, idle: 1000 } }),
      },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.sent).toHaveLength(1)
      expect(suite.stores.size).toBe(0)
      expect(suite.removed).not.toContain(key)
    } finally { suite.cleanup() }
  })

  test("teardown during the mailbox send suppresses the steer and leaves records untouched", async () => {
    const teardown = new AbortController()
    const key = standbyKey("ses_1", "mine")
    const suite = harness(
      { time: { created: 1 } },
      {
        lifetime: teardown.signal,
        standbyEntries: [{ key, value: validStandby }],
        onSend: () => teardown.abort(),
      },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.sent).toHaveLength(1)
      expect(suite.stores.size).toBe(0)
      expect(suite.removed).not.toContain(key)
    } finally { suite.cleanup() }
  })

  test("a lease that lands during the mailbox send suppresses the steer and leaves records untouched", async () => {
    const key = standbyKey("ses_1", "mine")
    let suite: ReturnType<typeof harness>
    suite = harness(
      { time: { created: 1 } },
      {
        standbyEntries: [{ key, value: validStandby }],
        onSend: () => writeFileSync(suite.statePath, landedState),
      },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.sent).toHaveLength(1)
      expect(suite.stores.size).toBe(0)
      expect(suite.removed).not.toContain(key)
    } finally { suite.cleanup() }
  })

  test("a standby record with a non-session key is warned about and dropped", async () => {
    const key = `${STANDBY_PREFIX}not-a-session/mine`
    const suite = harness({ time: { created: 1 } }, { standbyEntries: [{ key, value: validStandby }] })
    try {
      // The recovery sweep may still re-queue the live head lease; the assertion is the drop.
      await suite.run()
      expect(suite.warnings.some((warning) => warning.message === "goal standby record has invalid session id; dropping it")).toBe(true)
      expect(suite.removed).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a standby record with an invalid shape is warned about and dropped", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness({ time: { created: 1 } }, { standbyEntries: [{ key, value: { slug: 1 } }] })
    try {
      // The recovery sweep may still re-queue the live head lease; the assertion is the drop.
      await suite.run()
      expect(suite.warnings.some((warning) => warning.message === "goal standby record has invalid shape; dropping it")).toBe(true)
      expect(suite.removed).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a merge obligation with a non-session key is warned about and dropped", async () => {
    const key = `${MERGE_OBLIGATION_PREFIX}not-a-session/mine`
    const suite = harness(
      { time: { created: 1 } },
      { obligationEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 1, notifiedAt: 0 } }] },
    )
    try {
      await suite.run()
      expect(suite.warnings.some((warning) => warning.message === "goal merge obligation record has invalid session id; dropping it")).toBe(true)
      expect(suite.removed).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a merge obligation for a lease that is no longer submitted is retired", async () => {
    const key = mergeObligationKey("ses_1", "mine")
    const suite = harness(
      { time: { created: 1 } },
      { stateJson: landedState, obligationEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 0, notifiedAt: 0 } }] },
    )
    try {
      await suite.run()
      expect(suite.removed).toContain(key)
      expect(suite.released).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a live merge obligation re-wakes its submitted head after the quiet period", async () => {
    const key = mergeObligationKey("ses_1", "mine")
    const suite = harness(
      { time: { created: 1 } },
      { obligationEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 0, notifiedAt: 0 } }] },
    )
    try {
      const wakes = await suite.run()
      expect(wakes).toHaveLength(1)
      expect(wakes[0]?.sessionID).toBe("ses_1")
      expect(wakes[0]?.text).toBe(mergeTurnWakeText("mine", BIN))
      // The durable obligation stays, with its notify stamp advanced so the next tick is quiet.
      expect(suite.stores.has(key)).toBe(true)
      expect((suite.stores.get(key) as { notifiedAt?: number }).notifiedAt).toBeGreaterThan(0)
    } finally { suite.cleanup() }
  })

  test("a standby record for a lease that already landed is retired without a wake", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness({ time: { created: 1 } }, { stateJson: landedState, standbyEntries: [{ key, value: validStandby }] })
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.removed).toContain(key)
      expect(suite.released).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a foreign standby record is left to its own repo's watcher", async () => {
    // Shared plugin storage holds records from every repo: a record whose session runs in another
    // repository must not be retired (or woken with this repo's directive) here.
    const otherRepo = mkdtempSync(join(tmpdir(), "standby-other-repo-"))
    mkdirSync(join(otherRepo, ".git"), { recursive: true })
    const key = standbyKey("ses_1", "mine")
    const suite = harness(
      { location: { directory: otherRepo } },
      { stateInRepo: true, stateJson: landedState, standbyEntries: [{ key, value: validStandby }] },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.removed).not.toContain(key)
    } finally {
      suite.cleanup()
      rmSync(otherRepo, { recursive: true, force: true })
    }
  })

  test("a superseded standby record is retired without a wake", async () => {
    const key = standbyKey("ses_1", "mine")
    const transferredState = JSON.stringify({
      leases: { mine: { status: "submitted", submittedAt: "2026-12-02T00:00:00Z", session: "ses_1", mergeOwner: "ses_2" } },
      mergeLock: null,
    })
    const suite = harness({ time: { created: 1 } }, { stateJson: transferredState, standbyEntries: [{ key, value: validStandby }] })
    try {
      // The recovery sweep re-targets the same turn at the new owner; the old session is never nudged.
      const wakes = await suite.run()
      expect(wakes.every((wake) => wake.sessionID !== "ses_1")).toBe(true)
      expect(suite.removed).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a superseded merge obligation is retired without waking the old owner", async () => {
    const key = mergeObligationKey("ses_1", "mine")
    const transferredState = JSON.stringify({
      leases: { mine: { status: "submitted", submittedAt: "2026-12-02T00:00:00Z", session: "ses_1", mergeOwner: "ses_2" } },
      mergeLock: null,
    })
    const suite = harness(
      { time: { created: 1 } },
      {
        stateJson: transferredState,
        obligationEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 0, notifiedAt: 0 } }],
      },
    )
    try {
      // The transfer moved the turn to ses_2; the old owner's durable obligation must not re-wake it.
      const wakes = await suite.run()
      expect(wakes.every((wake) => wake.sessionID !== "ses_1")).toBe(true)
      expect(suite.removed).toContain(key)
      expect(suite.released).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a foreign merge obligation for a landed lease is left to its own repo's watcher", async () => {
    const otherRepo = mkdtempSync(join(tmpdir(), "obligation-other-repo-"))
    mkdirSync(join(otherRepo, ".git"), { recursive: true })
    const key = mergeObligationKey("ses_1", "mine")
    const suite = harness(
      { location: { directory: otherRepo } },
      {
        stateInRepo: true,
        stateJson: landedState,
        obligationEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 0, notifiedAt: 0 } }],
      },
    )
    try {
      await suite.run()
      // Shared plugin storage: another repo's obligation is never retired here.
      expect(suite.removed).not.toContain(key)
      expect(suite.released).not.toContain(key)
    } finally {
      suite.cleanup()
      rmSync(otherRepo, { recursive: true, force: true })
    }
  })

  test("a foreign superseded merge obligation is left to its own repo's watcher", async () => {
    const otherRepo = mkdtempSync(join(tmpdir(), "obligation-other-repo-"))
    mkdirSync(join(otherRepo, ".git"), { recursive: true })
    const key = mergeObligationKey("ses_1", "mine")
    const transferredState = JSON.stringify({
      leases: { mine: { status: "submitted", submittedAt: "2026-12-02T00:00:00Z", session: "ses_1", mergeOwner: "ses_2" } },
      mergeLock: null,
    })
    const suite = harness(
      { location: { directory: otherRepo } },
      {
        stateInRepo: true,
        stateJson: transferredState,
        obligationEntries: [{ key, value: { slug: "mine", address: "ses_1", at: 0, notifiedAt: 0 } }],
      },
    )
    try {
      await suite.run()
      expect(suite.removed).not.toContain(key)
      expect(suite.released).not.toContain(key)
    } finally {
      suite.cleanup()
      rmSync(otherRepo, { recursive: true, force: true })
    }
  })

  test("a delivered wake retires the standby key and keeps a durable obligation", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness({ time: { created: 1 } }, { standbyEntries: [{ key, value: validStandby }] })
    try {
      const wakes = await suite.run()
      expect(wakes).toHaveLength(1)
      expect(suite.removed).toContain(key)
      expect(suite.released).toContain(key)
      expect(suite.stores.has(mergeObligationKey("ses_1", "mine"))).toBe(true)
    } finally { suite.cleanup() }
  })

  test("a failed send leaves the standby record for the next tick", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness({ time: { created: 1 } }, { sendFailing: true, standbyEntries: [{ key, value: validStandby }] })
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings.some((warning) => warning.message === "goal standby message failed")).toBe(true)
      expect(suite.removed).not.toContain(key)
      expect(suite.stores.has(mergeObligationKey("ses_1", "mine"))).toBe(false)
    } finally { suite.cleanup() }
  })

  test("a refused steer keeps the record and retries next tick", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness({ time: { created: 1 } }, { promptFailing: true, standbyEntries: [{ key, value: validStandby }] })
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings.some((warning) => warning.message === "goal standby wake failed")).toBe(true)
      expect(suite.warnings.some((warning) => warning.message === "goal standby wake undelivered; retrying next tick")).toBe(true)
      expect(suite.removed).not.toContain(key)
      expect(suite.stores.has(mergeObligationKey("ses_1", "mine"))).toBe(false)
    } finally { suite.cleanup() }
  })

  test("a delivered wake drains its own mailbox copies, not peer mail", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness(
      { time: { created: 1 } },
      {
        standbyEntries: [{ key, value: validStandby }],
        inbox: [
          { id: "own-1", text: `${MERGE_WAKE_PREFIX}mine. Merge now` },
          { id: "peer-1", text: "peer letter" },
        ],
      },
    )
    try {
      expect(await suite.run()).toHaveLength(1)
      expect(suite.drained).toEqual(["msg-1", "own-1"])
    } finally { suite.cleanup() }
  })

  test("a failed mailbox drain is warned about but never re-prompts", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness(
      { time: { created: 1 } },
      {
        standbyEntries: [{ key, value: validStandby }],
        inbox: [{ id: "own-1", text: `${MERGE_WAKE_PREFIX}mine. Merge now` }],
        drainFailing: true,
      },
    )
    try {
      // The wake already landed: a failed drain must not flip it to retry and duplicate the prompt.
      expect(await suite.run()).toHaveLength(1)
      expect(suite.warnings.some((warning) => warning.message === "goal standby wake mailbox drain failed")).toBe(true)
      expect(suite.removed).toContain(key)
    } finally { suite.cleanup() }
  })

  test("a corrupt advancement ledger is warned about and the wake asks for the checklist instead of claiming a clean attempt", async () => {
    const key = standbyKey("ses_1", "mine")
    const suite = harness(
      { time: { created: 1 } },
      { standbyEntries: [{ key, value: validStandby }], advancementJson: '{"slug":"mine","verdict":"NO","checks":"nope"}' },
    )
    try {
      const wakes = await suite.run()
      expect(wakes).toHaveLength(1)
      expect(wakes[0]?.text).toBe(mergeTurnWakeTextWithUnverifiedChecks("mine", BIN))
      expect(suite.warnings.some((warning) => warning.message === "goal advancement ledger read failed")).toBe(true)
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

describe("standby tick work is paid only when it can matter", () => {
  test("the advancement ledger is not read on a tick that builds no wake", async () => {
    // A malformed ledger reports on every read, so its absence from the warnings proves no read ran.
    const suite = harness(
      { time: { created: 1 } },
      {
        advancementJson: "not a verdict\n",
        stateJson: JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-12-02T00:00:00Z" } }, mergeLock: { holder: "x" } }),
        standbyEntries: [{ key: standbyKey("ses_1", "mine"), value: { slug: "mine", address: "ses_1", at: 1 } }],
      },
    )
    try {
      expect(await suite.run()).toHaveLength(0)
      expect(suite.warnings.some((warning) => warning.message === "goal advancement ledger read failed")).toBe(false)
    } finally { suite.cleanup() }
  })
  test("collection shares one session.get and delivery revalidates activity around the mailbox send", async () => {
    const suite = harness(
      { time: { created: 1 }, location: { directory: "/tmp" } },
      {
        stateInRepo: true,
        standbyEntries: [{ key: standbyKey("ses_1", "mine"), value: { slug: "mine", address: "ses_1", at: 1 } }],
      },
    )
    try {
      expect(await suite.run()).toHaveLength(1)
      // Collection shares one read. Delivery bypasses that snapshot before send and again after the
      // mailbox write so a session that became busy during either window cannot receive the steer.
      expect(suite.getCalls()).toBe(3)
    } finally { suite.cleanup() }
  })
})
