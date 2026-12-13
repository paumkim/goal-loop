import { afterAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import plugin from "../../index.ts"
import { createHarness, evaluatorChildBySession } from "../../src/harness.ts"
import { EVALUATOR_AGENT_ID, EVALUATOR_SYSTEM_PROMPT } from "../../src/core/judging/evaluator-agent.ts"
import { repository, context, judgeVerdict, evidence, waitFor, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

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

describe("a judge child the user cancels settles the evaluation (live screenshot)", () => {
  test("a user interrupt on the judge child pauses the goal instead of stranding the pill on checking", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => { if (input.sessionID !== "ses_judge") void calls.prompts.push(input) }
    let subscriptions = 0
    ;(ctx as any).event = {
      subscribe: (opts: { signal?: AbortSignal }) => (async function* () {
        subscriptions++
        if (subscriptions > 1) {
          // The judge started, then the user pressed esc in the terminal's subagents view. The bus stays
          // open with no further event: only the interrupt can end the verdict wait.
          yield { type: "session.execution.started", data: { sessionID: "ses_judge" } }
          yield { type: "session.execution.interrupted", data: { sessionID: "ses_judge", reason: "user" } }
          await new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve(), { once: true }))
          return
        }
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
      })(),
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused", 3_000)
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("paused")
      expect(record.pauseCause).toBe("user")
      expect(record.reason).toContain("cancelled (user)")
      // The owed evaluation marker is gone with the pause, so no restart re-judges a cancelled turn.
      expect(record.pendingEvaluation).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("a judge interrupt with an unprintable reason still settles the evaluation", () => {
  test("a null-prototype reason pauses the goal instead of dropping the stream and re-subscribing forever", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => { if (input.sessionID !== "ses_judge") void calls.prompts.push(input) }
    let subscriptions = 0
    ;(ctx as any).event = {
      subscribe: (opts: { signal?: AbortSignal }) => (async function* () {
        subscriptions++
        if (subscriptions > 1) {
          // String(reason) throws on a null-prototype value; inside the stream try that used to land in
          // the drop catch, re-subscribing having already consumed the terminal interrupt — the verdict
          // wait hung until caller abort instead of settling as a cancellation.
          yield { type: "session.execution.started", data: { sessionID: "ses_judge" } }
          yield { type: "session.execution.interrupted", data: { sessionID: "ses_judge", reason: Object.create(null) } }
          await new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve(), { once: true }))
          return
        }
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
      })(),
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused", 3_000)
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("paused")
      expect(record.reason).toContain("cancelled ([unprintable value])")
      expect(record.pendingEvaluation).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("a judge interrupt whose reason getter throws still settles the evaluation", () => {
  test("a throwing reason getter pauses the goal instead of dropping the stream past the terminal event", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => { if (input.sessionID !== "ses_judge") void calls.prompts.push(input) }
    const hostileReason: Record<string, unknown> = { sessionID: "ses_judge" }
    Object.defineProperty(hostileReason, "reason", { get: () => { throw new Error("hostile getter") } })
    let subscriptions = 0
    ;(ctx as any).event = {
      subscribe: (opts: { signal?: AbortSignal }) => (async function* () {
        subscriptions++
        if (subscriptions > 1) {
          // Reading data.reason throws before errorSignature runs; inside the stream try that landed
          // in the drop catch, re-subscribing having already consumed the terminal interrupt.
          yield { type: "session.execution.started", data: { sessionID: "ses_judge" } }
          yield { type: "session.execution.interrupted", data: hostileReason }
          await new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve(), { once: true }))
          return
        }
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
      })(),
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "paused", 3_000)
      const record = storage.get("goal/v1/ses_1") as any
      expect(record.status).toBe("paused")
      expect(record.reason).toContain("cancelled (interrupted)")
      expect(record.pendingEvaluation).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("a throwing delta getter is skipped and the following verdict still lands", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    ;(ctx.session as any).context = async () => [evidence("fresh evidence for the judge")]
    ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
    ;(ctx.session as any).create = async () => ({ id: "ses_judge" })
    ;(ctx.session as any).remove = async () => {}
    ;(ctx.session as any).prompt = async (input: any) => { if (input.sessionID !== "ses_judge") void calls.prompts.push(input) }
    const hostileDelta: Record<string, unknown> = { sessionID: "ses_judge" }
    Object.defineProperty(hostileDelta, "delta", { get: () => { throw new Error("hostile getter") } })
    let subscriptions = 0
    ;(ctx as any).event = {
      subscribe: (opts: { signal?: AbortSignal }) => (async function* () {
        subscriptions++
        if (subscriptions > 1) {
          yield { type: "session.execution.started", data: { sessionID: "ses_judge" } }
          yield { type: "session.text.delta", data: hostileDelta }
          yield { type: "session.text.delta", data: { sessionID: "ses_judge", delta: judgeVerdict() } }
          yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge" } }
          await new Promise<void>((resolve) => opts.signal?.addEventListener("abort", () => resolve(), { once: true }))
          return
        }
        for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.tool.called", data: { sessionID: "ses_1" } }
        await new Promise((r) => setImmediate(r))
        yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
      })(),
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      await waitFor(() => (storage.get("goal/v1/ses_1") as any)?.status === "achieved", 3_000)
      expect((storage.get("goal/v1/ses_1") as any)?.status).toBe("achieved")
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

  test("disposing the plugin clears the cached evaluator child per session", async () => {
    const directory = repository()
    const { ctx } = context(directory)
    evaluatorChildBySession.set("ses_1", "ses_judge")
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(evaluatorChildBySession.get("ses_1")).toBe("ses_judge")
    } finally {
      await dispose?.()
    }
    // A reloaded plugin must not inherit a stale child id for the same working session.
    expect(evaluatorChildBySession.has("ses_1")).toBe(false)
    evaluatorChildBySession.delete("ses_1")
  })

  test("the shipped example config does not enable subagent_depth", () => {
    // subagent_depth would nest a depth-2 judge child under the evaluator. The example file is
    // never loaded by tests, so its contents stay a direct read (not a src/ read).
    const root = join(import.meta.dir, "..", "..")
    expect(readFileSync(join(root, "opencode.json.example"), "utf8")).not.toContain("subagent_depth")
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

  test("an array carrying 429 fields is not an error record and does not pause as usage_limit", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, {
      evaluator: { mode: "independent", model: "provider/model" },
      maxRetries: 3,
    })
    // An array with message/status props is not a provider error object: the foundation isRecord excludes
    // arrays, so asEvaluatorError must not copy its fields onto the Error and the goal retries instead.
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
        yield { type: "session.execution.failed", data: { sessionID: "ses_judge", error: Object.assign([], { status: 429, type: "provider.free-limit", message: "slow down" }) } }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const goal = calls.commands.find((command: any) => command.name === "goal")
      await goal.execute({ sessionID: "ses_1", prompt: { text: "the parser is correct" }, delivery: "steer" })
      // An array is not a record, so its 429 fields are not copied onto the Error: the failure stays a
      // generic spawn error (retried) instead of pausing the goal as a provider usage limit.
      await waitFor(() => calls.notices.some((notice: any) => notice.kind === "paused" || String(notice.message ?? "").includes("Evaluator child unavailable")))
      const record = storage.get("goal/v1/ses_1") as any
      expect(calls.notices.some((notice: any) => notice.kind === "paused")).toBe(false)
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

describe("a throwing judge event stream warns once per distinct failure and still settles", () => {
  test("the verdict observer logs a dead bus once and re-subscribes until the verdict lands", async () => {
    const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
    let subscribers = 0
    const harness = createHarness({
      ctx: {
        location: { directory: "/tmp" },
        session: {
          create: async () => ({ id: "ses_judge_stream_child" }),
          prompt: async () => {},
        },
        event: {
          subscribe: async function* () {
            subscribers++
            if (subscribers === 1) {
              yield { type: "session.execution.started", data: { sessionID: "ses_judge_stream_child" } }
              throw new Error("judge stream down")
            }
            if (subscribers === 2) throw new Error("judge stream down")
            yield { type: "session.text.delta", data: { sessionID: "ses_judge_stream_child", delta: judgeVerdict({ reason: "recovered after stream drop" }) } }
            yield { type: "session.execution.succeeded", data: { sessionID: "ses_judge_stream_child" } }
          },
        },
      },
      log: {
        info: () => {},
        warn: (message: string, fields?: Record<string, unknown>) => { warnings.push({ message, fields }) },
        error: () => {},
      },
      lifetime: new AbortController(),
      probe: false,
      nestedHeadless: false,
      controller: () => ({}),
      background: () => ({ noteInternal: () => {}, internalAgentOf: () => undefined }),
      emit: () => ({ notice: () => {} }),
      noteInternal: () => {},
      asEvaluatorError: (value: unknown) => new Error(String(value)),
      settle: async () => {},
      planScopeFor: () => undefined,
      EVALUATION_SUMMARY_CHARS: 4000,
      EVALUATION_SETTLE_MS: 0,
      sleep: async () => {},
    } as any)
    const result = await harness.spawnEvaluator(
      "ses_judge_stream",
      { providerID: "provider", id: "model" },
      "judge prompt",
      new AbortController().signal,
      "the parser is correct",
    )
    expect(result.text).toContain("recovered after stream drop")
    expect(subscribers).toBe(3)
    // The dead bus retries every 500ms; an identical repeat must warn once, not flood the host log.
    expect(warnings).toEqual([{ message: "evaluator event stream dropped; re-subscribing", fields: { sessionID: "ses_judge_stream_child", error: "Error: judge stream down" } }])
  })
})
