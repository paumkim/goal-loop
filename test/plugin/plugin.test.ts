import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { COLD_REPLAY, RECAP_MAX_CHARS, RECAP_MAX_LINES } from "../../src/index.ts"
import { EVALUATOR_AGENT_ID, EVALUATOR_SYSTEM_PROMPT } from "../../src/core/evaluator-agent.ts"
import { standbyKey } from "../../src/core/coordinator-wait.ts"
import { mergeTurnWakeText, MESSAGE_WAKE_TEXT, PEER_PARENTS_HINT } from "../../src/core/prompts.ts"
import { PLANNER_AGENT_ID } from "../../src/core/planner.ts"
import { LOOP_PLANNER_AGENT_ID } from "../../src/core/prompts/planner.ts"
import { LOOP_PLANNER_SYSTEM_PROMPT } from "../../src/core/prompts/planner.ts"

/** A throwaway git repository with a `dev` branch. */
function repository(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-plugin-"))
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  return dir
}
/** A throwaway git repository whose only branch is `branch` (HEAD points there). */
function repositoryWithBranch(branch: string): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-plugin-moved-"))
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
  const git = join(dir, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "refs", "heads", branch), "0".repeat(40))
  writeFileSync(join(git, "HEAD"), `ref: refs/heads/${branch}\n`)
  return dir
}

/** A throwaway git repository that ships the coordinator package, i.e. a coordinator repository. */
function coordinatorRepository(): string {
  const dir = repository()
  mkdirSync(join(dir, "packages/coordinator/bin"), { recursive: true })
  writeFileSync(join(dir, "packages/coordinator/bin/coordinator"), "#!/bin/sh\n")
  return dir
}

/** A coordinator repo plus a linked worktree with the same .git pointer/commondir git writes for a real one. */
function coordinatorWorktree(): { main: string; worktree: string } {
  const main = coordinatorRepository()
  mkdirSync(join(main, ".term/coordinator"), { recursive: true })
  const worktree = join(main, "worktree", "wt-lease")
  mkdirSync(worktree, { recursive: true })
  const gitDir = join(main, ".git", "worktrees", "lease")
  mkdirSync(gitDir, { recursive: true })
  writeFileSync(join(gitDir, "commondir"), "../..\n")
  writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`)
  return { main, worktree }
}

const standbyToolContext = (sessionID: string) => ({
  sessionID,
  agent: "goal-loop",
  messageID: "msg_standby",
  id: "call_standby",
  signal: new AbortController().signal,
  progress: async () => {},
})

/** Capture the plugin's 2s standby tick so a test can drive it deterministically. */
function captureStandbyTick(ctx: any, storage: Map<string, unknown>): { tick: () => void; restore: () => void } {
  const real = globalThis.setInterval
  let tick: (() => void) | undefined
  ;(globalThis as any).setInterval = (fn: () => void) => {
    tick = fn
    return { unref() {} }
  }
  ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...storage.entries()]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => ({ key, value })),
  })
  return { tick: () => tick!(), restore: () => { globalThis.setInterval = real } }
}

const settle = async (ticks = 20) => {
  for (let i = 0; i < ticks; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

/**
 * A stand-in for the OpenCode plugin context.
 *
 * Only the parts the plugin touches are implemented, and every call is recorded so the test can assert on what
 * the plugin asked the host to do.
 */
function context(directory: string, options: Record<string, unknown> = {}) {
  const calls = { prompts: [] as any[], commands: [] as any[], notices: [] as any[], agents: [] as any[], tools: [] as any[], compacts: [] as string[] }
  const hooks: Record<string, (event: any) => any> = {}
  const storage = new Map<string, unknown>()
  /** Tests can map a session id to its parent to exercise session-tagged message routing. */
  const sessionParents = new Map<string, string>()
  const ctx = {
    options,
    location: { directory },
    agent: {
      transform: async (fn: (editor: any) => void) => fn({
        update: (id: string, update: (agent: any) => void) => {
          const agent: any = { id, name: "", description: "", mode: "primary", hidden: false, permissions: [] }
          update(agent)
          calls.agents.push(agent)
        },
      }),
    },
    session: {
      prompt: async (input: any) => void calls.prompts.push(input),
      synthetic: async (input: any) => void calls.prompts.push(input),
      get: async (input: any) => {
        const id = typeof input?.sessionID === "string" ? input.sessionID : "ses_1"
        return { id, parentID: sessionParents.get(id), tokens: {} }
      },
      compact: async (input: any) => void calls.compacts.push(input.sessionID),
      context: async () => [],
      hook: async (name: string, callback: (event: any) => any) => void (hooks[name] = callback),
    },
    rpc: {
      register: async () => ({ events: { emit: async (name: string, payload: any) => void calls.notices.push({ name, ...payload }) } }),
    },
    command: {
      transform: async (fn: (editor: any) => void) => fn({ add: (command: any) => calls.commands.push(command) }),
    },
    tool: {
      transform: async (fn: (editor: any) => void) => fn({
        add: (tool: any) => calls.tools.push(tool),
        update: () => {},
        remove: () => {},
        list: () => calls.tools,
        namespace: () => {},
      }),
      hook: async (name: string, fn: (event: any) => any) => void (hooks[`tool:${name}`] = fn),
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, value),
      remove: async (key: string) => void storage.delete(key),
      scan: async () => ({ entries: [] }),
    },
    event: {
      subscribe: async function* () {
        // Nothing to report; the plugin's event pump keeps waiting.
      },
    },
  }
  return { ctx, calls, hooks, storage, sessionParents }
}

/**
 * The verdict JSON a harness-owned parent-linked judge child emits. Every current test arms "the parser is correct";
 * tests that need a different echo (or an unreadable body) pass `echo` / `body` explicitly.
 */
function judgeVerdict(options: { verdict?: "met" | "not_met"; reason?: string; body?: string; echo?: string } = {}) {
  return options.body ?? JSON.stringify({
    verdict: options.verdict ?? "met",
    reason: options.reason ?? "done",
    condition: options.echo ?? "the parser is correct",
  })
}

/** A host context message carrying real evidence so the harness builds a non-empty judge summary. */
function evidence(text: string) {
  return { type: "user", text, content: [{ type: "text", text }] }
}

/** Wait on wall-clock time: the judge child and its 250ms evidence-settle window are asynchronous. */
async function waitFor(predicate: () => boolean, timeoutMs = 6_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until && !predicate()) await new Promise((r) => setTimeout(r, 20))
}

describe("commit rules follow a session move", () => {
  const flush = async () => {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
  }

  test("the system reminder uses the moved checkout's rule while the planned directive stays minimal", async () => {
    const setupDir = repository() // only `dev` exists here
    const movedDir = repositoryWithBranch("release") // config still says `dev`, so the rule falls back to `release`
    const { ctx, hooks } = context(setupDir, { systemReminder: true })
    ;(ctx as any).event = {
      subscribe: async function* () {
        yield { id: "move-1", type: "session.moved", data: { sessionID: "ses_1", location: { directory: movedDir } } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      await flush() // let the event pump route the move before the hooks render anything
      const promptEvent = {
        sessionID: "ses_1",
        messageID: "msg_1",
        prompt: { text: "/loop 3 audit the parser" },
        metadata: {},
        delivery: "steer",
      }
      await hooks.prompt!(promptEvent)
      expect(promptEvent.prompt.text).toContain("audit the parser")
      expect(promptEvent.prompt.text).not.toContain("`dev`")
      expect(promptEvent.prompt.text).not.toContain("`release`")

      const contextEvent = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [], tools: {}, options: {} }
      await hooks.context!(contextEvent)
      const reminder = contextEvent.system.map((entry: any) => entry.text).join("\n")
      expect(reminder).toContain("`release`")
      expect(reminder).not.toContain("`dev`")
    } finally {
      await dispose?.()
    }
  })
})

describe("the /loop-<N> directive in a plain prompt", () => {
  const promptEvent = (text: string) => ({
    sessionID: "ses_1",
    messageID: "msg_1",
    prompt: { text },
    metadata: {},
    delivery: "steer",
  })

  test("/loop-188 arms the loop with maxLoops 188 for this run only", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop-188 fix the whole release pipeline")
      await hooks.prompt!(event)
      // Short single-line objectives skip distillation, so that same text is both kickoff and condition;
      // the count lives only in the armed record and the toast.
      expect(event.prompt.text).toBe("fix the whole release pipeline")
      expect(event.prompt.text).not.toContain("/loop-188")
      const stored = storage.get("goal/v1/ses_1") as any
      expect(stored.loopMaxLoops).toBe(188)
      expect(stored.loopEnabled).toBe(true)
      expect(stored.condition).toBe("fix the whole release pipeline")
      // One info toast announces the armed loop with the effective limit.
      const set = calls.notices.find((n: any) => n.kind === "set")
      expect(set?.message).toContain('max="188"')
    } finally {
      await dispose?.()
    }
  })

  test("/loop=3 sets maxLoops 3", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop=3 audit the TUI")
      await hooks.prompt!(event)
      const stored = storage.get("goal/v1/ses_1") as any
      expect(stored.loopMaxLoops).toBe(3)
      expect(event.prompt.text).toBe("audit the TUI")
    } finally {
      await dispose?.()
    }
  })

  test("/loop-abc is stated invalid and falls back to the configured default", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop-abc fix it")
      await hooks.prompt!(event)
      const stored = storage.get("goal/v1/ses_1") as any
      expect(stored.loopMaxLoops).toBe(5)
      expect(stored.condition).toBe("fix it")
      expect(event.prompt.text).toBe("fix it")
      const warning = calls.notices.find((n: any) => /Loop count ignored/.test(n.title))
      expect(warning).toBeDefined()
    } finally {
      await dispose?.()
    }
  })

  test("/loop-0 and /loop-1001 are out of range: stated, not clamped", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (const bad of ["/loop-0 fix it", "/loop-1001 fix it"]) {
        storage.clear()
        const event = promptEvent(bad)
        await hooks.prompt!(event)
        const stored = storage.get("goal/v1/ses_1") as any
        expect(stored.loopMaxLoops).toBe(5)
      }
      expect(calls.notices.filter((n: any) => /Loop count ignored/.test(n.title)).length).toBe(2)
    } finally {
      await dispose?.()
    }
  })

  test("/loop with no count keeps the objective text untouched (the 12 stays)", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop investigate the 12 failing tests")
      await hooks.prompt!(event)
      const stored = storage.get("goal/v1/ses_1") as any
      expect(stored.loopMaxLoops).toBe(5)
      expect(stored.condition).toBe("investigate the 12 failing tests")
    } finally {
      await dispose?.()
    }
  })

  test("/goal <objective> is not a loop directive and passes through untouched", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/goal all tests pass")
      await hooks.prompt!(event)
      expect(event.prompt.text).toBe("/goal all tests pass")
      expect(storage.get("goal/v1/ses_1")).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("an objective longer than maxConditionChars is rejected, nothing armed, prompt untouched", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory, { maxConditionChars: 100 })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const original = "/loop-5 " + "this objective is far too long for the configured hundred character limit and keeps going " + "x".repeat(40)
      const event = promptEvent(original)
      await hooks.prompt!(event)
      // The prompt is left untouched; no goal is armed.
      expect(event.prompt.text).toBe(original)
      expect(storage.get("goal/v1/ses_1")).toBeUndefined()
      const error = calls.notices.find((n: any) => n.title === "Loop not set")
      expect(error?.level).toBe("error")
      expect(error?.message).toContain("100")
    } finally {
      await dispose?.()
    }
  })

  test("an astral-heavy objective is measured in code points: admitted at the code-point limit", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory, { maxConditionChars: 5 })
    const dispose = await (plugin as any).setup(ctx)
    try {
      // 5 code points (10 UTF-16 units): at the limit, not over it.
      const event = promptEvent("/loop 🎉🎉🎉🎉🎉")
      expect("🎉🎉🎉🎉🎉".length).toBe(10)
      await hooks.prompt!(event)
      // Admitted: the loop is armed and the prompt carries the objective; no "Loop not set" toast.
      expect(event.prompt.text).toContain("🎉🎉🎉🎉🎉")
      const stored = storage.get("goal/v1/ses_1") as any
      expect(stored?.loopEnabled).toBe(true)
      expect(stored?.condition).toBe("🎉🎉🎉🎉🎉")
      expect(calls.notices.find((n: any) => n.title === "Loop not set")).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("an invalid count whose suffix carries control bytes is sanitized in the toast", async () => {
    const directory = repository()
    const { ctx, hooks, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop-\u001b[2Jabc fix it")
      await hooks.prompt!(event)
      const warning = calls.notices.find((n: any) => /Loop count ignored/.test(n.title))
      expect(warning).toBeDefined()
      for (const ch of warning.message as string) expect(ch.charCodeAt(0)).toBeGreaterThanOrEqual(32)
    } finally {
      await dispose?.()
    }
  })

  test("a bare directive with an empty count (/loop-) warns instead of echoing empty quotes", async () => {
    const directory = repository()
    const { ctx, hooks, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop- fix it")
      await hooks.prompt!(event)
      const warning = calls.notices.find((n: any) => /Loop count ignored/.test(n.title))
      expect(warning?.message).toContain("nothing was provided")
    } finally {
      await dispose?.()
    }
  })

  test("a bare /loop-12 arms nothing, triggers an update check, and rewrites the admitted prompt", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop-12")
      await hooks.prompt!(event)
            expect(storage.get("goal/v1/ses_1")).toBeUndefined()
      expect(calls.notices.some((n: any) => n.title === "goal-loop update")).toBe(true)
      expect(event.prompt.text).toBe("A goal-loop update check was requested; acknowledge briefly and do not set a goal.")
      expect(event.prompt.text).not.toContain("/loop")
    } finally {
      await dispose?.()
    }
  })

  test("a bare /loop arms nothing, triggers an update check, and rewrites the admitted prompt", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop")
      await hooks.prompt!(event)
      expect(storage.get("goal/v1/ses_1")).toBeUndefined()
      expect(calls.notices.some((n: any) => n.title === "goal-loop update")).toBe(true)
      expect(event.prompt.text).toBe("A goal-loop update check was requested; acknowledge briefly and do not set a goal.")
      expect(event.prompt.text).not.toContain("/loop")
    } finally {
      await dispose?.()
    }
  })

  test("a bare /loop-3 arms nothing, triggers an update check, and rewrites the admitted prompt", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop-3")
      await hooks.prompt!(event)
            expect(storage.get("goal/v1/ses_1")).toBeUndefined()
      expect(calls.notices.some((n: any) => n.title === "goal-loop update")).toBe(true)
      expect(event.prompt.text).toBe("A goal-loop update check was requested; acknowledge briefly and do not set a goal.")
      expect(event.prompt.text).not.toContain("/loop")
    } finally {
      await dispose?.()
    }
  })

  test("/loop clear clears instead of arming a loop whose objective is 'clear'", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // The registered-command path classifies clear aliases via parseGoalCommand. A raw directive line must
      // classify them the same way; otherwise `/loop clear` armed a bogus "clear" loop.
      for (const text of ["/loop clear", "/loop-3 stop", "/loop=2 cancel"]) {
        storage.clear()
        const event = promptEvent(text)
        await hooks.prompt!(event)
        expect(storage.get("goal/v1/ses_1")).toBeUndefined()
        expect(event.prompt.text).not.toContain("/loop")
        expect(calls.notices.some((n: any) => n.title === "No goal set" || n.title === "Goal cleared")).toBe(true)
      }
    } finally {
      await dispose?.()
    }
  })

  test("update.mode off restores the status-only bare directive", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory, { update: { channel: "dev", mode: "off" } })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop")
      await hooks.prompt!(event)
      expect(storage.get("goal/v1/ses_1")).toBeUndefined()
      expect(calls.notices.some((n: any) => n.kind === "status")).toBe(true)
      expect(calls.notices.some((n: any) => n.title === "goal-loop update")).toBe(false)
      expect(event.prompt.text).toBe("Show the current goal loop status.")
    } finally {
      await dispose?.()
    }
  })

  test("a bare /loop with an invalid count reports the count, triggers an update check, and rewrites the admitted prompt", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop-abc")
      await hooks.prompt!(event)
      expect(storage.get("goal/v1/ses_1")).toBeUndefined()
      expect(calls.notices.some((n: any) => /Loop count ignored/.test(n.title))).toBe(true)
      expect(calls.notices.some((n: any) => n.title === "goal-loop update")).toBe(true)
      expect(event.prompt.text).toBe("A goal-loop update check was requested; acknowledge briefly and do not set a goal.")
      expect(event.prompt.text).not.toContain("/loop")
    } finally {
      await dispose?.()
    }
  })
})

describe("plugin setup", () => {
  test("a fresh coordinator repository resolves to the coordinator flow on first /goal", async () => {
    // First-run bootstrap creates .term/coordinator, so a fresh coordinator repo is coordinator-detected.
    const directory = coordinatorRepository()
    const { ctx, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(calls.commands.map((command) => command.name)).toContain("goal")
      expect(existsSync(join(directory, ".term/coordinator/config.json"))).toBe(true)
      expect(existsSync(join(directory, ".term/coordinator/state.json"))).toBe(true)
      const goal = calls.commands.find((command) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "all tests pass" }, delivery: "steer" })
      const directive = calls.prompts.at(-1)
      expect(directive.text).toContain("all tests pass")
      expect(directive.text).not.toContain("Coordinator repo")
      expect(directive.text).not.toContain("wt/<slug>")
    } finally {
      await dispose?.()
    }
  })

  test("a completed coordinator submit automatically parks the submitting worker", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks, storage } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const hook = hooks["tool:execute.after"]!
      const settle = async () => {
        for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
      expect(typeof hook).toBe("function")
      hook({ tool: "shell", sessionID: "ses_1", status: "completed", result: { output: "submitted wt/my-slug\n" } })
      await settle()
      expect(storage.get(standbyKey("ses_1", "my-slug"))).toMatchObject({ slug: "my-slug", address: "ses_1" })
      // A failed submit and a shell result that merely mentions submit must not park anyone.
      storage.delete(standbyKey("ses_1", "my-slug"))
      hook({ tool: "shell", sessionID: "ses_1", status: "error", error: "boom" })
      hook({ tool: "shell", sessionID: "ses_1", status: "completed", result: { output: "how to submit wt/other" } })
      await settle()
      expect(storage.has(standbyKey("ses_1", "my-slug"))).toBe(false)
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

  test("goal_standby sends no merge wake for a lease that is already the merge head", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, storage } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    const toolContext = (sessionID: string) => ({
      sessionID,
      agent: "goal-loop",
      messageID: "msg_standby",
      id: "call_standby",
      signal: new AbortController().signal,
      progress: async () => {},
    })
    const statePath = join(directory, ".term/coordinator/state.json")
    try {
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      expect(standby).toBeDefined()
      // The lease is the FIFO head with no merge lock: no other lease is ahead, so no standby and no wake.
      writeFileSync(
        statePath,
        JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" } }, mergeLock: null }),
      )
      const ready = await standby.execute({ slug: "mine" }, toolContext("ses_1"))
      expect(ready.content).toContain("already the merge head")
      expect(ready.content).toContain("merge-next --wait --target mine")
      expect(storage.has(standbyKey("ses_1", "mine"))).toBe(false)

      // A lease queued behind another one still parks and waits for the merge-turn wake.
      writeFileSync(
        statePath,
        JSON.stringify({
          leases: {
            ahead: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
            mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
          },
          mergeLock: null,
        }),
      )
      const queued = await standby.execute({ slug: "mine" }, toolContext("ses_1"))
      expect(queued.content).toContain("Standby registered")
      expect(storage.get(standbyKey("ses_1", "mine"))).toMatchObject({ slug: "mine", address: "ses_1" })
    } finally {
      await dispose?.()
    }
  })

  test("goal_standby never reports a park when standby is unavailable", async () => {
    const previous = process.env.OPENCODE_GOAL_PROBE
    process.env.OPENCODE_GOAL_PROBE = "1"
    try {
      const directory = coordinatorRepository()
      const { ctx, calls, storage } = context(directory)
      const dispose = await (plugin as any).setup(ctx)
      const toolContext = {
        sessionID: "ses_1",
        agent: "goal-loop",
        messageID: "msg_standby",
        id: "call_standby",
        signal: new AbortController().signal,
        progress: async () => {},
      }
      try {
        writeFileSync(
          join(directory, ".term/coordinator/state.json"),
          JSON.stringify({
            leases: {
              ahead: { status: "submitted", submittedAt: "2026-11-26T00:00:00Z" },
              mine: { status: "submitted", submittedAt: "2026-11-26T01:00:00Z" },
            },
            mergeLock: null,
          }),
        )
        const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
        // Probe mode cannot persist a standby record, so no wake will ever be sent. Telling the agent to
        // end its turn here would strand a submitted lease with nobody watching the merge queue.
        const result = await standby.execute({ slug: "mine" }, toolContext)
        expect(result.content).toContain("unavailable")
        expect(result.content).not.toContain("Standby registered")
        expect(storage.has("goal/standby/v1/ses_1")).toBe(false)
      } finally {
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_GOAL_PROBE
      else process.env.OPENCODE_GOAL_PROBE = previous
    }
  })

  test("the heartbeat wakes only the head lease and keeps a session parked on its other lease", async () => {
    const directory = coordinatorRepository()
    const { ctx, calls, storage } = context(directory)
    const statePath = join(directory, ".term/coordinator/state.json")
    // The watcher is a 2s interval; capture its callback so the test drives one tick deterministically.
    const realSetInterval = globalThis.setInterval
    let tick: (() => void) | undefined
    ;(globalThis as any).setInterval = (fn: () => void) => {
      tick = fn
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
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      expect(standby).toBeDefined()
      expect((await standby.execute({ slug: "lease-a" }, toolContext("ses_1"))).content).toContain("Standby registered")
      expect((await standby.execute({ slug: "lease-b" }, toolContext("ses_1"))).content).toContain("Standby registered")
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
        return calls.prompts.slice(before).find((p: any) => p.text === MESSAGE_WAKE_TEXT)?.delivery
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
      expect(wakes[0].text).toBe(mergeTurnWakeText("lease-a", bin))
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

  test("a worktree session sees the main checkout's live coordinator state at goal_standby", async () => {
    const { main, worktree } = coordinatorWorktree()
    // The main checkout is where the CLI writes submitted leases. The worktree's own copy never sees them.
    writeFileSync(
      join(main, ".term/coordinator/state.json"),
      JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:50:00Z" } }, mergeLock: null }),
    )
    const { ctx, calls, storage } = context(worktree)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      const result = await standby.execute({ slug: "mine" }, standbyToolContext("ses_worker"))
      // Before the main-root fix the plugin read a missing/stale state file, parked, and promised a wake
      // that could never come because the watcher read the same dead file on every tick.
      expect(result.content).toContain("already the merge head")
      expect(result.content).not.toContain("Standby registered")
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(false)
    } finally {
      await dispose?.()
    }
  })

  test("a worktree session parked on a queued lease is woken at its merge turn", async () => {
    const { main, worktree } = coordinatorWorktree()
    const statePath = join(main, ".term/coordinator/state.json")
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
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      expect((await standby.execute({ slug: "mine" }, standbyToolContext("ses_worker"))).content).toContain("Standby registered")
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
      expect(wakes[0].text).toBe(mergeTurnWakeText("mine", bin))
      expect(bin).toBeTruthy()
      expect(storage.has(standbyKey("ses_worker", "mine"))).toBe(false)

      // The wake text is also a durable message in the address the session drains.
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect((await read.execute({}, standbyToolContext("ses_worker"))).content).toContain("it is your merge turn for lease mine")
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a refused wake for a parked worker falls back to its parent address", async () => {
    const { main, worktree } = coordinatorWorktree()
    writeFileSync(
      join(main, ".term/coordinator/state.json"),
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
      const standby = calls.tools.find((tool: any) => tool.name === "goal_standby")
      await standby.execute({ slug: "mine" }, standbyToolContext("ses_worker"))
      expect(storage.get(standbyKey("ses_worker", "mine"))).toMatchObject({ address: "ses_parent" })

      writeFileSync(
        join(main, ".term/coordinator/state.json"),
        JSON.stringify({ leases: { mine: { status: "submitted", submittedAt: "2026-11-27T10:50:00Z" } }, mergeLock: null }),
      )
      watcher.tick()
      await settle()
      const wakeTexts = calls.prompts.filter((p: any) => p.text.startsWith("goal-loop: it is your merge turn for lease mine"))
      expect(wakeTexts.map((p: any) => p.sessionID)).toEqual(["ses_worker", "ses_parent"])
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect((await read.execute({}, standbyToolContext("ses_parent"))).content).toContain("it is your merge turn for lease mine")
    } finally {
      watcher.restore()
      await dispose?.()
    }
  })

  test("a plain git repository receives the startup scaffold and coordinator flow is ready", async () => {
    const directory = repository()
    const { ctx, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(existsSync(join(directory, ".term/coordinator/config.json"))).toBe(true)
      expect(existsSync(join(directory, ".term/coordinator/state.json"))).toBe(true)
      expect(existsSync(join(directory, "worktree"))).toBe(true)
      expect(existsSync(join(directory, ".term/goal-loop"))).toBe(true)
      expect(existsSync(join(directory, "SPEC.md"))).toBe(true)
      expect(existsSync(join(directory, "MAINTAINER.md"))).toBe(true)
      expect(existsSync(join(directory, "docs/README.md"))).toBe(true)
      expect(readFileSync(join(directory, ".gitignore"), "utf8")).toContain(".term/goal-loop/")
      const goal = calls.commands.find((command) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "all tests pass" }, delivery: "steer" })
      const directive = calls.prompts.at(-1)
      expect(directive.text).toContain("all tests pass")
      expect(directive.text).not.toContain("Coordinator repo")
    } finally {
      await dispose?.()
    }
  })
  test("bootstrap from a subfolder creates .term only at the repository root", async () => {
    const root = repository()
    const docs = join(root, "docs")
    mkdirSync(docs, { recursive: true })
    // OpenCode was launched from docs/, so the host reports the subfolder as the location.
    const { ctx, calls } = context(docs)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Repo root gets the full scaffold.
      expect(existsSync(join(root, ".term/coordinator/config.json"))).toBe(true)
      expect(existsSync(join(root, ".term/coordinator/state.json"))).toBe(true)
      expect(existsSync(join(root, ".term/goal-loop"))).toBe(true)
      expect(existsSync(join(root, "worktree"))).toBe(true)
      // The launch subfolder must never receive its own .term or worktree/.
      expect(existsSync(join(docs, ".term"))).toBe(false)
      expect(existsSync(join(docs, "worktree"))).toBe(false)
      expect(existsSync(join(docs, "SPEC.md"))).toBe(false)
      // The commit rule still resolves the coordinator at the repo root, not the subfolder.
      const goal = calls.commands.find((command) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "all tests pass" }, delivery: "steer" })
      expect(calls.prompts.at(-1).text).toContain("all tests pass")
      expect(calls.prompts.at(-1).text).not.toContain("Coordinator repo")
    } finally {
      await dispose?.()
    }
  })
  test("no commit rule outside a git repository", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-plain-"))
    process.on("exit", () => rmSync(directory, { recursive: true, force: true }))
    const { ctx, calls } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "all tests pass" }, delivery: "steer" })
      expect(calls.prompts.at(-1).text).not.toContain("commit")
    } finally {
      await dispose?.()
    }
  })
})

describe("the context hook strips end-of-record notes", () => {
  const noteMessage = (text: string) => ({ role: "user", content: [{ type: "text", text }] })

  test("goal notes of either kind are removed; everything else survives in order", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const keep1 = noteMessage("real user task")
      const terminal = noteMessage("<goal-note final>\nGoal achieved (turn 1, 7m 21s).\ndone\n</goal-note>")
      const keep2 = noteMessage("<goal-note>\nLoop 1 of 3 achieved (turn 9); goal v2 armed.\nv2 armed\n</goal-note>")
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [keep1, terminal, keep2], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([keep1])
    } finally {
      await dispose?.()
    }
  })

  test("messages without terminal notes pass through untouched (same contents, same order)", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const keep1 = noteMessage("alpha")
      const keep2 = noteMessage("beta")
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [keep1, keep2], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([keep1, keep2])
    } finally {
      await dispose?.()
    }
  })

  test("a compaction checkpoint survives the terminal strip — it is history, not goal grammar", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const checkpoint = noteMessage(
        [
          "<conversation-checkpoint>",
          "<summary>\nworked\n</summary>",
          "<recent-context>",
          "[User]: <goal>\nfinish the tree\n</goal>",
          "</recent-context>",
          "</conversation-checkpoint>",
        ].join("\n"),
      )
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [checkpoint], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([checkpoint])
    } finally {
      await dispose?.()
    }
  })

  test("stripping never leaves the request without a trailing user turn", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const assistant = { role: "assistant", content: [{ type: "text", text: "working" }] }
      const continuation = noteMessage('<goal-continuation turn="2">\nThe goal is not met yet.')
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [assistant, continuation], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toHaveLength(2)
      expect((event.messages.at(-1) as any).role).toBe("user")
      expect(event.messages.at(-1)).toBe(continuation)
    } finally {
      await dispose?.()
    }
  })
})

describe("the judge child's system prefix (CXXXVIII, opencode free gate)", () => {
  const systemParts = () => [
    { type: "text", text: "Project rules from AGENTS.md: dogfood, dev branch, merge to main." },
    { type: "text", text: "# Your Model\n- Name: Hy4 flash Free\n- Provider ID: opencode\n- Model ID: hy4-flash-free" },
    { type: "text", text: EVALUATOR_SYSTEM_PROMPT },
    { type: "text", text: "SPEC.md: another goal about a TUI footer fix." },
  ]

  test("evaluator children keep only their identity on third-party providers", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_judge", agent: EVALUATOR_AGENT_ID, model: { providerID: "9router-go", id: "KiloCode-Free" }, system: systemParts(), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.system).toHaveLength(1)
      expect((event.system[0] as any).text).toContain("You are the Evaluator")
      expect(JSON.stringify(event.system)).not.toContain("dogfood")
      expect(JSON.stringify(event.system)).not.toContain("TUI footer")
    } finally {
      await dispose?.()
    }
  })

  test("evaluator children keep the full host prefix on the opencode provider (free-tier gate)", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_judge", agent: EVALUATOR_AGENT_ID, model: { providerID: "opencode", id: "hy4-flash-free" }, system: systemParts(), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      // A trimmed judge on opencode/hy4-flash-free was rejected in ~6ms with provider.free-limit 429.
      expect(event.system).toHaveLength(4)
      expect(JSON.stringify(event.system)).toContain("You are the Evaluator")
      expect(JSON.stringify(event.system)).toContain("# Your Model")
      expect(JSON.stringify(event.system)).toContain("dogfood")
      expect(JSON.stringify(event.system)).toContain("TUI footer")
    } finally {
      await dispose?.()
    }
  })

  test("worker sessions keep their project rules untouched", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_worker", agent: "build", model: {}, system: systemParts(), messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      // 4 host parts + the standing coordinator claim rule (every worker activation, not just armed goals).
      expect(event.system).toHaveLength(5)
      expect(JSON.stringify(event.system)).toContain("dogfood")
      expect(JSON.stringify(event.system)).toContain("Before editing: claim first")
    } finally {
      await dispose?.()
    }
  })
})

describe("the standing coordinator activation rule", () => {
  test("a worker in a coordinator repo gets the claim-before-edit flow with no goal and the reminder off", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory) // no /goal armed, systemReminder defaults off
    const dispose = await (plugin as any).setup(ctx)
    try {
      const activate = async (sessionID: string) => {
        const event = { sessionID, agent: "build", model: {}, system: [] as any[], messages: [], tools: {}, options: {} }
        await hooks.context!(event)
        return event.system.map((part: any) => part.text).join("\n")
      }
      const first = await activate("ses_w1")
      expect(first).toContain("Coordinator repo. Before editing: claim first")
      expect(first).toContain("coordinator claim <goal-slug>")
      expect(first).toContain("work only there")
      expect(first).toContain("submit")
      expect(first).toContain("Never commit to dev/main directly.")
      // Not a one-shot: the same standing rule rides every later activation of the worker.
      expect(await activate("ses_w1")).toBe(first)
    } finally {
      await dispose?.()
    }
  })

  test("judge and planner children never receive the standing worker rule", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (const agent of [EVALUATOR_AGENT_ID, PLANNER_AGENT_ID, LOOP_PLANNER_AGENT_ID]) {
        const event = {
          sessionID: `ses_${agent}`,
          agent,
          model: { providerID: "opencode", id: "hy4-flash-free" },
          system: [] as any[],
          messages: [],
          tools: {},
          options: {},
        }
        await hooks.context!(event)
        expect(JSON.stringify(event.system)).not.toContain("Before editing: claim first")
      }
    } finally {
      await dispose?.()
    }
  })

  test("a directory with no git repository gets no lease rule", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-nogit-"))
    process.on("exit", () => rmSync(directory, { recursive: true, force: true }))
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_w", agent: "build", model: {}, system: [] as any[], messages: [], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.system).toHaveLength(0)
    } finally {
      await dispose?.()
    }
  })
})

describe("the context hook drops the evaluator's own self-echo (CXV use-and-forget)", () => {
  const message = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
  const evalPrompt = (turn: number) => `<goal-evaluation>\nStep out of the agent role. Turn ${turn}.\nDo not call tools.\n</goal-evaluation>`

  test("a working turn keeps real evidence but not prior <goal-evaluation> prompts", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const steer = message("the user's own line")
      const evidence = message("fresh evidence: bun run check green")
      const event = {
        sessionID: "ses_1", agent: "build", model: {}, system: [] as any[],
        messages: [message(evalPrompt(1)), evidence, message(evalPrompt(2)), steer], tools: {}, options: {},
      }
      await hooks.context!(event)
      expect(event.messages).toEqual([evidence, steer])
    } finally {
      await dispose?.()
    }
  })

  test("the trailing-user repair never re-adds a stripped evaluation prompt", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const assistant = { role: "assistant", content: [{ type: "text", text: "working" }] }
      const steer = message("continue with the fix")
      const event = {
        sessionID: "ses_1", agent: "build", model: {}, system: [] as any[],
        messages: [assistant, message(evalPrompt(1)), steer], tools: {}, options: {},
      }
      await hooks.context!(event)
      expect(event.messages).toEqual([assistant, steer])
      expect((event.messages.at(-1) as any).role).toBe("user")
    } finally {
      await dispose?.()
    }
  })

  test("a host-delivered judge completion report never reaches the worker's model request", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const steer = message("the user's own line")
      const report = {
        role: "user",
        type: "synthetic",
        metadata: { source: "subagent", childID: "ses_judge", agent: EVALUATOR_AGENT_ID, state: "completed" },
        content: [{ type: "text", text: '<subagent sessionID="ses_judge" state="completed" description="evaluator">{"verdict":"met","reason":"done"}</subagent>' }],
      }
      const event = {
        sessionID: "ses_1", agent: "build", model: {}, system: [] as any[],
        messages: [steer, report], tools: {}, options: {},
      }
      await hooks.context!(event)
      // The verdict came from the judge's event stream; the report the host admits on wake is stripped, and the
      // trailing-user repair must not re-add it (CXLI position inversion).
      expect(event.messages).toEqual([steer])
    } finally {
      await dispose?.()
    }
  })

  test("a compaction checkpoint quoting an evaluation prompt survives as history", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const checkpoint = message(
        ["<conversation-checkpoint>", "<summary>worked</summary>", "<recent-context>", `[User]: ${evalPrompt(1)}`, "</recent-context>", "</conversation-checkpoint>"].join("\n"),
      )
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages: [checkpoint], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([checkpoint])
    } finally {
      await dispose?.()
    }
  })

  test("the independent digest feed carries evidence, never the evaluator's own prompts", async () => {
    const directory = repository()
    // Every verdict is now a harness-owned judge child; `consensus: 2` spawns a second one for the second vote,
    // and it is that child's prompt which carries the digest asserted below.
    const { ctx, calls, storage } = context(directory, { model: "provider/model", evaluator: { mode: "independent", consensus: 2 } })
    // host-shaped context as renderTranscript sees it: two self-talk prompts around real evidence. The judge's
    // own <goal-evaluation> prompts must never reach the digest.
    const feed = [
      { type: "user", text: evalPrompt(1) },
      evidence("fresh evidence: bun run check green at current HEAD"),
      { type: "user", text: evalPrompt(2) },
    ]
    ;(ctx.session as any).context = async () => feed
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    const prompts: string[] = []
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") prompts.push(input.text)
      else void calls.prompts.push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: '{"verdict":"met","reason":"done"}' } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")
      const digestPrompt = prompts.find((p) => p.includes("<transcript>"))
      expect(digestPrompt).toBeDefined()
      expect(digestPrompt).toContain("fresh evidence: bun run check green at current HEAD")
      expect(digestPrompt).not.toContain("<goal-evaluation>")
      expect(digestPrompt).not.toContain("Step out of the agent role")
    } finally {
      await dispose?.()
    }
  })
})

describe("injected wakes never resume a paused goal", () => {
  const pausedRecord = (directory: string) => ({
    version: 1,
    id: "goal_paused",
    sessionID: "ses_1",
    directory,
    condition: "the parser is correct",
    status: "paused",
    setAt: 1_000_000,
    startedAt: 1_000_000,
    turns: 2,
    stall: 2,
    retries: 0,
    checkins: 0,
    baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    history: [],
    pauseCause: "stall",
    reason: "No progress: 2 turns in a row without tool use.",
  })
  const wake = (text: string, metadata: Record<string, unknown>) => ({
    sessionID: "ses_1",
    messageID: "msg_wake",
    prompt: { text },
    metadata,
    delivery: "steer",
  })

  test("child completion reports and synthetic wakes keep a paused goal paused; a real user prompt resumes it", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    storage.set("goal/v1/ses_1", pausedRecord(directory))
    // The mock store's scan() is empty by default; restore adopts live records through scan.
    ;(ctx.storage as any).scan = async () => ({ entries: [{ key: "goal/v1/ses_1", value: pausedRecord(directory) }] })
    const dispose = await (plugin as any).setup(ctx)
    // Restore is started without blocking setup; let it adopt the seeded paused record.
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
    try {
      const report = '<background-result kind="subagent" sessionID="ses_child" state="completed">work done</background-result>'
      await hooks.prompt!(wake(report, {}))
      expect((storage.get("goal/v1/ses_1") as any).status).toBe("paused")

      await hooks.prompt!(wake("Subagent completed without a text response", { source: "subagent", agent: "build", state: "completed" }))
      expect((storage.get("goal/v1/ses_1") as any).status).toBe("paused")

      const user = { sessionID: "ses_1", messageID: "msg_user", prompt: { text: "keep going" }, metadata: {}, delivery: "steer" }
      await hooks.prompt!(user)
      expect((storage.get("goal/v1/ses_1") as any).status).toBe("active")
      expect((storage.get("goal/v1/ses_1") as any).pauseCause).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("prompt-hook arming refusal restores the user's own line (XLV, XLVI pin)", () => {
  const promptEvent = (text: string) => ({
    sessionID: "ses_1",
    messageID: "msg_1",
    prompt: { text },
    metadata: {},
    delivery: "steer",
  })

  test("a /loop whose objective near-duplicates the session's durable completed-condition ledger is refused; the admitted message is the user's raw line, not the directive", async () => {
    const directory = repository()
    const { ctx, hooks, storage, calls } = context(directory)
    // A prior loop for this session completed and its ledger was persisted (iteration 1's condition == objective).
    storage.set("goal/v1/ses_1", {
      version: 1,
      id: "goal_prior",
      sessionID: "ses_1",
      directory,
      condition: "investigate the 12 failing tests",
      status: "achieved",
      setAt: 1_000_000,
      startedAt: 1_000_000,
      endedAt: 2_000_000,
      reason: "Loop complete after 1 iteration.",
      turns: 3,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      history: [],
      loopEnabled: true,
      loopIteration: 2,
      loopObjective: "investigate the 12 failing tests",
      loopMaxLoops: 5,
      loopHistory: [{ version: 1, condition: "investigate the 12 failing tests", summary: "fixed", reason: "met", turns: 3, toolCalls: 12, endedAt: 2_000_000 }],
      completedConditions: ["investigate the 12 failing tests"],
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = promptEvent("/loop investigate the 12 failing tests")
      await hooks.prompt!(event)
      // The admitted message is restored to the user's raw line — never the armed-loop directive.
      expect(event.prompt.text).toBe("/loop investigate the 12 failing tests")
      expect(event.prompt.text).not.toContain("iteration=")
      // The persisted record is the refusal: terminal, with the explicit no-new-gap reason, ledger carried forward.
      const stored = storage.get("goal/v1/ses_1") as any
      expect(stored.status).toBe("achieved")
      expect(stored.reason).toContain("no new gap")
      expect(stored.loopNotProgress).toBe(1)
      expect(stored.completedConditions).toContain("investigate the 12 failing tests")
      // One warning toast on the loop channel names the refusal.
      const toast = calls.notices.find((n: any) => n.kind === "loop")
      expect(toast?.title).toBe("Loop not armed: no new gap")
    } finally {
      await dispose?.()
    }
  })
})

describe("a terminal goal is inert in later context (LXVII)", () => {
  const message = (text: string) => ({ role: "user", content: [{ type: "text", text }] })

  test("no live goal: goal-grammar messages leave context, and the terminal line rides only a request that still carries goal text", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory)
    // Deliver one full turn (started -> tool -> succeeded) through the event pump once the arm lands;
    // the harness judge child rules the goal met, so the record finishes in memory here.
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID !== "ses_judge") void calls.prompts.push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: '{"verdict":"met","reason":"done"}' } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")
      const event = {
        sessionID: "ses_1",
        agent: "build",
        model: {},
        system: [] as any[],
        messages: [message("<goal>\nthe parser is correct\n</goal>"), message("the user's own line")],
        tools: {},
        options: {},
      }
      await hooks.context!(event)
      expect(event.messages).toEqual([message("the user's own line")])
      // Nothing goal-shaped survives, so the counter-instruction has nothing to counter: no session-long
      // stale system line on every later request.
      expect(event.system.some((part: any) => typeof part?.text === "string" && part.text.includes("Do not resume work toward it"))).toBe(false)
      // A compaction checkpoint that quotes the expired `<goal>` kickoff is the one shape stripping keeps,
      // so the terminal line still rides that request.
      const checkpoint = message(
        ["<conversation-checkpoint>", "<summary>worked</summary>", "<recent-context>", "[User]: <goal>", "the parser is correct", "</goal>", "</recent-context>", "</conversation-checkpoint>"].join("\n"),
      )
      const quoting = { sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages: [checkpoint], tools: {}, options: {} }
      await hooks.context!(quoting)
      expect(quoting.messages).toEqual([checkpoint])
      expect(quoting.system.some((part: any) => typeof part?.text === "string" && part.text.includes("Do not resume work toward it"))).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("a live goal keeps its instruction messages and gets no terminal line", async () => {
    const directory = repository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const kickoff = message("<goal>\nthe parser is correct\n</goal>")
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages: [kickoff], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([kickoff])
      expect(event.system.some((part: any) => typeof part?.text === "string" && part.text.includes("Do not resume work toward it"))).toBe(false)
    } finally {
      await dispose?.()
    }
  })

  test("no goal has ever been set: goal-grammar messages are dropped and nothing is injected", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const kickoff = message("<goal>\nthe parser is correct\n</goal>")
      const keep = message("hello")
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages: [kickoff, keep], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([keep])
      // No goal-shaped system line, but the standing coordinator claim rule is present on every activation.
      expect(event.system).toHaveLength(1)
      expect((event.system[0] as any).text).toContain("Before editing: claim first")
    } finally {
      await dispose?.()
    }
  })
})

describe("host subagent reports cannot retrigger a finished goal", () => {
  const line = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
  /** The shape the harness folds into context when a delegated child completes. */
  const report = (id: string, body = "done") =>
    line(`<background-result kind="subagent" sessionID="${id}" state="completed" description="evaluator">\n${body}\n</background-result>`)
  const contextEvent = (messages: any[]) => ({ sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages, tools: {}, options: {} })
  const achieved = (directory: string) => ({
    version: 1,
    id: "goal_prior",
    sessionID: "ses_1",
    directory,
    condition: "the parser is correct",
    status: "achieved",
    setAt: 1_000_000,
    startedAt: 1_000_000,
    endedAt: 2_000_000,
    reason: "Loop complete after 1 iteration.",
    turns: 3,
    stall: 0,
    retries: 0,
    checkins: 0,
    baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    history: [],
  })

  test("terminal session: every injected subagent report is stripped from context", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    storage.set("goal/v1/ses_1", achieved(directory))
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("the user's own line")
      const event = contextEvent([own, report("ses_worker"), report("ses_worker_2", "another child")])
      await hooks.context!(event)
      expect(event.messages).toEqual([own])
    } finally {
      await dispose?.()
    }
  })

  test("live session: a report is admitted on its first appearance", async () => {
    const directory = repository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const own = line("the user's own line")
      const first = report("ses_worker")
      const event = contextEvent([own, first])
      await hooks.context!(event)
      expect(event.messages).toEqual([own, first])
    } finally {
      await dispose?.()
    }
  })

  test("live session: a duplicate injection of the same report id is dropped", async () => {
    const directory = repository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const own = line("the user's own line")
      const first = report("ses_worker")
      await hooks.context!(contextEvent([own, first])) // admitted once
      const replay = contextEvent([own, first, report("ses_worker")]) // same id twice — both copies dropped now
      await hooks.context!(replay)
      expect(replay.messages).toEqual([own])
      const fresh = report("ses_other", "a different child")
      const next = contextEvent([own, fresh])
      await hooks.context!(next)
      expect(next.messages).toEqual([own, fresh])
    } finally {
      await dispose?.()
    }
  })

  test("a reused harness child admits each generation's distinct report once", async () => {
    const directory = repository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const own = line("the user's own line")
      // The evaluator child is reused across loop generations, so its session id repeats. Its summary is the
      // report the parent must read; an id-only dedupe stripped every report after the first.
      const first = report("ses_evaluator", "Iteration complete. Landed the lease. Evaluator verdict: met.")
      await hooks.context!(contextEvent([own, first]))
      const replay = contextEvent([own, first])
      await hooks.context!(replay)
      expect(replay.messages).toEqual([own]) // an exact replay of that generation stays stale
      const second = report("ses_evaluator", "Iteration complete. Fixed the stale loop. Evaluator verdict: met.")
      const next = contextEvent([own, second])
      await hooks.context!(next)
      expect(next.messages).toEqual([own, second]) // the next generation's distinct summary is admitted
      const replay2 = contextEvent([own, second])
      await hooks.context!(replay2)
      expect(replay2.messages).toEqual([own])
    } finally {
      await dispose?.()
    }
  })

  test("a reused child's report stays stale when the host re-frames the same body", async () => {
    const directory = repository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const own = line("the user's own line")
      const body = "Iteration complete. Landed the lease. Evaluator verdict: met."
      const tag = `<background-result kind="subagent" sessionID="ses_evaluator" state="completed" description="evaluator">\n${body}\n</background-result>`
      const first = line(tag)
      await hooks.context!(contextEvent([own, first])) // admitted once
      // Same report body, different host framing: a whole-text digest made this look fresh again and retriggered
      // the wake cycle. Its identity must follow the report itself, not the surrounding message.
      const reframed = line(`New messages for this request\n${tag}\nTrailing context`)
      const replay = contextEvent([own, reframed])
      await hooks.context!(replay)
      expect(replay.messages).toEqual([own])
      const fresh = report("ses_evaluator", "Iteration complete. Fixed the stale loop. Evaluator verdict: met.")
      const next = contextEvent([own, fresh])
      await hooks.context!(next)
      expect(next.messages).toEqual([own, fresh])
    } finally {
      await dispose?.()
    }
  })

  test("a report seen while terminal stays stale after the session re-arms", async () => {
    const directory = repository()
    const { ctx, calls, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("the user's own line")
      const stale = report("ses_worker")
      await hooks.context!(contextEvent([own, stale])) // no goal: stripped and marked as seen
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const rearmed = contextEvent([own, stale])
      await hooks.context!(rearmed)
      expect(rearmed.messages).toEqual([own]) // stale id is not admitted on re-arm
      const fresh = report("ses_new", "a fresh child")
      const next = contextEvent([own, fresh])
      await hooks.context!(next)
      expect(next.messages).toEqual([own, fresh])
    } finally {
      await dispose?.()
    }
  })

  test("a subagent report is never re-added by the trailing-user repair", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    storage.set("goal/v1/ses_1", achieved(directory))
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("real user task")
      const event = contextEvent([own, report("ses_worker")]) // trailing message is the stripped report
      await hooks.context!(event)
      expect(event.messages).toEqual([own])
      expect((event.messages.at(-1) as any).role).toBe("user")
    } finally {
      await dispose?.()
    }
  })
})

describe("subagent reports reach a parent that has no goal of its own", () => {
  const line = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
  const report = (id: string, body: string) =>
    `<background-result kind="subagent" sessionID="${id}" state="completed" description="worker">\n${body}\n</background-result>`
  /** The shape subagent-one-trip hands to the model when it folds several reports into one block. */
  const folded = (...ids: string[]) =>
    line(`<subagents count="${ids.length}">\n${ids
      .map((id) => `<subagent sessionID="${id}" agent="general" description="worker" state="completed">\n${report(id, `result from ${id}`)}\n</subagent>`)
      .join("\n\n")}\n</subagents>`)
  const contextEvent = (messages: any[]) => ({ sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages, tools: {}, options: {} })

  test("a plain worker session keeps the report of its finished child", async () => {
    const { ctx, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("the user's own line")
      const child = line(report("ses_child", "evidence"))
      const event = contextEvent([own, child])
      await hooks.context!(event)
      expect(event.messages).toEqual([own, child])
    } finally {
      await dispose?.()
    }
  })

  test("a plain parent keeps a folded report on replay and when a new child is added", async () => {
    const { ctx, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("the user's own line")
      const first = folded("ses_a", "ses_b")
      const initial = contextEvent([own, first])
      await hooks.context!(initial)
      expect(initial.messages).toEqual([own, first])

      // The host wakes the parent once per report, and that wake turn presents the same report again. For a
      // parent with no goal it must stay: it is the evidence the wake exists to assemble. Stripping it left
      // the wake turn with no fresh user message and the model answered with zero output (silent report loss).
      const replay = contextEvent([own, first])
      await hooks.context!(replay)
      expect(replay.messages).toEqual([own, first])

      const grown = folded("ses_a", "ses_b", "ses_c")
      const next = contextEvent([own, grown])
      await hooks.context!(next)
      expect(next.messages).toEqual([own, grown]) // ses_c arrived; do not hide it behind ses_a's id
    } finally {
      await dispose?.()
    }
  })

  test("a plain parent keeps its child's report as the trailing message on the wake turn", async () => {
    const { ctx, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("the user's own line")
      const child = line(report("ses_worker", "the summary the host delivered"))
      // First sight: the report arrived and the host admitted it into the parent's inbox.
      await hooks.context!(contextEvent([own, child]))
      // Second sight: the host's wake turn. The report must still be the last, fresh user message, otherwise
      // the trailing-user repair refuses to re-add it and the model gets an old prompt and emits nothing.
      const wake = contextEvent([own, child])
      await hooks.context!(wake)
      expect(wake.messages).toEqual([own, child])
      expect(wake.messages[wake.messages.length - 1]).toEqual(child)
    } finally {
      await dispose?.()
    }
  })

  test("a folded block is still stripped once the session's goal has ended", async () => {
    const directory = repository()
    const { ctx, hooks, storage } = context(directory)
    storage.set("goal/v1/ses_1", {
      version: 1,
      id: "goal_prior",
      sessionID: "ses_1",
      directory,
      condition: "the parser is correct",
      status: "achieved",
      setAt: 1_000_000,
      startedAt: 1_000_000,
      endedAt: 2_000_000,
      reason: "Loop complete.",
      turns: 1,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      history: [],
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const own = line("the user's own line")
      const event = contextEvent([own, folded("ses_a", "ses_b")])
      await hooks.context!(event)
      expect(event.messages).toEqual([own])
    } finally {
      await dispose?.()
    }
  })
})

describe("the generate hook makes evaluator replies text-only (empty-verdict root cause)", () => {
  test("tools are removed and output bounded only on the judge child, never on the working session", async () => {
    const directory = repository()
    // The primary verdict is native; `consensus: 2` + a pinned model is what still spawns the generation child
    // whose generate hook is asserted here (the second vote).
    const { ctx, calls, hooks, storage } = context(directory, { model: "provider/model", evaluator: { consensus: 2 } })
    let release!: (text: string) => void
    let onGenerate!: () => void
    const called = new Promise<void>((resolve) => (onGenerate = resolve))
    const verdict = new Promise<string>((resolve) => (release = resolve))
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    // A pending consensus judge child: the evaluation stays in flight so the hook can be inspected mid-request.
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") onGenerate()
      else void calls.prompts.push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: await verdict } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await called // the judge child is in flight

      const buildEvent = (sessionID = "ses_judge") => ({
        sessionID,
        agent: "evaluator",
        model: {},
        system: [] as any[],
        messages: [] as any[],
        tools: { read: { description: "read", input: {} }, write: { description: "write", input: {} } } as any,
        options: {} as any,
      })
      const during = buildEvent()
      hooks.generate!(during)
      expect(Object.keys(during.tools)).toEqual([]) // no tool call can produce an empty text verdict
      expect(during.options.maxTokens).toBe(4096) // DEFAULTS.evaluator.maxOutputTokens, not any positive budget

      // A user prompt admitted mid-evaluation is a working turn, not a judge: it keeps its tools and budget.
      const parent = buildEvent("ses_1")
      hooks.generate!(parent)
      expect(Object.keys(parent.tools)).toEqual(["read", "write"])
      expect(parent.options.maxTokens).toBeUndefined()

      release(judgeVerdict())
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")

      const after = buildEvent()
      hooks.generate!(after)
      expect(Object.keys(after.tools)).toEqual(["read", "write"]) // ordinary turns keep their tools
      expect(after.options.maxTokens).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("the judge child converges when the host prompt ignores its abort signal (CXXVIII)", () => {
  test("the signal reaches the host prompt, no wake is delivered, and the child persists", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, {
      model: "provider/model",
      // The harness judge child is the only verdict path; its event stream closes with no text.
      evaluator: { mode: "independent", timeoutMs: 80, consensus: 2 },
    })
    let promptSignal: AbortSignal | undefined
    let removed = false
    const reports: any[] = []
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => { removed = true }
    ;(ctx.session as any).synthetic = async (input: any) => void reports.push(input)
    ;(ctx.session as any).prompt = async (input: any, opts?: any) => {
      if (input.sessionID === "ses_judge") {
        promptSignal = opts?.signal
        return new Promise(() => {}) // deliberately never settles — only convergence via `done` may release the judge
      }
      void calls.prompts.push(input)
    }
    let subscriptions = 0
    ;(ctx as any).event = {
      subscribe: async function* () {
        subscriptions++
        if (subscriptions > 1) return // a judge child whose event stream closes with no verdict
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      // A closed judge event stream releases `done` with no text; spawnEvaluator must converge promptly even though
      // the host prompt never settles. The unreadable verdict pauses the goal with a typed verdict error.
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused", 3_000)
      expect(promptSignal).toBeInstanceOf(AbortSignal)
      // The verdict is read from the child's own event stream. The child has no parent link and the plugin admits no
      // completion into the working session — a queued synthetic is still durable input in the parent's inbox.
      expect(reports).toHaveLength(0)
      // Judge children persist and stay navigable (hung) — no `session.remove` on verdict.
      expect(removed).toBe(false)
    } finally {
      await dispose?.()
    }
  })
})

describe("the generate hook strips tools on an inherited-model judge child (CXXVIII pin)", () => {
  test("the child is toolless even though the parent session is no longer marked in-flight", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory, { evaluator: { model: "inherit", consensus: 2 } })
    let judgeStarted!: () => void
    const started = new Promise<void>((resolve) => (judgeStarted = resolve))
    let deliverVerdict!: (text: string) => void
    const verdict = new Promise<string>((resolve) => (deliverVerdict = resolve))
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", parentID: undefined, tokens: {}, model: { providerID: "oc", id: "m" } })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") judgeStarted()
      else void calls.prompts.push(input)
    }
    let subscriptions = 0
    ;(ctx as any).event = {
      subscribe: async function* () {
        subscriptions++
        if (subscriptions > 1) {
          const text = await verdict
          yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: text } }
          yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
          return
        }
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await started
      const eventFor = (sessionID: string) => ({
        sessionID,
        agent: "general",
        model: {},
        system: [] as any[],
        messages: [] as any[],
        tools: { read: { description: "read", input: {} }, write: { description: "write", input: {} } } as any,
        options: {} as any,
      })
      const child = eventFor("ses_judge")
      hooks.generate!(child)
      expect(Object.keys(child.tools)).toEqual([])
      const parent = eventFor("ses_1")
      hooks.generate!(parent)
      expect(Object.keys(parent.tools)).toEqual(["read", "write"])
      deliverVerdict(judgeVerdict())
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")
    } finally {
      await dispose?.()
    }
  })
})

describe("verdicts are delegated to a first-class evaluator agent (CXXX)", () => {
  test("setup registers a visible subagent with the shipped system prompt and deny-all permissions", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const evaluator = calls.agents.find((agent: any) => agent.id === EVALUATOR_AGENT_ID)
      expect(evaluator).toBeDefined()
      expect(evaluator.name).toBe("Evaluator")
      expect(evaluator.description).toContain("/goal condition")
      expect(evaluator.mode).toBe("subagent")
      expect(evaluator.hidden).toBe(false)
      expect(evaluator.color).toBe("#A78BFA") // the shipped accent, not any truthy color
      expect(evaluator.system).toBe(EVALUATOR_SYSTEM_PROMPT)
      expect(evaluator.system).toContain("You are the Evaluator")
      expect(evaluator.permissions).toEqual([{ action: "*", resource: "*", effect: "deny" }])
    } finally {
      await dispose?.()
    }
  })

  test("setup registers a distinct loop planner whose system prompt is not the arm-time distiller", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const loopPlanner = calls.agents.find((agent: any) => agent.id === LOOP_PLANNER_AGENT_ID)
      expect(loopPlanner).toBeDefined()
      expect(loopPlanner.name).toBe("Loop planner")
      expect(loopPlanner.hidden).toBe(true)
      expect(loopPlanner.system).toBe(LOOP_PLANNER_SYSTEM_PROMPT)
      expect(loopPlanner.system).not.toContain("SCOPE: trivial or code")
      expect(loopPlanner.system).not.toContain("exactly two lines")
      expect(loopPlanner.system).toContain("NOT the evaluator")
      expect(loopPlanner.system).toContain("Never emit an evaluator report")
      expect(loopPlanner.system).toContain("Never restate the objective")
      expect(loopPlanner.permissions).toEqual([{ action: "*", resource: "*", effect: "deny" }])
    } finally {
      await dispose?.()
    }
  })

  test("a judge child echoing a stale condition fails closed instead of ruling the goal met", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory)
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID !== "ses_judge") void (calls.prompts as any[]).push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: {
          sessionID: "ses_judge",
          delta: judgeVerdict({ reason: "an unrelated goal was completed in another session", echo: "Verify the anti-dup marker in the installed plugin" }),
        } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      const until = Date.now() + 6000
      while (Date.now() < until && !(storage.get("goal/v1/ses_1") as any)?.reason?.includes("stale condition")) {
        await new Promise((r) => setTimeout(r, 20))
      }
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).not.toBe("achieved")
      expect(record.reason).toContain("stale condition")
    } finally {
      await dispose?.()
    }
  })

  test("a judge child's text landing after the parent goes idle is judged in the same turn (delayed text)", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory)
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID !== "ses_judge") void (calls.prompts as any[]).push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        // The judge finishes shortly after the parent goes idle. The harness reads its text from the child's
        // event stream (not a late parent-transcript report), so the delayed text is still this turn's verdict.
        await new Promise((r) => setTimeout(r, 50))
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict({ reason: "late but fresh" }) } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("achieved")
      expect(record.reason).toContain("late but fresh")
    } finally {
      await dispose?.()
    }
  })

  test("a judge child without a condition echo is still accepted (free-tier models omit it)", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory)
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID !== "ses_judge") void (calls.prompts as any[]).push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict({ body: '{"verdict":"met","reason":"the reply was DONE"}' }) } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")
    } finally {
      await dispose?.()
    }
  })

  test("in the default mode the harness judge subagent child's text is the verdict", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory) // no options: evaluator mode defaults to session
    const created: any[] = []
    const reports: any[] = []
    let judgePrompt = ""
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence: DONE.txt contains exactly ok at current HEAD")]
    ;(ctx.session as any).create = async (input: any) => {
      created.push(input)
      return { id: "ses_judge" }
    }
    ;(ctx.session as any).synthetic = async (input: any) => void reports.push(input)
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") judgePrompt = input.text
      else void calls.prompts.push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict({ reason: "harness judge verdict" }) } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("achieved")
      // The verdict is the judge child's text, parsed through the authoritative contract guard.
      expect(record.reason).toContain("harness judge verdict")

      // One evaluator session per worker: it IS the judge. No second-level child, so no depth-2 host config.
      expect(created).toHaveLength(1)
      expect(created[0]).toMatchObject({ agent: EVALUATOR_AGENT_ID, model: { providerID: "provider", id: "model" } })
      // Parented to the worker: the evaluator stays in the TUI session family and shows in the subagents view.
      expect(created[0].parentID).toBe("ses_1")
      expect(judgePrompt).toContain("<goal-evaluation>")
      expect(judgePrompt).toContain("<condition>the parser is correct</condition>")
      expect(judgePrompt).toContain("<parent-summary>")
      expect(judgePrompt).toContain("fresh evidence: DONE.txt contains exactly ok")
      // No `<subagent>` report is admitted to the working session: the parent must neither see the judge's context
      // nor be pulled into a new turn by a queued synthetic. The outcome stays visible as a non-waking toast.
      expect(reports).toHaveLength(0)
      expect(calls.notices.some((notice: any) => notice.kind === "achieved")).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("harness children share one session.create helper; the met auto-plan folds into the owner", () => {
    const root = join(import.meta.dir, "..", "..")
    const read = (path: string) => readFileSync(join(root, path), "utf8")
    const host = read("src/plugin/setup.ts")
    const child = read("src/host-child.ts")
    const harness = read("src/plugin/harness/index.ts")
    const hooks = read("src/hooks.ts")
    const events = read("src/runtime/events.ts")
    const stripComments = (src: string) => src.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n")
    const code = stripComments(harness) + stripComments(hooks) + stripComments(child) + stripComments(host)
    // One session.create in the shared helper; the evaluator and the met auto-plan planner are both parented
    // to the goal owner, so the plan folds into the owner and the evaluator never judges the planner's report.
    // A future regression to a parentless evaluator child fails this pin.
    expect(code.match(/session\.create\(/g) ?? []).toHaveLength(1)
    expect(code.match(/parentID: sessionID/g) ?? []).toHaveLength(2)
    expect(code).toContain("parentID: ownerSessionID")
    // Every harness child creator carries a parent: if a future change drops one, the count drifts and the
    // evaluator becomes a top-level session that no longer shows in the terminal's subagents view.
    expect(harness.match(/spawnHostChild\(\{/g) ?? []).toHaveLength(3)
    expect(harness.match(/parentID:/g) ?? []).toHaveLength(3)
    // The shared creator requires a parent at compile time and has no conditional / parentless branch, so a
    // standalone judge child cannot be introduced by omitting the field.
    expect(child).toContain("parentID: string")
    expect(child).not.toContain("parentID?: string")
    expect(child).not.toMatch(/\.\.\.\(parentID \?/)
    expect(child).toContain("session.create({ location: host.location, parentID,")
    expect(code).not.toContain("judgeChildBySession")
    expect(code.slice(code.indexOf("const planGoal =")).includes("cache: evaluatorChildBySession")).toBe(true)
    // Both children are dropped from model-bound context by id, not only by agent metadata.
    expect(code).toContain("background().internalAgentOf(id) !== undefined")
    expect(code).toContain("return !hadGoal || (live && fresh)")
    // The digest still excludes harness-child reports so the judge scores fresh work, not the child's own words.
    expect(harness).toContain("!isPluginReport(message) && !isInternalChildReport(message)")
    expect(code).toContain("cache.set(sessionID, id)")
    expect(code).toContain("cache.get(sessionID)")
    expect(code).toContain("evaluatorChildBySession.clear()")
    expect(code).not.toContain("judgeChildBySession.clear()")
    // Every harness child registers its id + agent identity once, centrally in the shared child helper, so a
    // verdict or arm cannot self-defer behind plugin machinery. The arm-time planner overrides the tag because
    // the event router only suppresses evaluator completions.
    expect(code).toContain("agentID: EVALUATOR_AGENT_ID")
    expect(code).toContain("noteInternal(id, internalAgent ?? agentID)")
    expect(code).toContain("internalAgent: PLANNER_AGENT_ID")
    // The event router must drop the loop planner's folded completion in both sessions, or a new judge
    // spawns over the planner's summary instead of the arm consuming it directly.
    expect(events).toContain("internalAgent === LOOP_PLANNER_AGENT_ID")
    expect(code).toContain("evaluatorContext(sessionID, signal)")
    const judgeBody = code.slice(code.indexOf("const spawnEvaluator ="), code.indexOf("const evaluatorContext ="))
    expect(judgeBody).not.toContain("session.synthetic")
    expect(judgeBody).not.toContain("Goal Achieved.")
    expect(code).not.toContain("session.remove")
    expect(code.match(/delivery: "queue"/g) ?? []).toHaveLength(0)
    expect(code.match(/resume: false/g) ?? []).toHaveLength(0)
    expect(code).toContain("isSubagentReport(m.metadata, EVALUATOR_AGENT_ID)")
    expect(code).toContain("isSubagentReport(m.metadata, PLANNER_AGENT_ID)")
    // One arm() in the shared command kernel distils the raw body; that one text is both the kickoff and the
    // armed condition, and the requester's own words survive only as a provenance line. The raw /loop
    // directive keeps its own arm() in the loop command's folder, so both surfaces are pinned where they live.
    expect(read("src/plugin/commands/shared.ts") + read("src/plugin/goal-loop/raw-directive.ts")).toContain("await arm({")
    expect(harness).toContain("condition: text,")
    expect(harness).toContain("provenanceLine(text, input.raw)")
    expect(read("src/plugin/goal-loop/raw-directive.ts")).toContain("setKickoff: (text) => { event.prompt.text = text }")
    expect(read("opencode.json.example")).not.toContain("subagent_depth")
    // The native-report ingestion helpers belonged to the removed worker-delegation path.
    const agent = read("src/core/evaluator-agent.ts")
    expect(agent).not.toContain("findNativeReport")
    expect(agent).not.toContain("parseSubagentReport")
  })

  test("loop summarizer and next-goal planner reuse the evaluator subagent child", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory)
    const created: any[] = []
    let judgePrompts = 0
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async (input: any) => {
      created.push(input)
      return { id: "ses_judge" }
    }
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") judgePrompts++
      else void calls.prompts.push(input)
    }
    const tick = () => new Promise((r) => setImmediate(r))
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await tick()
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await tick()
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        while (judgePrompts < 1) await tick()
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict({ reason: "iteration done" }) } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
        while (judgePrompts < 2) await tick()
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: "iteration 1 summary" } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
        while (judgePrompts < 3) await tick()
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: "LOOP_COMPLETE" } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
        await new Promise(() => {}) // keep the stream open; the plugin aborts each subscription on dispose
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const loop = calls.commands.find((command: any) => command.name === "loop")
      await loop.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => judgePrompts >= 3, 3_000)
      // One parented evaluator session serves the verdict and summary; on `met` its auto-hook spawns a
      // nested planner child whose report folds into the goal owner, never back into the evaluator.
      expect(created).toHaveLength(2)
      expect(created[0]).toMatchObject({ agent: EVALUATOR_AGENT_ID, parentID: "ses_1" })
      expect(created[1]).toMatchObject({ agent: LOOP_PLANNER_AGENT_ID })
      expect(created[1].parentID).toBe("ses_1")
      // The event router drops the completion wake; loop advances carry the next iteration's steer.
      const completionReports = calls.prompts.filter((p: any) => p.metadata?.source === "subagent")
      expect(completionReports).toHaveLength(0)
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.loopHistory?.length === 1, 3_000)
    } finally {
      await dispose?.()
    }
  })

  test("a foreign or unreadable judge child text throws a typed verdict error instead of ruling the goal met", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory)
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        // A cached completion from another rubric: `status` instead of the authoritative `verdict` key.
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: '{"status":"met","reason":"other rubric"}' } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused")
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("paused")
      expect(record.reason).toContain("no authoritative verdict")
    } finally {
      await dispose?.()
    }
  })
})

describe("a failed evaluator subagent keeps its provider classification (CXXXI)", () => {
  test("a judge child failing on the provider's free-usage gate pauses the goal instead of retrying as an unreadable verdict", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, {
      evaluator: { mode: "independent", model: "provider/model" },
      maxRetries: 1,
    })
    // The harness judge child failed on the provider's free-usage gate, so its execution reports the 429 message
    // instead of a verdict JSON. spawnEvaluator classifies it and the controller pauses with resume guidance.
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.execution.failed", data: { sessionID: "ses_judge", error: "Free usage limit reached. Subscribe to OpenCode Go to keep going. (HTTP 429)" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused")
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("paused")
      expect(record.pauseCause).toBe("usage_limit")
      expect(record.reason).toContain("usage limit")
      expect(record.reason).toContain("resume")
    } finally {
      await dispose?.()
    }
  })

  test("a structured 429 with a generic message still pauses the goal (status is not flattened away)", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, {
      evaluator: { mode: "independent", model: "provider/model" },
      maxRetries: 1,
    })
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    // A provider quota error is an object. Its 429 lives in `status`, not in the message text ("slow down").
    // asEvaluatorError must preserve the structured signal for isUsageLimitError to see it.
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.execution.failed", data: { sessionID: "ses_judge", error: { status: 429, type: "provider.free-limit", message: "slow down" } } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused")
      expect((storage.get("goal/v1/ses_1") as any)?.pauseCause).toBe("usage_limit")
    } finally {
      await dispose?.()
    }
  })

  test("a structured non-quota error that merely mentions a limit does not pause as usage_limit", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, {
      evaluator: { mode: "independent", model: "provider/model" },
      maxRetries: 3,
    })
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.execution.failed", data: { sessionID: "ses_judge", error: { status: 500, type: "Error", message: "rate limit settings are documented at example.com" } } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "active")
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("active")
      expect(record.pauseCause).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("the harness judge prompt carries a clean evidence contract (CXXXII)", () => {
  test("only this turn's fresh tool evidence reaches the parent-linked judge rubric", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory)
    let judgePrompt = ""
    ;(ctx.session as any).context = async () => [
      { type: "user", text: "fix the failing tests" },
      {
        type: "synthetic",
        text: '<subagent sessionID="ses_old" state="completed" description="Judge goal condition">{"verdict":"not_met","reason":"fix the failing tests"}</subagent>',
        metadata: { source: "subagent", agent: "evaluator" },
      },
      { type: "synthetic", text: '<goal-continuation turn="1">Evaluator: goal-loop was created, planned, or installed</goal-continuation>' },
      {
        type: "assistant",
        content: [{ type: "tool", name: "bash", state: { status: "completed", input: { command: "bun test" }, content: [{ type: "text", text: "12 pass 0 fail" }] } }],
      },
    ]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") judgePrompt = input.text
      else void calls.prompts.push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict() } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => judgePrompt.length > 0)
      expect(judgePrompt).toContain("<goal-evaluation>")
      expect(judgePrompt).toContain("<original-goal>")
      expect(judgePrompt).toContain("<condition>the parser is correct</condition>")
      expect(judgePrompt).toContain("<parent-summary>")
      expect(judgePrompt).toContain("command: bun test")
      expect(judgePrompt).not.toContain('{"command"')
      expect(judgePrompt).toContain("</goal-evaluation>")
      // The old raw-transcript digest carried prior verdicts about other conditions; a small model judged those
      // instead of the armed one. Only the worker's fresh tool evidence may reach the judge.
      expect(judgePrompt).not.toContain("fix the failing tests")
      expect(judgePrompt).not.toContain("goal-loop was created, planned, or installed")
      expect(judgePrompt).not.toContain("<subagent")
      // The scope guard makes the single original goal unambiguous.
      expect(judgePrompt).toContain("The only condition that exists for this verdict is the text inside <condition>")
      expect(judgePrompt).not.toContain("<conversation>")

      // The prompt hook no longer enriches delegated children — the harness owns the rubric. Every other prompt,
      // including a child's, is left untouched.
      const childEvent: any = { sessionID: "ses_child", prompt: { text: "arbitrary child prompt" } }
      await hooks.prompt!(childEvent)
      expect(childEvent.prompt.text).toBe("arbitrary child prompt")
      const workingEvent: any = { sessionID: "ses_1", prompt: { text: "keep going" } }
      await hooks.prompt!(workingEvent)
      expect(workingEvent.prompt.text).toBe("keep going")
    } finally {
      await dispose()
    }
  })
})

describe("judge and planner child prompts must wake their own execution (CXLII P0)", () => {
  test("the judge child is prompted with { sessionID, text } and no resume opt-out before its verdict lands", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence: bun run check green at current HEAD")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    const judgeCalls: any[] = []
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") judgeCalls.push(input)
      else void calls.prompts.push(input)
    }
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict() } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved")
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")
      expect(judgeCalls.length).toBe(1)
      expect(judgeCalls[0]).toMatchObject({ sessionID: "ses_judge" })
      expect(typeof judgeCalls[0].text).toBe("string")
      expect(judgeCalls[0].text).toContain("<goal-evaluation>")
      // The host only wakes execution when resume !== false. A judge admitted with a resume opt-out never runs,
      // so no terminal event arrives and the verdict only survives via the external timeout — this pin fails there.
      expect("resume" in judgeCalls[0]).toBe(false)
      expect(judgeCalls[0].resume).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("the planner is a child of the worker, prompted without a resume opt-out, and never delivers early", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory, { model: "provider/model" })
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    try {
      ;(ctx.session as any).context = async () => [evidence("fresh evidence: bun run check green at current HEAD")]
      ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
      const created: any[] = []
      ;(ctx.session as any).create = async (input: any) => {
        created.push(input)
        return { id: input.agent === EVALUATOR_AGENT_ID || input.agent === PLANNER_AGENT_ID ? "ses_child" : "ses_judge" }
      }
      const childCalls: any[] = []
      ;(ctx.session as any).prompt = async (input: any) => {
        if (input.sessionID === "ses_child" || input.sessionID === "ses_child") childCalls.push(input)
        else void calls.prompts.push(input)
      }
      // Hold the planner's terminal event: while planning is in flight — even well past a minute — neither the
      // host nor the plugin may deliver the user's kickoff into the working session.
      let releasePlan!: () => void
      const planGate = new Promise<void>((resolve) => { releasePlan = resolve })
      let subscriptions = 0
      const tick = () => new Promise((r) => setImmediate(r))
      // One child session serves the arm plan and the verdict. Subscriptions: event pump, plan, verdict.
      ;(ctx as any).event = {
        subscribe: () => {
          const mine = ++subscriptions
          if (mine === 1) return (async function* () {
            // The event pump routes the whole stream to the controller: the worker turn is judged from here.
            for (let i = 0; i < 1000 && !childCalls.some((c) => c.sessionID === "ses_child"); i++) await tick()
            await planGate
            yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "the parser is correct\nSCOPE: code" } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
            for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
            yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
            await tick()
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
            yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: judgeVerdict({ verdict: "not_met" }) } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
            await new Promise(() => {})
          })()
          if (mine === 2) return (async function* () {
            for (let i = 0; i < 1000 && !childCalls.some((c) => c.sessionID === "ses_child"); i++) await tick()
            await planGate
            yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "the parser is correct\nSCOPE: code" } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
            for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
            yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
            await tick()
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
            await new Promise(() => {})
          })()
          return (async function* () {
            yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: judgeVerdict({ verdict: "not_met" }) } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
            await new Promise(() => {})
          })()
        },
      }
      const dispose = await (plugin as any).setup(ctx)
      try {
        const goal = calls.commands.find((command: any) => command.name === "goal")
        const executing = goal.execute({ sessionID: "ses_1", prompt: { text: "raw goal body pasted by a user\nplus a second pasted line" }, delivery: "steer" })
        await waitFor(() => childCalls.length >= 1)
        // The planner is still running: no user message, directive or completion may reach the parent yet.
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_1")).toHaveLength(0)
        releasePlan()
        await executing
        // not_met keeps the goal live, so a planner completion report is admitted to the working transcript.
        await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "active")
        const plannerCall = childCalls.find((c) => c.sessionID === "ses_child")
        expect(plannerCall).toBeDefined()
        expect(typeof plannerCall.text).toBe("string")
        expect(plannerCall.text).toContain("<raw>")
        // Same P0 pin as the judge: no resume opt-out may suppress the planner child's execution.
        expect("resume" in plannerCall).toBe(false)
        expect(plannerCall.resume).toBeUndefined()
        // The planner shares the parented evaluator child: the harness consumes the plan from this child's own
        // event stream to arm the goal; the folded completion turn is dropped by the wake guard.
        await waitFor(() => childCalls.length >= 2)
        // One child session for the whole goal: the arm plan and the verdict share it, no planner-only session.
        expect(created).toHaveLength(1)
        expect(created[0]).toMatchObject({ agent: EVALUATOR_AGENT_ID, parentID: "ses_1" })
        // No queued synthetic is admitted to the working session (a synthetic is durable parent-inbox input).
        expect(calls.prompts.some((p: any) => p.metadata?.agent === PLANNER_AGENT_ID)).toBe(false)
        expect(calls.prompts.some((p: any) => p.type === "synthetic" || p.metadata?.source === "subagent")).toBe(false)
        // The distilled text is both the kickoff condition and the armed condition; the requester's own words
        // survive only as one provenance line in front of the directive, never as a competing kickoff.
        const kickoff = calls.prompts.find((p: any) => p.sessionID === "ses_1")
        expect(kickoff?.text).toContain("the parser is correct")
        expect(kickoff?.text.split("\n")[0]).toBe("Original request (provenance only): raw goal body pasted by a user plus a second pasted line")
        expect(kickoff?.text).not.toContain("raw goal body pasted by a user\nplus a second pasted line")
        expect((storage.get("goal/v1/ses_1") as any)?.condition).toBe("the parser is correct")
        // Regression: the host's planner completion stays in the parent transcript beside the raw request, even
        // though the planner is a harness child registered by id. Both children are single-level (no depth-2).
        const line = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
        const raw = line("raw goal body pasted by a user")
        const report = line('<background-result kind="subagent" sessionID="ses_child" state="completed" description="Evaluator">Condition: the parser is correct</background-result>')
        const contextEvent: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [raw, report], tools: {}, options: {} }
        await hooks.context!(contextEvent)
        expect(contextEvent.messages).toEqual([raw, report])
      } finally {
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  })
})

describe("the raw goal is delivered only after the planner is really done", () => {
  test("a long planner run is not cut off by a timer; its report lands only after the child finishes", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    const previousEnv = process.env.NODE_ENV
    const originalTimeout = AbortSignal.timeout
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    // If any planner countdown remains, shortening it here makes the regression fail fast instead of after 30s.
    ;(AbortSignal as any).timeout = (ms: number) => originalTimeout.call(AbortSignal, ms === 30_000 ? 10 : ms)
    try {
      ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
      ;(ctx.session as any).create = async () => ({ id: "ses_child" })
      const childCalls: any[] = []
      let childSignal: AbortSignal | undefined
      ;(ctx.session as any).prompt = async (input: any, options: any) => {
        if (input.sessionID === "ses_child") {
          childCalls.push(input)
          childSignal = options?.signal
        } else void calls.prompts.push(input)
      }
      let releasePlan!: () => void
      const planGate = new Promise<void>((resolve) => { releasePlan = resolve })
      const tick = () => new Promise((r) => setImmediate(r))
      let subscriptions = 0
      ;(ctx as any).event = {
        subscribe: () => {
          const mine = ++subscriptions
          if (mine === 1) return (async function* () { await new Promise(() => {}) })()
          if (mine === 2) return (async function* () {
            for (let i = 0; i < 1000 && !childCalls.some((c) => c.sessionID === "ses_child"); i++) await tick()
            await planGate
            yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "the refined condition\nSCOPE: code" } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
            for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
            yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
            await new Promise(() => {})
          })()
          return (async function* () { await new Promise(() => {}) })()
        },
      }
      const dispose = await (plugin as any).setup(ctx)
      try {
        const goal = calls.commands.find((command: any) => command.name === "goal")
        const executing = goal.execute({ sessionID: "ses_1", prompt: { text: "raw pasted goal body\nwith a second pasted line" }, delivery: "steer" })
        for (let i = 0; i < 1000 && childSignal === undefined; i++) await tick()
        // Well past the old soft budget: no countdown may cancel the child's generation, warn the user,
        // or release the raw kickoff before the evaluator has produced its summary report.
        await new Promise((r) => setTimeout(r, 50))
        expect(childSignal?.aborted).toBe(false)
        expect(calls.notices.some((n: any) => typeof n.message === "string" && n.message.includes("taking longer than expected"))).toBe(false)
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_1")).toHaveLength(0)
        expect(storage.has("goal/v1/ses_1")).toBe(false)
        // Delivery follows the child's own terminal event, not a timer.
        releasePlan()
        await executing
        expect((storage.get("goal/v1/ses_1") as any)?.condition).toBe("the refined condition")
        // The distilled condition rides the directive; the raw request is only a leading provenance line.
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_1")[0].text).toContain("the refined condition")
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_1")[0].text.split("\n")[0]).toBe("Original request (provenance only): raw pasted goal body with a second pasted line")
      } finally {
        await dispose?.()
      }
    } finally {
      ;(AbortSignal as any).timeout = originalTimeout
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })

  test("a dropped planner event stream re-subscribes instead of delivering the raw kickoff", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    const previousEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
      ;(ctx.session as any).create = async () => ({ id: "ses_child" })
      const childCalls: any[] = []
      ;(ctx.session as any).prompt = async (input: any) => {
        if (input.sessionID === "ses_child") childCalls.push(input)
        else void calls.prompts.push(input)
      }
      let subscribers = 0
      let releasePlan!: () => void
      const planGate = new Promise<void>((resolve) => { releasePlan = resolve })
      const tick = () => new Promise((r) => setImmediate(r))
      ;(ctx as any).event = {
        subscribe: async function* () {
          const mine = ++subscribers
          for (let i = 0; i < 1000 && !childCalls.some((c) => c.sessionID === "ses_child"); i++) await tick()
          if (mine === 1) {
            // Stream drops mid-plan, before any terminal event. The old code treated this as completion.
            yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "{" } }
            return
          }
          await planGate
          yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "the later condition\nSCOPE: code" } }
          yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
          for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
          yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
          yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
          for (let i = 0; i < 1000; i++) await tick()
        },
      }
      const dispose = await (plugin as any).setup(ctx)
      try {
        const goal = calls.commands.find((command: any) => command.name === "goal")
        const executing = goal.execute({ sessionID: "ses_1", prompt: { text: "raw pasted goal body\nwith a second pasted line" }, delivery: "steer" })
        await waitFor(() => subscribers >= 2)
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_1")).toHaveLength(0)
        releasePlan()
        await executing
        expect((storage.get("goal/v1/ses_1") as any)?.condition).toBe("the later condition")
      } finally {
        await dispose?.()
      }
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })
})

describe("harness-owned child reports reach the worker like normal subagent work", () => {
  test("a live session keeps a child report by id while still dropping a repeat", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory)
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence: the file contains ok")]
    ;(ctx.session as any).create = async (input: any) => ({ id: input.agent === EVALUATOR_AGENT_ID ? "ses_judge" : "ses_planner" })
    let judged = false
    ;(ctx.session as any).prompt = async (input: any) => {
      if (input.sessionID === "ses_judge") judged = true
      else void calls.prompts.push(input)
    }
    const tick = () => new Promise((r) => setImmediate(r))
    ;(ctx as any).event = {
      subscribe: async function* () {
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await tick()
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await tick()
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
        for (let i = 0; i < 1000 && !judged; i++) await tick()
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict({ verdict: "not_met" }) } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
        await new Promise(() => {}) // keep the stream open; the plugin aborts each subscription on dispose
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => judged && (storage.get("goal/v1/ses_1") as any)?.status === "active")
      const line = (text: string) => ({ role: "user", content: [{ type: "text", text }] })
      const own = line("the user's own line")
      const internal = line('<background-result kind="subagent" sessionID="ses_judge" state="completed">verdict echo</background-result>')
      const worker = line('<background-result kind="subagent" sessionID="ses_worker" state="completed">worker done</background-result>')
      const event: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [own, internal, worker], tools: {}, options: {} }
      await hooks.context!(event)
      // The evaluator child is an ordinary subagent of the worker: its report stays in the parent transcript on
      // first sight even without agent metadata. A later copy of the same report is deduped away.
      expect(event.messages).toEqual([own, internal, worker])
      await hooks.context!(event)
      expect(event.messages).toEqual([own])
    } finally {
      await dispose?.()
    }
  })
})

describe("/reset-context drops context in place", () => {
  test("the command compacts the same session and the hook installs an empty checkpoint", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      expect(command).toBeDefined()
      expect(command.description).toContain("same session ID")
      await command.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })
      // The host is asked to compact this session — no new session is created.
      expect(calls.compacts).toEqual(["ses_1"])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      // An empty checkpoint replays with no conversation messages: a cold-start context with the same
      // session ID, and no native window to trigger the upstream "Provider compaction" divider.
      expect(event.result?.summary).toBe("")
      expect(event.result?.native).toBeUndefined()
      expect(event.result?.metadata).toEqual({ recent: "" })
      expect(calls.notices.some((notice: any) => notice.message.includes("no conversation history"))).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("an optional recap becomes the only carried-forward checkpoint", async () => {
    const { ctx, calls, hooks } = context(repository())
    const recap = [
      "STATE: wt/reset-context-recap-handoff, wiring recap into /reset-context",
      "DIAGNOSIS: commands.ts set an empty string; hooks.ts copied it to an empty summary",
      "MODEL: the slash command can carry the same five-field handoff as the tool",
      "ACTION: built and verified on the lease branch",
      "NEXT: merge and keep the plain no-argument cold path",
    ].join("\n")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      expect(command.description).toContain("STATE:")
      expect(command.description).toContain("NEXT:")
      await command.execute({ sessionID: "ses_1", prompt: { text: recap }, delivery: "steer" })
      expect(calls.compacts).toEqual(["ses_1"])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result?.summary).toBe(recap)
      expect(event.result?.native).toBeUndefined()
      expect(event.result?.metadata).toEqual({ recent: "" })
      expect(calls.notices.some((notice: any) => notice.message.includes("only your recap"))).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("an oversized recap refuses before marking or compacting", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      let threw = false
      try {
        await command.execute({ sessionID: "ses_1", prompt: { text: "x".repeat(601) }, delivery: "steer" })
      } catch {
        threw = true
      }
      expect(threw).toBe(true)
      expect(calls.compacts).toEqual([])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("the override is consumed once, so a later automatic compaction keeps the harness summary", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      await command.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })
      const first: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(first)
      expect(first.result?.native).toBeUndefined()
      expect(first.result?.metadata).toEqual({ recent: "" })
      const second: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(second)
      expect(second.result).toBeUndefined()
      const other: any = { sessionID: "ses_other", result: undefined }
      await hooks.compaction!(other)
      expect(other.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("goal_reset_context carries a bounded handoff", () => {
  const recap = [
    "STATE: wt/reset-context-self-serve, implementing the agent-callable reset tool",
    "DIAGNOSIS: src/index.ts:75 COLD_REPLAY was empty; src/hooks.ts:53 consumed the mark",
    "MODEL: agent writes the recap; hook copies it into a per-session checkpoint",
    "ACTION: added goal_reset_context next to goal_msg_send",
    "NEXT: run bun run check, submit, then merge-next",
  ].join("\n")

  test("registers beside goal_msg_send with a short required recap argument", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const names = calls.tools.map((tool: any) => tool.name)
      expect(names).toContain("goal_msg_send")
      expect(names).toContain("goal_reset_context")
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      expect(tool.input.required).toContain("recap")
      expect(tool.description.split(". ").filter(Boolean).length).toBeLessThanOrEqual(2)
    } finally {
      await dispose?.()
    }
  })

  test("enforces the line and char caps without marking or compacting", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      const manyLines = Array.from({ length: RECAP_MAX_LINES + 1 }, (_, i) => `STATE: line ${i}`).join("\n")
      const overLines = await tool.execute({ recap: manyLines }, { sessionID: "ses_1" })
      expect(overLines.content).toContain("too long")
      const manyChars = "x".repeat(RECAP_MAX_CHARS + 1)
      const overChars = await tool.execute({ recap: manyChars }, { sessionID: "ses_1" })
      expect(overChars.content).toContain("too long")
      const empty = await tool.execute({ recap: "  " }, { sessionID: "ses_1" })
      expect(empty.content).toContain("non-empty")
      expect(calls.compacts).toEqual([])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("installs the recap as the only carried-forward checkpoint, once, without re-arming", async () => {
    const { ctx, calls, hooks, storage } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      await tool.execute({ recap }, { sessionID: "ses_1" })
      expect(calls.compacts).toEqual(["ses_1"])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result.summary).toBe(recap)
      expect(event.result.metadata).toEqual({ recent: "" })
      expect(event.result.native).toBeUndefined()
      // A per-session copy, never a mutation of the shared constant.
      expect(COLD_REPLAY.summary).toBe("")
      expect(COLD_REPLAY.metadata.recent).toBe("")
      // The mark is one-shot; a later ordinary compaction keeps the harness summary.
      const second: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(second)
      expect(second.result).toBeUndefined()
      // The tool never arms a goal or injects a continuation prompt.
      expect(calls.prompts).toEqual([])
      expect([...storage.keys()]).toEqual([])
    } finally {
      await dispose?.()
    }
  })

  test("a marked session with a recap leaves other sessions and the command path untouched", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      await tool.execute({ recap }, { sessionID: "ses_1" })
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      await command.execute({ sessionID: "ses_2", prompt: { text: "" }, delivery: "steer" })
      expect(calls.compacts).toEqual(["ses_1", "ses_2"])
      const first: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(first)
      expect(first.result.summary).toBe(recap)
      const plain: any = { sessionID: "ses_2", result: undefined }
      await hooks.compaction!(plain)
      expect(plain.result.summary).toBe("")
      expect(plain.result.metadata).toEqual({ recent: "" })
      const other: any = { sessionID: "ses_other", result: undefined }
      await hooks.compaction!(other)
      expect(other.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("a failed compact clears the mark so a later compaction keeps its summary", async () => {
    const { ctx, calls, hooks } = context(repository())
    ;(ctx.session as any).compact = async () => { throw new Error("compact failed") }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      let threw = false
      try {
        await tool.execute({ recap }, { sessionID: "ses_1" })
      } catch {
        threw = true
      }
      expect(threw).toBe(true)
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("restore cannot outlive plugin teardown", () => {
  test("a restore still awaiting storage does not write after dispose", async () => {
    const directory = repository()
    const { ctx, storage } = context(directory)
    const record = {
      version: 1,
      id: "goal_restored",
      sessionID: "ses_1",
      directory,
      condition: "the parser is correct",
      status: "active",
      setAt: 1_000_000,
      startedAt: 1_000_000,
      turns: 1,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      history: [],
      pendingEvaluation: { phase: "evaluate", condition: "the parser is correct", turn: 1, tools: [] },
    }
    storage.set("goal/v1/ses_1", structuredClone(record))
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    ;(ctx.storage as any).scan = async () => {
      await gate
      return { entries: [{ key: "goal/v1/ses_1", value: structuredClone(record) }] }
    }
    const dispose = await (plugin as any).setup(ctx)
    let writes = 0
    const originalSet = ctx.storage.set
    ;(ctx.storage as any).set = async (key: string, value: unknown) => {
      writes++
      return originalSet(key, value)
    }
    // Teardown begins while restore is parked on the scan. Release the gate shortly afterwards:
    // a correct disposer waits for restore and all writes land before it resolves.
    const disposing = dispose()
    setTimeout(() => release(), 20)
    await disposing
    const writesAtTeardown = writes
    await new Promise((r) => setTimeout(r, 50))
    // Without awaiting restore, adopt + resumePendingEvaluations commit after dispose's flush.
    expect(writes).toBe(writesAtTeardown)
  })
})

describe("agent-to-agent messaging (enabled with the plugin)", () => {
  const toolContext = (sessionID: string) => ({
    sessionID,
    agent: "goal-loop",
    messageID: "msg_messaging",
    id: "call_messaging",
    signal: new AbortController().signal,
    progress: async () => {},
  })

  test("the plugin registers both messaging tools while it is enabled", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const names = calls.tools.map((tool: any) => tool.name)
      expect(names).toContain("goal_msg_send")
      expect(names).toContain("goal_msg_read")
    } finally {
      await dispose()
    }
  })

  test("a worker sends as its parent and the recipient's parent reads and replies", async () => {
    const { ctx, calls, sessionParents, storage } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect(send).toBeDefined()
      expect(read).toBeDefined()

      await send.execute({ to: "ses_parent_B", text: "question from A" }, toolContext("ses_worker_A"))
      // The message lands in the recipient parent's inbox, tagged with the sender parent's id.
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
      expect(storage.has("goal/msg/v1/ses_parent_A")).toBe(false)

      const forB = await read.execute({}, toolContext("ses_worker_B"))
      expect(forB.content).toContain("question from A")
      expect(forB.content).toContain("ses_parent_A")
      // Reading drains: a second read sees nothing.
      expect((await read.execute({}, toolContext("ses_worker_B"))).content).toContain("No messages")

      await send.execute({ to: "ses_parent_A", text: "answer from B" }, toolContext("ses_worker_B"))
      const forA = await read.execute({}, toolContext("ses_worker_A"))
      expect(forA.content).toContain("answer from B")
      expect(forA.content).toContain("ses_parent_B")
    } finally {
      await dispose()
    }
  })

  test("the unread hint appears for the addressed parent and clears after a read", async () => {
    const { ctx, calls, hooks, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      await send.execute({ to: "ses_parent_B", text: "ping" }, toolContext("ses_worker_A"))

      const event = () => ({ sessionID: "ses_worker_B", agent: "goal-loop", system: [] as any[], messages: [] as any[], model: { providerID: "test" } })
      const before = event()
      await hooks.context!(before)
      expect(before.system.some((s: any) => String(s.text).includes("unread agent message"))).toBe(true)

      await read.execute({}, toolContext("ses_worker_B"))
      const after = event()
      await hooks.context!(after)
      expect(after.system.some((s: any) => String(s.text).includes("unread agent message"))).toBe(false)
    } finally {
      await dispose()
    }
  })

  /** Feed host events into the real event pump; the peer signal is derived from session.created. */
  const withSessions = async (sessions: ReadonlyArray<{ id: string; parent?: string }>, fn: (world: ReturnType<typeof context>) => Promise<void>) => {
    const world = context(repository())
    const { ctx, sessionParents } = world
    for (const s of sessions) if (s.parent) sessionParents.set(s.id, s.parent)
    const pending: any[] = sessions.map((s) => ({ type: "session.created", data: { sessionID: s.id, parentID: s.parent } }))
    let live = true
    ;(ctx as any).event = {
      subscribe: async function* () {
        while (live) {
          const next = pending.shift()
          if (next) yield next
          else await new Promise((r) => setImmediate(r))
        }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
      await fn(world)
    } finally {
      live = false
      await dispose()
    }
  }

  test("a worker sees the messaging hint only when another parent is alive, with no message bodies", async () => {
    const sessions = [
      { id: "ses_parent_A" }, { id: "ses_worker_A", parent: "ses_parent_A" },
      { id: "ses_parent_B" }, { id: "ses_worker_B", parent: "ses_parent_B" },
    ]
    await withSessions(sessions, async ({ calls, hooks }) => {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "secret body that must not ride context" }, toolContext("ses_worker_A"))
      const event = { sessionID: "ses_worker_A", agent: "build", system: [] as any[], messages: [] as any[], model: {}, tools: {}, options: {} }
      await hooks.context!(event)
      const text = JSON.stringify(event.system)
      expect(text).toContain(PEER_PARENTS_HINT)
      expect(text).toContain("goal_msg_send")
      expect(text).toContain("goal_msg_read")
      // The unread nudge and the peer line are each a single static line; no body, no peer ids.
      expect(text).not.toContain("secret body that must not ride context")
      expect(text).not.toContain("ses_parent_B")
    })
    await withSessions(sessions.slice(0, 2), async ({ hooks }) => {
      const event = { sessionID: "ses_worker_A", agent: "build", system: [] as any[], messages: [] as any[], model: {}, tools: {}, options: {} }
      await hooks.context!(event)
      expect(JSON.stringify(event.system)).not.toContain(PEER_PARENTS_HINT)
    })
  })

  test("an ack-only message is stored and readable but never wakes the recipient", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await send.execute({ to: "ses_parent_B", text: "Confirmed — thread closed", ack: true }, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("ack (no wake)")
      // Durable and visible to the reader, but no wake prompt: acks can no longer ping-pong.
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(0)
      const forB = await read.execute({}, toolContext("ses_worker_B"))
      expect(forB.content).toContain("(ack)")
      expect(forB.content).toContain("Confirmed — thread closed")

      // A real message after the ack was drained still wakes normally.
      await send.execute({ to: "ses_parent_B", text: "new work" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text).toBe(MESSAGE_WAKE_TEXT)
    } finally {
      await dispose()
    }
  })

  test("an ack leaves a pending wake retry intact for the next real message", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const original = ctx.session.prompt
    const attempts: any[] = []
    let failOnce = true
    ;(ctx as any).session.prompt = async (input: any) => {
      attempts.push(input)
      if (input.sessionID === "ses_worker_B") throw new Error("worker session ended")
      if (input.sessionID === "ses_parent_B" && failOnce) {
        failOnce = false
        throw new Error("host temporarily unavailable")
      }
      return original(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const first = await send.execute({ to: "ses_worker_B", text: "first" }, toolContext("ses_worker_A"))
      expect(first.content).toContain("wake failed")
      const ownerAttempts = () => attempts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(ownerAttempts()).toHaveLength(1)
      // The ack neither retries the failed wake nor consumes the pending retry.
      await send.execute({ to: "ses_parent_B", text: "acknowledged", ack: true }, toolContext("ses_worker_A"))
      expect(ownerAttempts()).toHaveLength(1)
      await read.execute({}, toolContext("ses_worker_B"))
      const second = await send.execute({ to: "ses_worker_B", text: "second" }, toolContext("ses_worker_A"))
      expect(second.content).not.toContain("wake failed")
      expect(ownerAttempts()).toHaveLength(2)
    } finally {
      await dispose()
    }
  })

  test("a message to the judge child goes through a wrapped request, not a tool-calling wake", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_judge", "ses_owner")
    // Seed the reused judge child for worker ses_owner; the reply path finds it by child id.
    const { evaluatorChildBySession } = await import("../../src/harness.ts")
    evaluatorChildBySession.set("ses_owner", "ses_judge")
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).get = async () => ({ id: "ses_judge", model: { providerID: "provider", id: "model" }, tokens: {} })
    let delivered = false
    ;(ctx as any).event = {
      subscribe: async function* () {
        yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: "the answer is 42" } }
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
        delivered = true
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const result = await send.execute({ to: "ses_judge", text: "what is the answer?" }, toolContext("ses_owner"))
      expect(String(result.content)).toContain("Judge replied")
      // No tool-calling wake was injected, and the judge prompt carried the wrapped body.
      expect(calls.prompts.some((p: any) => p.text === MESSAGE_WAKE_TEXT)).toBe(false)
      const judgePrompt = calls.prompts.find((p: any) => p.sessionID === "ses_judge")
      expect(judgePrompt?.text).toContain("<goal-message")
      expect(judgePrompt?.text).toContain("what is the answer?")
      expect(delivered).toBe(true)
    } finally {
      evaluatorChildBySession.delete("ses_owner")
      await dispose?.()
    }
  })

  test("a message wakes its parent even when earlier mail is still unread", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      expect(send).toBeDefined()
      await send.execute({ to: "ses_parent_B", text: "first" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text).toBe(MESSAGE_WAKE_TEXT)
      expect(wakes[0].delivery).toBe("steer")
      expect(wakes[0].text).not.toContain("first")

      // Unread mail must not suppress a later wake: a lost wake would otherwise strand the mailbox forever.
      await send.execute({ to: "ses_parent_B", text: "second" }, toolContext("ses_worker_A"))
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(2)
    } finally {
      await dispose()
    }
  })

  test("a message steers a wake into a parent that is already executing instead of dropping it", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    let live = true
    const pending: any[] = [{ type: "session.execution.started", data: { sessionID: "ses_parent_B" } }]
    ;(ctx as any).event = {
      subscribe: async function* () {
        while (live) {
          const next = pending.shift()
          if (next) yield next
          else await new Promise((r) => setImmediate(r))
        }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "busy" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text).toBe(MESSAGE_WAKE_TEXT)
      expect(wakes[0].delivery).toBe("steer")
    } finally {
      live = false
      await dispose()
    }
  })

  test("a message addressed to a worker session id lands in the inbox its owner drains", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_worker_B", text: "for the worker's owner" }, toolContext("ses_worker_A"))
      // The owner's inbox, not a stray inbox keyed by an id no one drains.
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
      expect(storage.has("goal/msg/v1/ses_worker_B")).toBe(false)
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_worker_B")).toHaveLength(1)

      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const forB = await read.execute({}, toolContext("ses_worker_B"))
      expect(forB.content).toContain("for the worker's owner")
    } finally {
      await dispose()
    }
  })

  test("a refused wake falls back to the owner session and the next message retries", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const original = ctx.session.prompt
    const attempts: any[] = []
    let failOwnerOnce = true
    ;(ctx as any).session.prompt = async (input: any) => {
      attempts.push(input)
      if (input.sessionID === "ses_worker_B") throw new Error("worker session ended")
      if (input.sessionID === "ses_parent_B" && failOwnerOnce) {
        failOwnerOnce = false
        throw new Error("host temporarily unavailable")
      }
      return original(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const first = await send.execute({ to: "ses_worker_B", text: "first" }, toolContext("ses_worker_A"))
      expect(first.content).toContain("wake failed")
      expect(attempts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(1)

      const second = await send.execute({ to: "ses_worker_B", text: "second" }, toolContext("ses_worker_A"))
      expect(second.content).not.toContain("wake failed")
      expect(attempts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(2)
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(1)
    } finally {
      await dispose()
    }
  })

  test("a later message wakes a recipient that already has unread mail", async () => {
    const { ctx, calls, storage } = context(repository())
    // The first wake was lost (host restart). Unread mail must not suppress the next wake.
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "old-1", from: "ses_parent_A", to: "ses_parent_B", text: "stored before restart", at: 1 },
    ])
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "new message" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text).toBe(MESSAGE_WAKE_TEXT)
    } finally {
      await dispose()
    }
  })

  test("a restart re-wakes an address whose wake was never delivered", async () => {
    const { ctx, calls, storage } = context(repository())
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "old-1", from: "ses_parent_A", to: "ses_parent_B", text: "stored before restart", at: 1 },
    ])
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Setup's replay is async; let it settle before asserting the wake.
      await new Promise((resolve) => setImmediate(resolve))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text).toBe(MESSAGE_WAKE_TEXT)
    } finally {
      await dispose()
    }
  })

  test("ack-only mail is not re-woken after a restart", async () => {
    const { ctx, calls, storage } = context(repository())
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "ack-1", from: "ses_parent_A", to: "ses_parent_B", text: "thanks", at: 1, ack: true },
    ])
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("probe mode stores no message and wakes no parent", async () => {
    const previous = process.env.OPENCODE_GOAL_PROBE
    process.env.OPENCODE_GOAL_PROBE = "1"
    try {
      const { ctx, calls, storage, sessionParents } = context(repository())
      sessionParents.set("ses_worker_A", "ses_parent_A")
      const dispose = await (plugin as any).setup(ctx)
      try {
        const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
        await send.execute({ to: "ses_parent_B", text: "hidden" }, toolContext("ses_worker_A"))
        expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(false)
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(0)
      } finally {
        await dispose()
      }
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_GOAL_PROBE
      else process.env.OPENCODE_GOAL_PROBE = previous
    }
  })
})

describe("nested headless workers leave the verdict to the live owner", () => {
  const withDepth = async (depth: string | undefined, run: (env: { ctx: any; calls: any; hooks: any; storage: any }) => Promise<void>) => {
    const previous = process.env.OPENCODE_HEADLESS_DEPTH
    if (depth === undefined) delete process.env.OPENCODE_HEADLESS_DEPTH
    else process.env.OPENCODE_HEADLESS_DEPTH = depth
    try {
      const directory = repository()
      const env = context(directory)
      const dispose = await (plugin as any).setup(env.ctx)
      try {
        await run(env)
      } finally {
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_HEADLESS_DEPTH
      else process.env.OPENCODE_HEADLESS_DEPTH = previous
    }
  }

  test("a raw /loop directive becomes plain work text and arms nothing", async () => {
    await withDepth("1", async ({ hooks, storage, calls }) => {
      const event = { sessionID: "ses_1", messageID: "msg_1", prompt: { text: "/loop inspect the parser" }, metadata: {}, delivery: "steer" }
      await hooks.prompt!(event)
      expect(event.prompt.text).toBe("inspect the parser")
      expect(storage.has("goal/v1/ses_1")).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    })
  })

  test("the /goal command reports the disabled arming instead of starting a goal", async () => {
    await withDepth("2", async ({ calls, storage }) => {
      const command = calls.commands.find((entry: any) => entry.name === "goal")
      await command.execute({ sessionID: "ses_1", prompt: { text: "fix the parser" }, delivery: "steer" })
      expect(storage.has("goal/v1/ses_1")).toBe(false)
      expect(calls.prompts).toHaveLength(0)
      expect(calls.notices.some((notice: any) => String(notice.message).includes("live terminal owner"))).toBe(true)
    })
  })

  test("a top-level run still arms the goal normally", async () => {
    await withDepth(undefined, async ({ hooks, storage }) => {
      const event = { sessionID: "ses_1", messageID: "msg_1", prompt: { text: "/loop inspect the parser" }, metadata: {}, delivery: "steer" }
      await hooks.prompt!(event)
      expect((storage.get("goal/v1/ses_1") as any).condition).toBe("inspect the parser")
    })
  })
})
