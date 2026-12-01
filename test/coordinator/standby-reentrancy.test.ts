/** Two 2s standby ticks overlapping on slow storage must produce exactly one merge-turn wake. */
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { mergeObligationKey, standbyKey, STANDBY_PREFIX } from "../../src/core/coordinator/coordinator-wait.ts"

function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-standby-reentry-"))
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  mkdirSync(join(dir, "packages/coordinator/bin"), { recursive: true })
  writeFileSync(join(dir, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
  return dir
}

const toolContext = (sessionID: string) => ({
  sessionID,
  agent: "goal-loop",
  messageID: "msg_reentry",
  id: "call_reentry",
  signal: new AbortController().signal,
  progress: async () => {},
})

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
  ;(globalThis as any).setInterval = (fn: () => void) => {
    tick = fn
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

describe("standby watcher tick reentrancy", () => {
  test("an overlapping tick does not double-wake one merge turn", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".term/coordinator"), { recursive: true })
    const statePath = join(directory, ".term/coordinator/state.json")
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
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      expect(String((await standby.execute({ slug: "mine" }, toolContext("ses_worker"))).content)).toContain("Standby registered")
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
      expect(storage.get("goal/msg/v1/ses_worker")).toHaveLength(1)
      expect((storage.get("goal/msg/v1/ses_worker") as any[])[0].text).toContain("it is your merge turn for lease mine")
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
    mkdirSync(join(directory, ".term/coordinator"), { recursive: true })
    const statePath = join(directory, ".term/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({ leases: { mine: { status: "submitted" } }, mergeLock: null }))
    const { ctx, calls, storage, stop } = context(directory)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      const result = await standby.execute({ slug: "mine" }, toolContext("not-a-real-session"))
      expect(String(result.content)).toContain("Standby unavailable")
      expect([...storage.keys()].some((key) => key.startsWith(STANDBY_PREFIX))).toBe(false)
      expect([...storage.keys()].some((key) => key.startsWith("goal/merge-obligation/"))).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      stop()
      await dispose?.()
    }
  })

  test("an invalid parent alias cannot retarget a real ses merge-turn wake", async () => {
    const directory = repository()
    mkdirSync(join(directory, ".term/coordinator"), { recursive: true })
    const statePath = join(directory, ".term/coordinator/state.json")
    writeFileSync(statePath, JSON.stringify({
      leases: {
        ahead: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
        mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
      },
      mergeLock: null,
    }))
    const { ctx, calls, storage, stop } = context(directory)
    ;(ctx.session as any).get = async (input: any) => ({ id: input?.sessionID ?? "ses_worker", parentID: "not-a-parent", tokens: {} })
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      expect(String((await standby.execute({ slug: "mine" }, toolContext("ses_worker"))).content)).toContain("Standby registered")
      expect(storage.get(standbyKey("ses_worker", "mine"))).toMatchObject({ address: "ses_worker" })
      expect([...storage.keys()].some((key) => key.includes("not-a-parent"))).toBe(false)
    } finally {
      stop()
      await dispose?.()
    }
  })
})
