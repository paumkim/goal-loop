/**
 * The merge-turn wake must never land in a session that is still executing — in particular a session
 * blocked in its own long `merge-next --wait` shell. The in-memory controller + background tracker are
 * per plugin instance and go blank on every host plugin reload; the host's `Session.Info.time` stamps
 * (`busy` = start of the most recent execution, `idle` = end of the last completed one) survive.
 */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startStandbyWatcher } from "../../src/plugin/hooks/standby.ts"
import { mergeTurnWakeText } from "../../src/core/coordinator/coordinator-wait.ts"

const BIN = "coordinator"

function harness(
  sessionInfo: unknown,
  opts: { isBusy?: boolean; isExecuting?: boolean; lifetime?: AbortSignal; abortOnScan?: AbortController } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "standby-host-busy-"))
  const statePath = join(dir, "state.json")
  const state = {
    leases: { mine: { status: "submitted", submittedAt: "2026-12-02T00:00:00Z", session: "ses_1" } },
    mergeLock: null,
  }
  writeFileSync(statePath, JSON.stringify(state))
  const prompts: Array<{ sessionID: string; text: string }> = []
  const stores = new Map<string, unknown>()
  const ctx = {
    storage: {
      scan: async () => {
        opts.abortOnScan?.abort()
        return { entries: [] as Array<{ key: string; value: unknown }> }
      },
      set: async (key: string, value: unknown) => { stores.set(key, value) },
      remove: async (key: string) => { stores.delete(key) },
    },
    session: {
      get: async () => sessionInfo,
      prompt: async (input: { sessionID: string; text: string }) => { prompts.push({ sessionID: input.sessionID, text: input.text }) },
    },
  }
  const realSetInterval = globalThis.setInterval
  let tick: (() => void) | undefined
  ;(globalThis as any).setInterval = (fn: () => void) => { tick = fn; return { unref() {} } }
  const watcher = startStandbyWatcher({
    ctx: ctx as any,
    log: { warn() {}, info() {}, debug() {}, error() {} } as any,
    probe: false,
    lifetime: opts.lifetime,
    coordinatorStatePath: statePath,
    coordinatorBin: BIN,
    controller: { isExecuting: () => opts.isExecuting ?? false } as any,
    messaging: { send: async () => {} } as any,
    isBusy: async () => opts.isBusy ?? false,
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
  return { run, cleanup, stores }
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

  test("a completed execution (idle >= busy) does not block the wake", async () => {
    const suite = harness({ time: { busy: 1000, idle: 2000 } })
    try {
      expect(await suite.run()).toHaveLength(1)
    } finally { suite.cleanup() }
  })
})
