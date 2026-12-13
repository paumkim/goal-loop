/** Two 2s standby ticks overlapping on slow storage must produce exactly one merge-turn wake. */
import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { MERGE_OBLIGATION_PREFIX, mergeObligationKey, standbyKey, STANDBY_PREFIX } from "../../src/core/coordinator/coordinator-wait.ts"

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-standby-reentry-"))
  scratchDirs.push(dir)
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  mkdirSync(join(dir, "packages/coordinator/bin"), { recursive: true })
  writeFileSync(join(dir, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
  return dir
}

function context(directory: string) {
  const calls = { prompts: [] as any[], tools: [] as any[] }
  const storage = new Map<string, unknown>()
  const hooks: Record<string, (event: any) => any> = {}
  let live = true
  const ctx = {
    options: {},
    location: { directory },
    agent: { transform: async (fn: (editor: any) => void) => fn({ update: () => {} }) },
    session: {
      prompt: async (input: any) => void calls.prompts.push(input),
      synthetic: async (input: any) => void calls.prompts.push(input),
      get: async (input: any) => ({ id: input?.sessionID ?? "ses_1", parentID: undefined, tokens: {} }),
      compact: async () => {},
      context: async () => [],
      hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb),
    },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    command: { transform: async (fn: (editor: any) => void) => fn({ add: () => {} }) },
    tool: {
      transform: async (fn: (editor: any) => void) => fn({ add: (tool: any) => calls.tools.push(tool), update: () => {}, remove: () => {}, list: () => calls.tools, namespace: () => {} }),
      hook: async (name: string, cb: (event: any) => any) => void (hooks[`tool:${name}`] = cb),
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
      }),
    },
    event: {
      subscribe: async function* () {
        while (live) await new Promise((r) => setImmediate(r))
      },
    },
  }
  return { ctx, calls, storage, stop: () => { live = false } }
}

/** Replace the 2s interval with a manually driven tick and make standby scans slow enough to overlap. */
function captureTick(ctx: any, delayMs: number) {
  const real = globalThis.setInterval
  let tick: (() => void) | undefined
  ;(globalThis as any).setInterval = (fn: () => void, ms?: number) => {
    // Only the standby watcher's 2s tick is captured; later intervals (e.g. the 5s work-loop
    // watcher) must not hijack the capture by registering last.
    if (ms === 2_000) tick = fn
    return { unref() {} }
  }
  const scan = ctx.storage.scan
  ;(ctx.storage as any).scan = async (input: { prefix: string }) => {
    if (input.prefix === STANDBY_PREFIX) await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
    return scan(input)
  }
  return { tick: () => tick!(), restore: () => { globalThis.setInterval = real } }
}

const settle = async (ms: number) => {
  const until = Date.now() + ms
  while (Date.now() < until) await new Promise<void>((resolve) => setTimeout(resolve, 5))
}

/** Host scan stub serving one entry per page, whatever limit was asked for. */
function paginatedScan(stored: Map<string, unknown>) {
  return async ({ prefix, after }: { prefix: string; after?: string }) => {
    const matching = [...stored.entries()].filter(([key]) => key.startsWith(prefix))
    const startIndex = after ? matching.findIndex(([key]) => key === after) + 1 : 0
    const pageEntries = matching.slice(startIndex, startIndex + 1)
    const lastKey = pageEntries[pageEntries.length - 1]?.[0]
    return {
      entries: pageEntries.map(([key, value]) => ({ key, value })),
      ...(lastKey !== undefined && startIndex + pageEntries.length < matching.length ? { next: lastKey } : {}),
    }
  }
}

describe("standby watcher tick reentrancy", () => {
  test("an overlapping tick does not double-wake one merge turn", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    const mine = { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" }
    writeFileSync(statePath, JSON.stringify({
      leases: { ahead: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" }, mine },
      mergeLock: null,
    }))
    const { ctx, calls, storage, stop } = context(directory)
    const watcher = captureTick(ctx, 60)
    const parkedAtPrompt: boolean[] = []
    ;(ctx.session as any).prompt = async (input: any) => {
      calls.prompts.push(input)
      if (String(input.text).startsWith("goal-loop: it is your merge turn")) {
        parkedAtPrompt.push(!storage.has(standbyKey("ses_worker", "mine")))
      }
    }
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // Seed the parked standby record directly in test storage.
      storage.set(standbyKey("ses_worker", "mine"), { slug: "mine", address: "ses_worker", at: Date.now() })
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(true)

      // The earlier lease landed; two consecutive 2s ticks now both see a merge turn while the first is
      // still parked in the slow scan. Only one wake may be delivered.
      writeFileSync(statePath, JSON.stringify({ leases: { mine }, mergeLock: null }))
      const before = calls.prompts.length
      watcher.tick()
      watcher.tick()
      await settle(300)

      const wakes = calls.prompts.slice(before).filter((p: any) => String(p.text).startsWith("goal-loop: it is your merge turn"))
      expect(wakes).toHaveLength(1)
      expect(wakes[0].sessionID).toBe("ses_worker")
      expect(wakes[0].delivery).toBe("steer")
      // The delivered wake's durable mailbox copy is drained after the prompt lands, so the stale
      // directive cannot resurface ahead of the next peer letter.
      expect(storage.get("goal/msg/v1/ses_worker") ?? []).toHaveLength(0)
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(false)
      // Delivery promotes the wait into a durable obligation. The tick mutex — not early deletion —
      // is what stops an overlapping tick from replaying the wake while delivery is in flight.
      expect(storage.has(mergeObligationKey("ses_worker", "mine"))).toBe(true)
      expect(parkedAtPrompt).toEqual([false])
    } finally {
      watcher.restore()
      stop()
      await dispose?.()
    }
  })

  test("non-ses standby addresses are rejected without poisoning shared kv", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({ leases: { mine: { status: "submitted" } }, mergeLock: null }))
    const { ctx, calls, storage, stop } = context(directory)
    const watcher = captureTick(ctx, 0)
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // A poisoned record seeded directly in shared kv: non-`ses` addresses can never be wake targets.
      const poisonedKey = `${STANDBY_PREFIX}not-a-real-session/mine`
      storage.set(poisonedKey, { slug: "mine", address: "not-a-real-session", at: Date.now() })
      watcher.tick()
      await settle(100)
      expect(storage.has(poisonedKey)).toBe(false)
      expect([...storage.keys()].some((key) => key.startsWith(STANDBY_PREFIX))).toBe(false)
      expect([...storage.keys()].some((key) => key.startsWith("goal/merge-obligation/"))).toBe(false)
      expect([...storage.keys()].some((key) => key.includes("not-a-real-session"))).toBe(false)
      expect(calls.prompts).toHaveLength(0)
      // Dropping the poisoned record is right, but silently the parked session never wakes and
      // nothing says why — the same warn-first posture as the shape-invalid branch below.
      expect(warnings.some((line) => line.includes("standby record has invalid session id"))).toBe(true)
    } finally {
      console.warn = originalWarn
      watcher.restore()
      stop()
      await dispose?.()
    }
  })

  test("a non-ses merge obligation key warns before it is dropped", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({ leases: { mine: { status: "submitted" } }, mergeLock: null }))
    const { ctx, calls, storage, stop } = context(directory)
    const watcher = captureTick(ctx, 0)
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      const poisonedKey = `${MERGE_OBLIGATION_PREFIX}not-a-real-session/mine`
      storage.set(poisonedKey, { slug: "mine", address: "not-a-real-session", at: Date.now(), notifiedAt: Date.now() })
      watcher.tick()
      await settle(100)
      expect(storage.has(poisonedKey)).toBe(false)
      expect(calls.prompts).toHaveLength(0)
      expect(warnings.some((line) => line.includes("merge obligation record has invalid session id"))).toBe(true)
    } finally {
      console.warn = originalWarn
      watcher.restore()
      stop()
      await dispose?.()
    }
  })

  test("a shape-invalid standby record under a real ses key warns before it is dropped", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({ leases: { mine: { status: "submitted" } }, mergeLock: null }))
    const { ctx, calls, storage, stop } = context(directory)
    const watcher = captureTick(ctx, 0)
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      const key = standbyKey("ses_worker", "mine")
      storage.set(key, { nonsense: true })
      watcher.tick()
      await settle(100)
      expect(storage.has(key)).toBe(false)
      expect(calls.prompts).toHaveLength(0)
      expect(warnings.some((line) => line.includes("standby record has invalid shape"))).toBe(true)
    } finally {
      console.warn = originalWarn
      watcher.restore()
      stop()
      await dispose?.()
    }
  })

  test("an invalid parent alias cannot retarget a real ses merge-turn wake", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({
      leases: {
        ahead: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
        mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
      },
      mergeLock: null,
    }))
    const { ctx, calls, storage, stop } = context(directory)
    ;(ctx.session as any).get = async (input: any) => ({ id: input?.sessionID ?? "ses_worker", parentID: "not-a-parent", tokens: {} })
    const watcher = captureTick(ctx, 0)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // Seed the standby record for the real ses session; an invalid parent alias must not retarget it.
      storage.set(standbyKey("ses_worker", "mine"), { slug: "mine", address: "ses_worker", at: Date.now() })
      expect(storage.get(standbyKey("ses_worker", "mine"))).toMatchObject({ address: "ses_worker" })
      expect([...storage.keys()].some((key) => key.includes("not-a-parent"))).toBe(false)

      // The earlier lease lands; the parked session's merge-turn wake goes only to ses_worker.
      writeFileSync(statePath, JSON.stringify({
        leases: { mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" } },
        mergeLock: null,
      }))
      const before = calls.prompts.length
      watcher.tick()
      await settle(100)
      const wakes = calls.prompts.slice(before).filter((p: any) => String(p.text).startsWith("goal-loop: it is your merge turn for lease mine"))
      expect(wakes.map((p: any) => p.sessionID)).toEqual(["ses_worker"])
      expect(wakes.some((p: any) => p.sessionID === "not-a-parent")).toBe(false)
      expect(calls.prompts.some((p: any) => p.sessionID === "not-a-parent")).toBe(false)
      expect([...storage.keys()].some((key) => key.includes("not-a-parent"))).toBe(false)
      expect(storage.has(mergeObligationKey("ses_worker", "mine"))).toBe(true)
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(false)
    } finally {
      watcher.restore()
      stop()
      await dispose?.()
    }
  })

  test("a standby record past page one still wakes its merge turn", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({
      leases: {
        mine: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
        later: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
      },
      mergeLock: null,
    }))
    const { ctx, calls, storage, stop } = context(directory)
    // Page one is the non-head lease; the head lease's parked session sits on page two,
    // and its lease carries no registered agent for the recovery sweep to fall back to.
    ;(ctx.storage as any).scan = paginatedScan(storage)
    const watcher = captureTick(ctx, 0)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      storage.set(standbyKey("ses_first", "later"), { slug: "later", address: "ses_first", at: Date.now() })
      storage.set(standbyKey("ses_second", "mine"), { slug: "mine", address: "ses_second", at: Date.now() })
      const before = calls.prompts.length
      watcher.tick()
      await settle(150)
      const wakes = calls.prompts.slice(before).filter((prompt: any) => String(prompt.text).startsWith("goal-loop: it is your merge turn"))
      expect(wakes.map((prompt: any) => prompt.sessionID)).toEqual(["ses_second"])
      expect(storage.has(standbyKey("ses_second", "mine"))).toBe(false)
      expect(storage.has(mergeObligationKey("ses_second", "mine"))).toBe(true)
    } finally {
      watcher.restore()
      stop()
      await dispose?.()
    }
  })

  test("a standby scan torn mid-pagination discards the tick instead of acting on page one", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({ leases: { old: { status: "done" } }, mergeLock: null }))
    const { ctx, calls, storage, stop } = context(directory)
    const doneKey = standbyKey("ses_first", "old")
    ;(ctx.storage as any).scan = async ({ prefix, after }: { prefix: string; after?: string }) => {
      if (prefix === MERGE_OBLIGATION_PREFIX) return { entries: [] }
      if (after) throw new Error("page two down")
      return { entries: [{ key: doneKey, value: storage.get(doneKey) }], next: "cursor-1" }
    }
    const watcher = captureTick(ctx, 0)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      storage.set(doneKey, { slug: "old", address: "ses_first", at: Date.now() })
      watcher.tick()
      await settle(150)
      // Page one alone would retire the done lease's record; the torn scan must keep it.
      expect(storage.has(doneKey)).toBe(true)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      watcher.restore()
      stop()
      await dispose?.()
    }
  })
})
