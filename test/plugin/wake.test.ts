import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { EVALUATOR_AGENT_ID } from "../../src/core/judging/evaluator-agent.ts"
import { repository, context, judgeVerdict, evidence, waitFor, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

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

describe("harness-owned child reports reach the worker like normal subagent work", () => {
  test("a live session keeps a child report by id while still dropping a repeat", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage } = context(directory)
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence: the file contains ok")]
    ;(ctx.session as any).create = async (input: any) => ({ id: input.agent === EVALUATOR_AGENT_ID ? "ses_judge" : "ses_worker" })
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

  test("a malformed depth marker abstains like a nested worker instead of arming a second judge", async () => {
    await withDepth("not-a-number", async ({ hooks, storage, calls }) => {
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

})
