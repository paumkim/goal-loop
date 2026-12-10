import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveConfig } from "../../src/core/foundation/config.ts"

import { SESSION_REPORT_PREFIX } from "../../src/runtime/session-reports.ts"
import plugin from "../../index.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import { GoalStore, keyFor } from "../../src/runtime/store.ts"
import type { CommitPolicy, Notice } from "../../src/core/foundation/types.ts"
import type { Clock, StoragePort } from "../../src/runtime/ports.ts"

const SID = "ses_1"
const flush = async (ticks = 20) => {
  for (let i = 0; i < ticks; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

// ---------------------------------------------------------------- #10: resume commit is awaited

class MemoryStorage implements StoragePort {
  data = new Map<string, unknown>()
  get = async (key: string) => structuredClone(this.data.get(key))
  set = async (key: string, value: unknown) => void this.data.set(key, structuredClone(value))
  remove = async (key: string) => void this.data.delete(key)
  scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
  })
}

const clock: Clock = { now: () => 1_000_000, setTimeout: () => 1, clearTimeout: () => {} }
const log = { info() {}, warn() {}, error() {} }

function controllerWith(storage: MemoryStorage) {
  const notices: Notice[] = []
  const controller = new GoalController({
    config: resolveConfig({ learning: { enabled: false } }),
    directory: "C:/work/project",
    commit: { required: false, branch: "dev", reason: "test" } satisfies CommitPolicy,
    clock,
    store: new GoalStore(storage, () => {}),
    log,
    newId: (() => { let n = 0; return () => `goal_${++n}` })(),
    session: { prompt: async () => {}, synthetic: async () => {}, usage: async () => undefined, compact: async () => {} },
    estimateContext: async () => undefined,
    evaluator: { evaluate: async () => { throw new Error("no verdict expected") } },
    background: { busy: async () => ({ subagents: 0, shells: 0 }) },
    emitter: { changed: () => {}, notice: (n) => void notices.push(n) },
  })
  return { controller, notices }
}

describe("rubric fixes", () => {
  test("#10 onUserPrompt resolves only after the resume write lands", async () => {
    const storage = new MemoryStorage()
    const { controller } = controllerWith(storage)
    await controller.command({ sessionID: SID, text: "the parser is correct", delivery: "steer" })
    controller.onExecutionStarted(SID)
    controller.onExecutionInterrupted(SID, "user")
    await flush()
    expect(controller.get(SID)?.status).toBe("paused")
    expect((storage.data.get(keyFor(SID)) as { status: string }).status).toBe("paused")

    // Gate the next save so the commit promise cannot resolve before the resume is durable.
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const originalSet = storage.set
    let saved = false
    storage.set = async (key, value) => {
      await gate
      await originalSet(key, value)
      saved = true
    }

    let finished = false
    const resuming = controller.onUserPrompt(SID).then(() => { finished = true })
    await flush()
    // In-memory resume is immediate, but the awaited commit keeps the method pending.
    expect(controller.get(SID)?.status).toBe("active")
    expect(finished).toBe(false)
    expect(saved).toBe(false)

    release!()
    await resuming
    expect(finished).toBe(true)
    expect(saved).toBe(true)
    // A crash after onUserPrompt resolves cannot restore the pre-resume state.
    expect((storage.data.get(keyFor(SID)) as { status: string }).status).toBe("active")
  })
})

// ------------------------------------------------- plugin-level helpers for #12 and #13

function pluginContext(directory: string, events: unknown[] = []) {
  const calls = { prompts: [] as any[], tools: [] as any[], commands: [] as any[] }
  const hooks: Record<string, (event: any) => any> = {}
  const storage = new Map<string, unknown>()
  const reportSaves = { count: 0 }
  const ctx = {
    options: {},
    location: { directory },
    agent: { transform: async (fn: (editor: any) => void) => fn({ update: () => {} }) },
    session: {
      prompt: async (input: any) => void calls.prompts.push(input),
      synthetic: async (input: any) => void calls.prompts.push(input),
      get: async (input: any) => ({ id: input?.sessionID ?? SID, parentID: undefined, tokens: {} }),
      context: async () => [{ type: "assistant", content: [{ type: "text", text: "a worker report" }] }],
      compact: async () => {},
      hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb),
    },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    command: { transform: async (fn: (editor: any) => void) => fn({ add: (c: any) => void calls.commands.push(c) }) },
    tool: {
      transform: async (fn: (editor: any) => void) => fn({
        add: (t: any) => void calls.tools.push(t), update: () => {}, remove: () => {}, list: () => calls.tools, namespace: () => {},
      }),
      hook: async () => {},
    },
    storage: {
      get: async (key: string) => structuredClone(storage.get(key)),
      set: async (key: string, value: unknown) => {
        if (key.startsWith(SESSION_REPORT_PREFIX)) reportSaves.count++
        storage.set(key, structuredClone(value))
      },
      remove: async (key: string) => void storage.delete(key),
      scan: async ({ prefix }: { prefix: string }) => ({
        entries: [...storage].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
      }),
    },
    event: {
      subscribe: async function* () {
        for (const event of events) {
          yield event
          await new Promise<void>((resolve) => setImmediate(resolve))
        }
        // Keep the pump alive so late storage writes are not masked by its backoff sleep.
        await new Promise<void>(() => {})
      },
    },
  }
  return { ctx, calls, hooks, storage, reportSaves }
}

const toolContext = (sessionID: string) => ({
  sessionID, agent: "goal-loop", messageID: "msg", id: "call", signal: new AbortController().signal, progress: async () => {},
})

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function tempGitRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-rubric-"))
  scratchDirs.push(dir)
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  mkdirSync(join(dir, "packages/coordinator/bin"), { recursive: true })
  writeFileSync(join(dir, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
  mkdirSync(join(dir, ".goal-loop/coordinator"), { recursive: true })
  return dir
}

describe("rubric plugin fixes", () => {
  test("#13 a new turn captures a report even inside the old 5s wall-clock window", async () => {
    const events = [
      { id: "turn-1", type: "session.execution.succeeded", data: { sessionID: SID } },
      { id: "turn-2", type: "session.execution.succeeded", data: { sessionID: SID } },
      { id: "turn-2", type: "session.execution.succeeded", data: { sessionID: SID } }, // replay of turn 2
    ]
    const reportsDir = mkdtempSync(join(tmpdir(), "goal-rubric-reports-"))
    scratchDirs.push(reportsDir)
    const { ctx, reportSaves } = pluginContext(reportsDir, events)
    const dispose = await (plugin as any).setup(ctx)
    try {
      await flush(50)
      // Two distinct turns save two reports; the replayed terminal event is ignored.
      expect(reportSaves.count).toBe(2)
    } finally {
      await dispose?.()
    }
  })

  test("#12 a restore scan that sees a just-parked record does not count it twice", async () => {
    const directory = tempGitRepo()
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    const leases = { "lease-a": { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" } }
    writeFileSync(statePath, JSON.stringify({ leases, mergeLock: { holder: "other" } }))

    const realSetInterval = globalThis.setInterval
    let tick: (() => void) | undefined
    // Only the standby watcher's 2s tick; later intervals (the 5s work-loop watcher) must not hijack it.
    ;(globalThis as any).setInterval = (fn: () => void, ms?: number) => { if (ms === 2_000) tick = fn; return { unref() {} } }

    const { ctx, calls, storage } = pluginContext(directory)
    // Defer only the initial standby restore scan so a park can land before it reads storage.
    let releaseScan: (() => void) | undefined
    let firstScan = true
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => {
      const entries = () => [...storage]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value: structuredClone(value) }))
      if (prefix === "goal/standby/v1/" && firstScan) {
        firstScan = false
        await new Promise<void>((resolve) => { releaseScan = resolve })
      }
      return { entries: entries() }
    }

    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      globalThis.setInterval = realSetInterval

      // Seed a standby record directly in test storage while the restore scan is still pending.
      storage.set("goal/standby/v1/ses_1/lease-a", { slug: "lease-a", address: SID, at: Date.now() })
      releaseScan!()
      await flush()

      const read = calls.tools.find((t: any) => t.name === "goal_msg_read")
      const send = calls.tools.find((t: any) => t.name === "goal_msg_send")
      const wakeDelivery = async (): Promise<string | undefined> => {
        await read.execute({}, toolContext(SID))
        const before = calls.prompts.length
        await send.execute({ to: SID, text: "probe" }, toolContext("ses_other"))
        return calls.prompts.slice(before).find((p: any) => String(p.text).includes("probe"))?.delivery
      }
      // Every real message wake steers into the running turn, regardless of standby activity.
      expect(await wakeDelivery()).toBe("steer")

      // Retire the single record. If the restore scan had double-counted it, one release would leave
      // a standby record behind; the storage check below pins that exactly one record was restored.
      writeFileSync(statePath, JSON.stringify({ leases: { "lease-a": { status: "done" } }, mergeLock: null }))
      tick!()
      await flush(40)
      expect(storage.has("goal/standby/v1/ses_1/lease-a")).toBe(false)
      expect(await wakeDelivery()).toBe("steer")
    } finally {
      globalThis.setInterval = realSetInterval
      await dispose?.()
    }
  })
})
