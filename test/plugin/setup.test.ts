import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { mergeObligationKey, STANDBY_PREFIX, standbyKey } from "../../src/core/coordinator/coordinator-wait.ts"
import { mergeTurnWakeText } from "../../src/core/coordinator/coordinator-wait.ts"
import { isMessageWake, repository, coordinatorRepository, coordinatorWorktree, standbyToolContext, captureStandbyTick, settle, context, cleanupRepositories } from "./helpers"
/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
afterAll(cleanupRepositories)
import { createRpcWiring, createSessionPorts } from "../../src/plugin/host-adapters.ts"
import { registerToolHooks } from "../../src/plugin/hooks/index.ts"
import { GoalRpc } from "../../src/runtime/rpc.ts"

/** Capture the work-loop watcher's 5s tick so a test can drive it without waiting. */
function captureWorkTick(): { tick: () => void; restore: () => void } {
  const real = globalThis.setInterval
  let tick: (() => void) | undefined
  ;(globalThis as any).setInterval = (fn: () => void, ms?: number) => {
    if (ms === 5_000) tick = fn
    return { unref() {} }
  }
  return {
    tick: () => tick!(),
    restore: () => {
      globalThis.setInterval = real
    },
  }
}

describe("plugin setup", () => {
  test("setup generates the private forward usage HTML report", async () => {
    const directory = repository()
    execFileSync("git", ["init", "-q", directory])
    const { ctx } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(existsSync(join(directory, ".goal-loop", "usage", "report.html"))).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("a fresh coordinator repository injects the coordinator flow on the first request", async () => {
    // First-run bootstrap creates .goal-loop/coordinator, so a fresh coordinator repo is coordinator-detected.
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(existsSync(join(directory, ".goal-loop/coordinator/config.json"))).toBe(true)
      expect(existsSync(join(directory, ".goal-loop/coordinator/state.json"))).toBe(true)
      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      const directive = contextEvent.system.map((entry: any) => entry.text).join("\n")
      // The standing activation rule carries the coordinator flow on every worker request, no goal needed.
      expect(directive).toContain("Coordinator repo")
      expect(directive).toContain("wt/<slug>")
    } finally {
      await dispose?.()
    }
  })

  test("a direct repository injects the commit rule naming the target branch", async () => {
    // requireCommit/commitBranch survive the goal-runtime removal: a plain git repo gets the
    // commit rule itself, not the coordinator flow.
    const directory = repository()
    const { ctx, hooks } = context(directory, { coordinator: false })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      const directive = contextEvent.system.map((entry: any) => entry.text).join("\n")
      expect(directive).toContain("Commit rule: the working directory is a git repository")
      expect(directive).toContain("`dev`")
      expect(directive).not.toContain("Coordinator repo")
    } finally {
      await dispose?.()
    }
  })

  test("requireCommit: false injects no commit rule in a direct repository", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory, { coordinator: false, requireCommit: false })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      const directive = contextEvent.system.map((entry: any) => entry.text).join("\n")
      expect(directive).not.toContain("Commit rule")
    } finally {
      await dispose?.()
    }
  })

  test("the work-status RPC answers null when unarmed and the live snapshot when armed", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // The RPC handler reads the late-bound watcher: before any arm it must answer a proved null.
      const handlers = calls.rpc!.handlers
      expect(await handlers.work({ sessionID: "ses_1" })).toEqual({ work: null })

      await hooks.prompt!({ sessionID: "ses_1", prompt: { text: "work" } } as any)
      const { work } = await handlers.work({ sessionID: "ses_1" })
      expect(work).toMatchObject({ armed: true, reportSeen: false })
      expect(typeof work.armedAtMs).toBe("number")
    } finally {
      await dispose?.()
    }
  })

  test("the stop RPC disarms the session and cleans its handoff note and legacy automation", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, hooks } = context(directory)
    ;(ctx.session as any).get = async (input: any) => ({ id: input.sessionID, tokens: {}, location: { directory } })
    const automations = [
      { id: "auto_work", name: "Work Loop", sessionID: "ses_1" },
      { id: "auto_keep", name: "Nightly", sessionID: "ses_1" },
    ]
    const deleted: string[] = []
    ;(ctx as any).experimental = {
      automation: {
        list: async (input: any) => automations.filter((automation) => automation.sessionID === input?.sessionID),
        delete: async (input: any) => void deleted.push(input.automationID),
      },
    }
    const handoff = join(directory, ".goal-loop", "handoff-ses_1.md")
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Setup scaffolds .goal-loop; the note is a leftover the stop must clean.
      writeFileSync(handoff, "carry this forward\n")
      const handlers = calls.rpc!.handlers
      // Nothing armed yet: the stop is honest about it but still cleans leftovers.
      expect(await handlers.stop({ sessionID: "ses_2" })).toEqual({ stopped: false })
      await hooks.prompt!({ sessionID: "ses_1", prompt: { text: "work" } } as any)
      expect((await handlers.work({ sessionID: "ses_1" })).work.armed).toBe(true)
      expect(await handlers.stop({ sessionID: "ses_1" })).toEqual({ stopped: true })
      // The watcher is disarmed synchronously, before the toast could claim it.
      expect((await handlers.work({ sessionID: "ses_1" })).work).toBeNull()
      expect(deleted).toEqual(["auto_work"])
      expect(existsSync(handoff)).toBe(false)
    } finally {
      await dispose?.()
    }
  })

  test("the work-status RPC surfaces the idle probe's blocker and drops it once the probe clears", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, hooks, storage } = context(directory)
    // The real storage scan pages the armed record back; the default stub proves absence, which
    // would deliberately disarm the session on the next tick.
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    })
    const ticker = captureWorkTick()
    const dispose = await (plugin as any).setup(ctx)
    try {
      await hooks.prompt!({ sessionID: "ses_1", prompt: { text: "work" } } as any)
      const realGet = ctx.session.get
      // A failing host read is a probe error: the probe notes it for the snapshot, then the tick fails closed.
      ;(ctx.session as any).get = async () => {
        throw new Error("host read failed")
      }
      ticker.tick()
      await settle(5)
      expect((await calls.rpc!.handlers.work({ sessionID: "ses_1" })).work.blocker).toBe("probe-error")

      ;(ctx.session as any).get = realGet
      ticker.tick()
      await settle(5)
      expect((await calls.rpc!.handlers.work({ sessionID: "ses_1" })).work.blocker).toBeUndefined()
    } finally {
      ticker.restore()
      await dispose?.()
    }
  })

  test("a present handoff note reaches the work recap as pending", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    // The note is resolved against the session's own project directory.
    ;(ctx.session as any).get = async (input: any) => ({ id: input.sessionID, tokens: {}, location: { directory } })
    const dispose = await (plugin as any).setup(ctx)
    try {
      writeFileSync(join(directory, ".goal-loop", "handoff-ses_1.md"), "carry this forward\n")
      const event: any = { sessionID: "ses_1", prompt: { text: "work" } }
      await hooks.prompt!(event)
      expect(event.prompt.text).toContain("HANDOFF: pending")
    } finally {
      await dispose?.()
    }
  })

  test("an idle minute wakes the armed session through the setup-built cold reset", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, hooks, storage } = context(directory)
    // Real paging over the fake store: setup's hydrate proves absence from one clean scan, and
    // the wake claim write must land where the next hydrate can read it.
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    })
    // A session in a fixed directory that is not host-busy: the only blocker left is the idle clock.
    ;(ctx.session as any).get = async (input: any) => ({ id: input.sessionID, tokens: {}, location: { directory } })
    const ticker = captureWorkTick()
    const realNow = Date.now
    let now = 1_000_000_000
    Date.now = () => now
    const dispose = await (plugin as any).setup(ctx)
    try {
      await hooks.prompt!({ sessionID: "ses_1", prompt: { text: "work" } } as any)
      ticker.tick()
      await settle(10)
      // While the idle minute is still running nothing is sent: a wake is owed, not yet sent.
      expect(calls.compacts).toEqual([])
      expect(calls.prompts).toEqual([])

      now += 60_000
      ticker.tick()
      await settle(10)
      // The wake resets cold plugin-side (one host compaction) and only then sends the wake text.
      expect(calls.compacts).toEqual(["ses_1"])
      expect(calls.prompts).toHaveLength(1)
      expect(calls.prompts[0]).toMatchObject({ sessionID: "ses_1", delivery: "steer", resume: true })
      expect(calls.prompts[0].text).toContain("just reset cold")
      expect(calls.prompts[0].text).toContain("BELT 1/")
      // The recap handed to the reset is the same bounded one the wake carries.
      const checkpoint: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(checkpoint)
      expect(checkpoint.result.summary).toContain("BELT 1/")
      // The mark is one-shot, as on every reset path.
      const second: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(second)
      expect(second.result).toBeUndefined()
    } finally {
      Date.now = realNow
      ticker.restore()
      await dispose?.()
    }
  })

  test("a failed setup-built cold reset drops its replay mark, and the retry re-marks it", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, hooks, storage } = context(directory)
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    })
    ;(ctx.session as any).get = async (input: any) => ({ id: input.sessionID, tokens: {}, location: { directory } })
    const ticker = captureWorkTick()
    const realNow = Date.now
    let now = 1_000_000_000
    Date.now = () => now
    let failCompact = true
    const realCompact = (ctx.session as any).compact
    let compactAttempts = 0
    ;(ctx.session as any).compact = async (input: any) => {
      compactAttempts++
      if (failCompact) throw new Error("compact failed")
      return realCompact(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      await hooks.prompt!({ sessionID: "ses_1", prompt: { text: "work" } } as any)
      ticker.tick()
      await settle(10)
      now += 60_000
      ticker.tick()
      await settle(10)
      // The reset threw: the wake is not sent and its mark must not survive to recap an unrelated compaction.
      expect(calls.prompts).toEqual([])
      const orphan: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(orphan)
      expect(compactAttempts).toBe(1)
      expect(orphan.result).toBeUndefined()
      // A healthy host retries on the next tick: compact, send, and the fresh mark is applied once.
      failCompact = false
      now += 60_000
      ticker.tick()
      await settle(50)
      expect(calls.compacts).toEqual(["ses_1"])
      expect(calls.prompts).toHaveLength(1)
      const applied: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(applied)
      expect(applied.result.summary).toContain("BELT 1/")
    } finally {
      Date.now = realNow
      ticker.restore()
      await dispose?.()
    }
  })

  test("a failed startup scaffold warns and leaves the plugin usable", async () => {
    const directory = repository()
    const goalDir = join(directory, ".goal-loop")
    mkdirSync(goalDir, { recursive: true })
    // A read-only .goal-loop makes the scaffold's writes fail; setup must warn and continue.
    chmodSync(goalDir, 0o555)
    const { ctx, hooks, calls } = context(directory)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      // The failed scaffold is caught: the rest of the plugin still registers and serves.
      expect(calls.tools.length).toBeGreaterThan(0)
      expect(calls.commands.length).toBeGreaterThan(0)
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(event)
    } finally {
      chmodSync(goalDir, 0o755)
      await dispose?.()
    }
  })

  test("a second setup in the same project reuses the scaffold instead of duplicating it", async () => {
    const directory = coordinatorRepository()
    const first = await (plugin as any).setup(context(directory).ctx)
    await first?.()
    const before = readdirSync(join(directory, ".goal-loop")).sort()
    const second = await (plugin as any).setup(context(directory).ctx)
    try {
      expect(readdirSync(join(directory, ".goal-loop")).sort()).toEqual(before)
    } finally {
      await second?.()
    }
  })

  test("a completed coordinator submit does not create standby records", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const hook = hooks["tool:execute.after"]!
      const settle = async () => {
        for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      const standbyKeys = () => [...storage.keys()].filter((key) => key.startsWith(STANDBY_PREFIX))
      expect(typeof hook).toBe("function")
      hook({ tool: "shell", sessionID: "ses_1", status: "completed", result: { output: "submitted wt/my-slug\n" } })
      await settle()
      // Submitting no longer parks the worker: no standby record appears and no merge wake is scheduled.
      expect(storage.has(standbyKey("ses_1", "my-slug"))).toBe(false)
      expect(standbyKeys()).toEqual([])
      expect(calls.prompts.some((p: any) => String(p.text).startsWith("goal-loop: it is your merge turn"))).toBe(false)
      // A failed submit and a shell result that merely mentions submit must not create records either.
      hook({ tool: "shell", sessionID: "ses_1", status: "error", error: "boom" })
      hook({ tool: "shell", sessionID: "ses_1", status: "completed", result: { output: "how to submit wt/other" } })
      await settle()
      expect(standbyKeys()).toEqual([])
      expect(storage.has(standbyKey("ses_1", "other"))).toBe(false)
    } finally {
      await dispose?.()
    }
  })

  test("a completed coordinator claim registers the session without a manual identify call", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    const realSpawn = Bun.spawn
    const calls: string[][] = []
    // The plugin resolves the installed coordinator binary; intercept the process boundary so the
    // integration test pins that the hook drives the coordinator's own locked identify command.
    ;(Bun as any).spawn = (argv: string[]) => {
      calls.push(argv.map(String))
      return { exited: Promise.resolve(0) }
    }
    try {
      const hook = hooks["tool:execute.after"]!
      const settle = async () => {
        for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10))
      }
      hook({ tool: "bash", sessionID: "ses_auto", status: "completed", result: { output: "claimed wt/auto worktree worktree/wt-auto\n" } })
      await settle()
      expect(calls).toHaveLength(1)
      expect(calls[0]!.slice(1)).toEqual(["identify", "ses_auto", "--slug", "auto"])
      // A failed claim and a shell result that merely mentions a claim must not register anyone.
      hook({ tool: "bash", sessionID: "ses_auto", status: "error", error: "boom" })
      hook({ tool: "bash", sessionID: "ses_auto", status: "completed", result: { output: "how to claim wt/other later" } })
      await settle()
      expect(calls).toHaveLength(1)
    } finally {
      ;(Bun as any).spawn = realSpawn
      await dispose?.()
    }
  })

  test("a failed auto-identify is a warning, never a session error", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    const realSpawn = Bun.spawn
    const realWarn = console.warn
    const warnings: string[] = []
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "))
    }
    try {
      const hook = hooks["tool:execute.after"]!
      const settle = async () => {
        for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10))
      }
      // A non-zero identify exit is logged with its code; the claim itself already succeeded.
      ;(Bun as any).spawn = () => ({ exited: Promise.resolve(3) })
      hook({ tool: "bash", sessionID: "ses_auto", status: "completed", result: { output: "claimed wt/auto worktree worktree/wt-auto\n" } })
      await settle()
      expect(warnings.some((line) => line.includes("coordinator auto-identify failed") && line.includes('"code":3'))).toBe(true)
      // A spawn that throws (binary vanished) is caught: the fire-and-forget hook must never reject.
      ;(Bun as any).spawn = () => {
        throw new Error("spawn unavailable")
      }
      hook({ tool: "bash", sessionID: "ses_auto", status: "completed", result: { output: "claimed wt/auto worktree worktree/wt-auto\n" } })
      await settle()
      expect(warnings.some((line) => line.includes("coordinator auto-identify failed") && line.includes("spawn unavailable"))).toBe(true)
    } finally {
      ;(Bun as any).spawn = realSpawn
      console.warn = realWarn
      await dispose?.()
    }
  })

  test("auto-identify is skipped with a warning when the claiming directory has no coordinator binary", async () => {
    const { ctx, hooks } = context(coordinatorRepository())
    const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
    await registerToolHooks({
      ctx: ctx as any,
      log: { warn: (message: string, fields?: Record<string, unknown>) => void warnings.push({ message, fields }), info() {}, error() {}, debug() {} } as any,
      agentIdFor: async (sessionID: string) => sessionID,
      coordinatorBinFor: () => undefined,
    })
    hooks["tool:execute.after"]!({ tool: "bash", sessionID: "ses_auto", status: "completed", result: { output: "claimed wt/auto worktree worktree/wt-auto\n" } })
    for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.message).toContain("no coordinator binary")
    expect(warnings[0]!.fields).toMatchObject({ sessionID: "ses_auto", slug: "auto" })
  })

  test("a lease that is already the merge head parks nothing and sends no merge wake", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, storage } = context(directory)
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // The lease is the FIFO head with no merge lock: no other lease is ahead, so no standby record is created.
      writeFileSync(
        statePath,
        JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" } }, mergeLock: null }),
      )
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      expect(storage.has(standbyKey("ses_1", "mine"))).toBe(false)
      // No session is registered on the lease and nothing is parked, so no merge-turn wake is scheduled.
      expect(calls.prompts.slice(before).some((p: any) => String(p.text).startsWith("goal-loop: it is your merge turn"))).toBe(false)
      expect(calls.prompts.slice(before).filter((p: any) => isMessageWake(p))).toHaveLength(0)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("standby watching is unavailable in probe mode; seeded records are left untouched and no wake is sent", async () => {
    const previous = process.env.GOAL_LOOP_PROBE
    process.env.GOAL_LOOP_PROBE = "1"
    try {
      const directory = coordinatorRepository()
      const { ctx, calls, storage } = context(directory)
      const watcher = captureStandbyTick(ctx, storage)
      let dispose: (() => Promise<void>) | undefined
      try {
        dispose = await (plugin as any).setup(ctx)
        watcher.restore()
        // Probe boot seeds no scaffold, so the seeded state file's directory is the test's to make.
        mkdirSync(join(directory, ".goal-loop/coordinator"), { recursive: true })
        writeFileSync(
          join(directory, ".goal-loop/coordinator/state.json"),
          JSON.stringify({
            leases: {
              ahead: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
              mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
            },
            mergeLock: null,
          }),
        )
        // Probe mode runs the watcher read-only: even a seeded standby record cannot park or wake anyone.
        storage.set(standbyKey("ses_1", "mine"), { slug: "mine", address: "ses_1", at: Date.now() })
        // Let `ahead` land so `mine` would be at its merge turn if the watcher were running.
        writeFileSync(
          join(directory, ".goal-loop/coordinator/state.json"),
          JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" } }, mergeLock: null }),
        )
        const before = calls.prompts.length
        watcher.tick()
        await settle()
        expect(calls.prompts.length).toBe(before)
        expect(storage.has(standbyKey("ses_1", "mine"))).toBe(true)
        expect(storage.get(standbyKey("ses_1", "mine"))).toMatchObject({ slug: "mine", address: "ses_1" })
        expect([...storage.keys()].some((key) => key.startsWith("goal/msg/"))).toBe(false)
      } finally {
        watcher.restore()
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_PROBE
      else process.env.GOAL_LOOP_PROBE = previous
    }
  })

  test("probe mode boots without seeding the startup scaffold", async () => {
    const previous = process.env.GOAL_LOOP_PROBE
    process.env.GOAL_LOOP_PROBE = "1"
    try {
      const directory = mkdtempSync(join(tmpdir(), "goal-probe-scaffold-"))
      scratchDirs.push(directory)
      const { ctx } = context(directory)
      const dispose = await (plugin as any).setup(ctx)
      try {
        // Read-only means no writes at all: a probe in a fresh folder leaves it exactly as found.
        expect(existsSync(join(directory, ".goal-loop"))).toBe(false)
      } finally {
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_PROBE
      else process.env.GOAL_LOOP_PROBE = previous
    }
  })

  test("a garbage GOAL_LOOP_PROBE value warns, leaves a trace, and keeps probe mode off", async () => {
    const previous = process.env.GOAL_LOOP_PROBE
    process.env.GOAL_LOOP_PROBE = "garbage"
    const originalWarn = console.warn
    const warnings: string[] = []
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "))
    }
    try {
      const directory = coordinatorRepository()
      const { ctx } = context(directory)
      const dispose = await (plugin as any).setup(ctx)
      try {
        expect(warnings.some((line) => line.includes("GOAL_LOOP_PROBE") && line.includes("unrecognized"))).toBe(true)
        // Garbage falls back to off (preserved behavior), so the probe-on warning never fires.
        expect(warnings.some((line) => line.includes("probe mode: goal storage is read-only"))).toBe(false)
      } finally {
        await dispose?.()
      }
    } finally {
      console.warn = originalWarn
      if (previous === undefined) delete process.env.GOAL_LOOP_PROBE
      else process.env.GOAL_LOOP_PROBE = previous
    }
  })

  test("the heartbeat wakes only the head lease and keeps a session parked on its other lease", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, storage } = context(directory)
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    // The watcher is a 2s interval; capture its callback so the test drives one tick deterministically.
    const realSetInterval = globalThis.setInterval
    let tick: (() => void) | undefined
    ;(globalThis as any).setInterval = (fn: () => void, ms?: number) => {
      // Only the standby watcher's 2s tick; later intervals (the 5s work-loop watcher) must not hijack it.
      if (ms === 2_000) tick = fn
      return { unref() {} }
    }
    let dispose: (() => Promise<void>) | undefined
    try {
      ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
        entries: [...storage.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, value]) => ({ key, value })),
      })
      dispose = await (plugin as any).setup(ctx)
      globalThis.setInterval = realSetInterval
      expect(typeof tick).toBe("function")

      const leases = {
        "lease-a": { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
        "lease-b": { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
      }
      // A held lock makes both leases need standby, including the head.
      writeFileSync(statePath, JSON.stringify({ leases, mergeLock: { holder: "other" } }))
      const toolContext = (sessionID: string) => ({
        sessionID,
        agent: "goal-loop",
        messageID: "msg_standby",
        id: "call_standby",
        signal: new AbortController().signal,
        progress: async () => {},
      })
      // Seed standby records directly in test storage: one session parked on two leases.
      storage.set(standbyKey("ses_1", "lease-a"), { slug: "lease-a", address: "ses_1", at: Date.now() })
      storage.set(standbyKey("ses_1", "lease-b"), { slug: "lease-b", address: "ses_1", at: Date.now() })
      expect(storage.has(standbyKey("ses_1", "lease-a"))).toBe(true)
      expect(storage.has(standbyKey("ses_1", "lease-b"))).toBe(true)

      const settle = async () => {
        for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      // Every message wake steers into the running turn, even while a standby record keeps the session
      // counted as busy work. Delivery no longer waits for the turn to end.
      const wakeDelivery = async (): Promise<string | undefined> => {
        await read.execute({}, toolContext("ses_1"))
        const before = calls.prompts.length
        await send.execute({ to: "ses_1", text: "probe" }, toolContext("ses_other"))
        return calls.prompts.slice(before).find((p: any) => isMessageWake(p))?.delivery
      }
      expect(await wakeDelivery()).toBe("steer")

      // With the lock clear, only the head lease has its merge turn.
      writeFileSync(statePath, JSON.stringify({ leases, mergeLock: null }))
      const before = calls.prompts.length
      tick!()
      await settle()
      const wakes = calls.prompts.slice(before)
      expect(wakes).toHaveLength(1)
      expect(wakes[0].sessionID).toBe("ses_1")
      expect(wakes[0].delivery).toBe("steer")
      const bin = /Run `(.+?) merge-next --wait --target lease-a`/.exec(wakes[0].text)?.[1]
      expect(wakes[0].text).toBe(mergeTurnWakeText("lease-a", bin, directory))
      expect(wakes[0].text).toContain(`from the main repo at \`${directory}\``)
      expect(wakes[0].text).toContain("Merge now — no pre-checks")
      expect(wakes[0].text).toContain("as your first and only action")
      expect(storage.has(standbyKey("ses_1", "lease-a"))).toBe(false)
      expect(storage.has(standbyKey("ses_1", "lease-b"))).toBe(true)
      expect(await wakeDelivery()).toBe("steer")

      // Retire the remaining record: the session stops counting as standby work only on the last removal.
      writeFileSync(statePath, JSON.stringify({ leases: { ...leases, "lease-b": { status: "done" } }, mergeLock: null }))
      tick!()
      await settle()
      expect(storage.has(standbyKey("ses_1", "lease-b"))).toBe(false)
      expect(await wakeDelivery()).toBe("steer")
    } finally {
      globalThis.setInterval = realSetInterval
      await dispose?.()
    }
  })

  test("an explicit merge-owner transfer retires the old session's records and wakes the owner", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, storage } = context(directory)
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // ses_new took the lease over through `identify --transfer`; the old session's records remain.
      writeFileSync(
        statePath,
        JSON.stringify({
          leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:00:00Z", session: "ses_old", mergeOwner: "ses_new" } },
          mergeLock: null,
        }),
      )
      storage.set(standbyKey("ses_old", "mine"), { slug: "mine", address: "ses_old", at: Date.now() })
      storage.set(mergeObligationKey("ses_old", "mine"), { slug: "mine", address: "ses_old", at: Date.now(), notifiedAt: 0 })
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      // The superseded session is never nudged again; its records are retired and the same
      // merge turn is re-routed to the explicit owner.
      const wakes = calls.prompts.slice(before)
      expect(wakes.map((wake: any) => wake.sessionID)).toEqual(["ses_new"])
      expect(storage.has(standbyKey("ses_old", "mine"))).toBe(false)
      expect(storage.has(mergeObligationKey("ses_old", "mine"))).toBe(false)
      expect(storage.has(mergeObligationKey("ses_new", "mine"))).toBe(true)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("an unusable merge owner falls back to the old session's wake instead of silencing it", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, storage } = context(directory)
    const statePath = join(directory, ".goal-loop/coordinator/state.json")
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // A stale/malformed owner is not an address: keep the previous reminder behavior (visible over silent).
      writeFileSync(
        statePath,
        JSON.stringify({
          leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:00:00Z", session: "ses_old", mergeOwner: "build" } },
          mergeLock: null,
        }),
      )
      storage.set(standbyKey("ses_old", "mine"), { slug: "mine", address: "ses_old", at: Date.now() })
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      const wakes = calls.prompts.slice(before)
      expect(wakes.map((wake: any) => wake.sessionID)).toEqual(["ses_old"])
      expect(storage.has(standbyKey("ses_old", "mine"))).toBe(false)
      expect(storage.has(mergeObligationKey("ses_old", "mine"))).toBe(true)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a worktree session sees the main checkout's live coordinator state", async () => {
    const { main, worktree } = coordinatorWorktree()
    // The main checkout is where the CLI writes submitted leases. The worktree's own copy never sees them.
    writeFileSync(
      join(main, ".goal-loop/coordinator/state.json"),
      JSON.stringify({
        leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:50:00Z", session: "ses_worker" } },
        mergeLock: null,
      }),
    )
    // A stale copy inside the worktree must not shadow the main checkout's live state.
    mkdirSync(join(worktree, ".goal-loop/coordinator"), { recursive: true })
    writeFileSync(join(worktree, ".goal-loop/coordinator/state.json"), JSON.stringify({ leases: {}, mergeLock: null }))
    const { ctx, calls, storage } = context(worktree)
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      // The watcher reads the main checkout's live state file, not the stale worktree copy.
      // Before the main-root fix the watcher read a missing/stale state file, parked, and promised a wake
      // that could never come because the watcher read the same dead file on every tick.
      const wakes = calls.prompts.slice(before).filter((p: any) => String(p.text).startsWith("goal-loop: it is your merge turn for lease mine"))
      expect(wakes).toHaveLength(1)
      expect(wakes[0].sessionID).toBe("ses_worker")
      // No standby record is parked; recovery delivers straight from the lease's registered session.
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(false)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a worktree session parked on a queued lease is woken at its merge turn", async () => {
    const { main, worktree } = coordinatorWorktree()
    const statePath = join(main, ".goal-loop/coordinator/state.json")
    const leases = {
      ahead: { status: "submitted", submittedAt: "2026-11-27T10:00:00Z" },
      mine: { status: "submitted", submittedAt: "2026-11-27T10:50:00Z" },
    }
    writeFileSync(statePath, JSON.stringify({ leases, mergeLock: null }))
    const { ctx, calls, storage } = context(worktree)
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // Seed the parked standby record directly in test storage.
      storage.set(standbyKey("ses_worker", "mine"), { slug: "mine", address: "ses_worker", at: Date.now() })
      expect(storage.get(standbyKey("ses_worker", "mine"))).toMatchObject({ slug: "mine", address: "ses_worker" })

      // The earlier lease lands; the parked worker is now the FIFO head in the file the watcher reads.
      writeFileSync(statePath, JSON.stringify({ leases: { mine: leases.mine }, mergeLock: null }))
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      const wakes = calls.prompts.slice(before)
      expect(wakes).toHaveLength(1)
      expect(wakes[0].sessionID).toBe("ses_worker")
      expect(wakes[0].delivery).toBe("steer")
      const bin = /Run `(.+?) merge-next --wait --target mine`/.exec(wakes[0].text)?.[1]
      expect(wakes[0].text).toBe(mergeTurnWakeText("mine", bin, main))
      expect(wakes[0].text).toContain(`from the main repo at \`${main}\``)
      // The repo's own coordinator binary wins over the shared plugin copy.
      expect(bin).toBe(join(main, "packages/coordinator/bin/coordinator"))
      expect(wakes[0].text).toContain("Merge now — no pre-checks")
      expect(wakes[0].text).toContain("as your first and only action")
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(false)

      // The delivered wake's durable mailbox copy is drained after the prompt lands (the prompt text
      // above already carried the directive), so a later read finds no stale merge directive.
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const readText = (await read.execute({}, standbyToolContext("ses_worker"))).content
      expect(readText).toBe("No messages for ses_worker.")
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a standby record for a session in another repo is neither woken nor retired by this repo's watcher", async () => {
    const { main } = coordinatorWorktree()
    const other = repository()
    // This repo has a submitted head lease with the same slug the foreign session is parked on.
    writeFileSync(
      join(main, ".goal-loop/coordinator/state.json"),
      JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:00:00Z" } }, mergeLock: null }),
    )
    const { ctx, calls, storage } = context(main)
    // Standby storage is shared across plugin instances: the foreign session reports the other
    // repo as its directory, so this watcher must leave its records to that repo's own watcher.
    const originalGet = (ctx.session as any).get
    ;(ctx.session as any).get = async (input: any) =>
      input?.sessionID === "ses_foreign" ? { id: "ses_foreign", location: { directory: other } } : originalGet(input)
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      storage.set(standbyKey("ses_foreign", "mine"), { slug: "mine", address: "ses_foreign", at: Date.now() })
      storage.set(standbyKey("ses_foreign", "ghost"), { slug: "ghost", address: "ses_foreign", at: Date.now() })
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      // No wake with this repo's directive lands in the foreign session...
      expect(calls.prompts.slice(before).filter((p: any) => p.sessionID === "ses_foreign")).toHaveLength(0)
      // ...and neither record is retired here: the head-slug record waits for its own watcher,
      // and the absent-slug record is not deleted just because this repo has no such lease.
      expect(storage.has(standbyKey("ses_foreign", "mine"))).toBe(true)
      expect(storage.has(standbyKey("ses_foreign", "ghost"))).toBe(true)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("recovery leaves a registered session in another repo to its own watcher", async () => {
    const { main } = coordinatorWorktree()
    const other = repository()
    writeFileSync(
      join(main, ".goal-loop/coordinator/state.json"),
      JSON.stringify({
        leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:00:00Z", session: "ses_foreign" } },
        mergeLock: null,
      }),
    )
    const { ctx, calls, storage } = context(main)
    const originalGet = (ctx.session as any).get
    ;(ctx.session as any).get = async (input: any) =>
      input?.sessionID === "ses_foreign" ? { id: "ses_foreign", location: { directory: other } } : originalGet(input)
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      const before = calls.prompts.length
      watcher.tick()
      await settle()
      expect(calls.prompts.slice(before).filter((prompt: any) => prompt.sessionID === "ses_foreign")).toHaveLength(0)
      expect(storage.has(mergeObligationKey("ses_foreign", "mine"))).toBe(false)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a refused wake for a parked worker is retried only to the real ses session, not a parent alias", async () => {
    const { main, worktree } = coordinatorWorktree()
    writeFileSync(
      join(main, ".goal-loop/coordinator/state.json"),
      JSON.stringify({
        leases: {
          ahead: { status: "submitted", submittedAt: "2026-11-27T10:00:00Z" },
          mine: { status: "submitted", submittedAt: "2026-11-27T10:50:00Z" },
        },
        mergeLock: null,
      }),
    )
    const { ctx, calls, storage, sessionParents } = context(worktree)
    sessionParents.set("ses_worker", "ses_parent")
    ;(ctx.session as any).prompt = async (input: any) => {
      calls.prompts.push(input)
      if (input.sessionID === "ses_worker") throw new Error("session already ended")
    }
    const watcher = captureStandbyTick(ctx, storage)
    let dispose: (() => Promise<void>) | undefined
    try {
      dispose = await (plugin as any).setup(ctx)
      watcher.restore()
      // Seed the parked standby record directly in test storage; wakes go to the real ses session, not a parent alias.
      storage.set(standbyKey("ses_worker", "mine"), { slug: "mine", address: "ses_worker", at: Date.now() })
      expect(storage.get(standbyKey("ses_worker", "mine"))).toMatchObject({ address: "ses_worker" })

      writeFileSync(
        join(main, ".goal-loop/coordinator/state.json"),
        JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:50:00Z" } }, mergeLock: null }),
      )
      watcher.tick()
      await settle()
      const wakeTexts = calls.prompts.filter((p: any) => p.text.startsWith("goal-loop: it is your merge turn for lease mine"))
      expect(wakeTexts.map((p: any) => p.sessionID)).toEqual(["ses_worker"])
      expect(wakeTexts.some((p: any) => p.sessionID === "ses_parent")).toBe(false)
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a plain git repository receives the full startup scaffold including the coordinator backbone", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Bootstrap seeds the coordinator backbone automatically: a fresh repo must not
      // wait for a marker before agents can claim/merge safely.
      expect(existsSync(join(directory, ".goal-loop/coordinator/config.json"))).toBe(true)
      expect(existsSync(join(directory, ".goal-loop/coordinator/state.json"))).toBe(true)
      expect(existsSync(join(directory, "worktree"))).toBe(true)
      expect(existsSync(join(directory, ".goal-loop"))).toBe(true)
      expect(existsSync(join(directory, "SPEC.md"))).toBe(true)
      expect(existsSync(join(directory, "MAINTAINER.md"))).toBe(true)
      expect(existsSync(join(directory, "docs/README.md"))).toBe(true)
      expect(readFileSync(join(directory, ".gitignore"), "utf8")).toContain(".goal-loop/")
      // The scaffold made this a coordinator repository; the standing rule names the flow.
      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      expect(contextEvent.system.map((entry: any) => entry.text).join("\n")).toContain("Coordinator repo")
    } finally {
      await dispose?.()
    }
  })
  test("bootstrap from a subfolder creates .goal-loop only at the repository root", async () => {
    const root = repository()
    const docs = join(root, "docs")
    mkdirSync(docs, { recursive: true })
    // OpenCode was launched from docs/, so the host reports the subfolder as the location.
    const { ctx, hooks } = context(docs)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Repo root gets the full scaffold including the coordinator backbone.
      expect(existsSync(join(root, ".goal-loop/coordinator/config.json"))).toBe(true)
      expect(existsSync(join(root, ".goal-loop/coordinator/state.json"))).toBe(true)
      expect(existsSync(join(root, ".goal-loop"))).toBe(true)
      expect(existsSync(join(root, "worktree"))).toBe(true)
      // The launch subfolder must never receive its own .goal-loop or worktree/.
      expect(existsSync(join(docs, ".goal-loop"))).toBe(false)
      expect(existsSync(join(docs, "worktree"))).toBe(false)
      expect(existsSync(join(docs, "SPEC.md"))).toBe(false)
      // The commit rule still resolves the coordinator at the repo root, not the subfolder.
      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      expect(contextEvent.system.map((entry: any) => entry.text).join("\n")).toContain("Coordinator repo")
    } finally {
      await dispose?.()
    }
  })
  test("a bare directory is scaffolded into a coordinator repository, not a direct one", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-plain-"))
    scratchDirs.push(directory)
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Bootstrap git-inits the directory and seeds the coordinator backbone, so the standing rule names
      // the coordinator flow instead of the direct-mode commit rule.
      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      const directive = contextEvent.system.map((entry: any) => entry.text).join("\n")
      expect(directive).toContain("Coordinator repo")
      expect(directive).not.toContain("Commit rule: the working directory is a git repository")
    } finally {
      await dispose?.()
    }
  })
})

/**
 * The RPC/emitter wiring is a factory now. The controller, messaging and the commands hold
 * its stable forwarder from setup start, so the one behavior to pin is that forwarder's
 * before/after-register split and the late-bound work status.
 */
describe("createRpcWiring", () => {
  test("the stable emitter drops events until register, then forwards to the RPC surface", async () => {
    const emitted: Array<{ name: string; payload: unknown }> = []
    let registered: { contract: unknown; handlers: unknown } | undefined
    const ctx = {
      rpc: {
        register: async (contract: unknown, handlers: unknown) => {
          registered = { contract, handlers }
          return { events: { emit: async (name: string, payload: unknown) => void emitted.push({ name, payload }) } }
        },
      },
    }
    const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
    const wiring = createRpcWiring({ ctx: ctx as any, log: log as any })
    // Before register(): dropped, never thrown (the commands hold this forwarder from setup start).
    wiring.emitter.notice({ sessionID: "ses_1", kind: "loop", level: "info", title: "t", message: "m" } as any)
    wiring.emitTab("ses_1")
    expect(emitted).toEqual([])

    await wiring.register()
    expect(registered?.contract).toBe(GoalRpc)
    wiring.emitter.notice({ sessionID: "ses_1", kind: "loop", level: "info", title: "t", message: "m" } as any)
    wiring.emitTab("ses_2")
    expect(emitted.map((entry) => entry.name)).toEqual(["notice", "tab"])
    expect(emitted[1]?.payload).toEqual({ sessionID: "ses_2" })
  })

  test("stop before the watcher is wired rejects instead of reporting a false stop", async () => {
    let handlers: any
    const warnings: string[] = []
    const ctx = {
      rpc: {
        register: async (_contract: unknown, registered: unknown) => {
          handlers = registered
          return { events: { emit: async () => {} } }
        },
      },
    }
    const log = { info: () => {}, warn: (message: string) => void warnings.push(message), error: () => {}, debug: () => {} }
    const wiring = createRpcWiring({ ctx: ctx as any, log: log as any })
    await wiring.register()
    // No setWorkStop yet: the RPC must surface the wiring error, never answer `{stopped:false}` as if it stopped.
    await expect(handlers.stop({ sessionID: "ses_1" })).rejects.toThrow("work stop is not wired yet")
    expect(warnings).toContain("goal rpc stop failed")
  })
})

/**
 * The session ports are the only place the host context meets the runtime's narrow port, so
 * the behavior worth pinning is the mapping: missing usage fields read as zero (never NaN),
 * calls forward verbatim, and a failed cold compact drops its replay mark.
 */
describe("createSessionPorts", () => {
  test("usage maps an empty host session to zeros, never NaN", async () => {
    const asked: unknown[] = []
    const ctx = { session: { get: async (input: unknown) => { asked.push(input); return {} } } }
    const ports = createSessionPorts(ctx as any)

    expect(await ports.usage("ses_1")).toEqual({ cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 })
    expect(asked).toEqual([{ sessionID: "ses_1" }])
  })

  test("usage passes through present host fields, including nested cache", async () => {
    const ctx = {
      session: {
        get: async () => ({ cost: 0.25, tokens: { input: 3, output: 4, reasoning: 5, cache: { read: 6, write: 7 } } }),
      },
    }
    const ports = createSessionPorts(ctx as any)

    expect(await ports.usage("ses_1")).toEqual({ cost: 0.25, input: 3, output: 4, reasoning: 5, cacheRead: 6, cacheWrite: 7 })
  })

  test("prompt and synthetic forward their input to the host verbatim", async () => {
    const prompts: unknown[] = []
    const synthetics: unknown[] = []
    const ctx = {
      session: {
        prompt: async (input: unknown) => void prompts.push(input),
        synthetic: async (input: unknown) => void synthetics.push(input),
      },
    }
    const ports = createSessionPorts(ctx as any)
    const prompt = { sessionID: "ses_1", text: "hello", delivery: "queue" as const, files: [{ path: "a.ts" }] }
    const synthetic = { sessionID: "ses_1", text: "compact now", description: "cold", resume: true }

    await ports.prompt(prompt)
    await ports.synthetic(synthetic)

    expect(prompts).toEqual([prompt])
    expect(synthetics).toEqual([synthetic])
  })

  test("compact forwards to the host compaction", async () => {
    const compacts: unknown[] = []
    const ctx = { session: { compact: async (input: unknown) => void compacts.push(input) } }
    const ports = createSessionPorts(ctx as any)

    await ports.compact("ses_1")

    expect(compacts).toEqual([{ sessionID: "ses_1" }])
  })

  test("a failed host compact propagates to the caller", async () => {
    const ctx = { session: { compact: async () => { throw new Error("host refused") } } }
    const ports = createSessionPorts(ctx as any)

    await expect(ports.compact("ses_1")).rejects.toThrow("host refused")
  })
})

describe("startup failure paths", () => {
  /** Run `fn` with console.warn captured; every warning line is returned as one string. */
  async function captureWarnings(fn: () => Promise<void>): Promise<string[]> {
    const warnings: string[] = []
    const original = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "))
    }
    try {
      await fn()
    } finally {
      console.warn = original
    }
    return warnings
  }

  test("a repository without sh on PATH warns that jq is unavailable instead of guessing", async () => {
    const directory = coordinatorRepository()
    const { ctx } = context(directory)
    const savedPath = process.env.PATH
    try {
      // No sh to spawn: hasJq cannot answer, so the coordinator-state warning must still fire.
      process.env.PATH = "/nonexistent-goal-loop-jq-test"
      const warnings = await captureWarnings(async () => {
        const dispose = await (plugin as any).setup(ctx)
        await dispose?.()
      })
      expect(warnings.some((warning) => warning.includes("jq unavailable"))).toBe(true)
    } finally {
      process.env.PATH = savedPath
    }
  })

  test("an unreadable project workspace template warns and startup continues", async () => {
    const directory = repository()
    const template = join(directory, ".goal-loop", "workspace-template")
    mkdirSync(template, { recursive: true })
    chmodSync(template, 0o000)
    const { ctx, calls } = context(directory)
    try {
      const warnings = await captureWarnings(async () => {
        const dispose = await (plugin as any).setup(ctx)
        // Startup survived the failed workspace pass: the rest of the plugin still registered.
        expect(calls.tools.length).toBeGreaterThan(0)
        await dispose?.()
      })
      expect(warnings.some((warning) => warning.includes("startup scaffold failed"))).toBe(true)
    } finally {
      chmodSync(template, 0o755)
    }
  })
})
