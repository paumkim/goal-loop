import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { EVALUATOR_AGENT_ID } from "../../src/core/judging/evaluator-agent.ts"
import { PLAN_COMPLETION_KIND } from "../../src/core/judging/planner.ts"
import { spawnHostChild } from "../../src/plugin/host-child.ts"
import { createHarness } from "../../src/harness.ts"
import { repository, context, judgeVerdict, evidence, waitFor, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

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
      expect("delivery" in judgeCalls[0]).toBe(false)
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
        return { id: input.agent === EVALUATOR_AGENT_ID ? "ses_child" : "ses_judge" }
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
        expect("delivery" in plannerCall).toBe(false)
        // The planner shares the parented evaluator child: the harness consumes the plan from this child's own
        // event stream to arm the goal; the folded completion turn is dropped by the wake guard.
        await waitFor(() => childCalls.length >= 2)
        // One child session and one agent identity for the whole goal: the arm plan and the verdict share it.
        expect(created).toHaveLength(1)
        expect(created[0]).toMatchObject({ agent: EVALUATOR_AGENT_ID, parentID: "ses_1" })
        expect(PLAN_COMPLETION_KIND).not.toBe(EVALUATOR_AGENT_ID) // a completion kind, never a second agent id
        // No queued synthetic is admitted to the working session (a synthetic is durable parent-inbox input).
        expect(calls.prompts.some((p: any) => p.metadata?.agent === PLAN_COMPLETION_KIND)).toBe(false)
        expect(calls.prompts.some((p: any) => p.type === "synthetic" || p.metadata?.source === "subagent")).toBe(false)
        // The distilled text is both the kickoff condition and the armed condition; the requester's own words
        // survive only as one provenance line in front of the directive, never as a competing kickoff.
        const kickoff = calls.prompts.find((p: any) => p.sessionID === "ses_1")
        // First /goal work-turn wake regression: with a single registered agent the plan completion must not be
        // suppressed as an evaluator completion, so the distilled kickoff still lands on the owner's own session.
        expect(kickoff).toBeDefined()
        expect(kickoff?.sessionID).toBe("ses_1")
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

  test("a failed planner run falls back to the raw goal instead of arming partial text", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    const previousEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    try {
      ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
      ;(ctx.session as any).create = async () => ({ id: "ses_child" })
      const childCalls: any[] = []
      ;(ctx.session as any).prompt = async (input: any) => {
        if (input.sessionID === "ses_child") childCalls.push(input)
        else void calls.prompts.push(input)
      }
      const tick = () => new Promise((r) => setImmediate(r))
      ;(ctx as any).event = {
        subscribe: async function* () {
          for (let i = 0; i < 1000 && !childCalls.some((c) => c.sessionID === "ses_child"); i++) await tick()
          // A partial condition streams, then the child execution fails. spawnHostChild settles with the partial
          // text and a failure marker; the raw body, not that fragment, must become the armed condition.
          yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "a partial distilled condition" } }
          yield { type: "session.execution.failed", data: { sessionID: "ses_child" } }
          await new Promise(() => {})
        },
      }
      const dispose = await (plugin as any).setup(ctx)
      try {
        const goal = calls.commands.find((command: any) => command.name === "goal")
        await goal.execute({ sessionID: "ses_1", prompt: { text: "raw goal body pasted by a user\nplus a second pasted line" }, delivery: "steer" })
        expect(calls.notices.some((n: any) => typeof n.message === "string" && n.message.includes("using the original goal text"))).toBe(true)
        expect((storage.get("goal/v1/ses_1") as any)?.condition).toBe("raw goal body pasted by a user\nplus a second pasted line")
        const kickoff = calls.prompts.find((p: any) => p.sessionID === "ses_1")
        expect(kickoff?.text).toContain("raw goal body pasted by a user")
        expect(kickoff?.text).not.toContain("a partial distilled condition")
      } finally {
        await dispose?.()
      }
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })
})

describe("a planning generation cannot overlap another generation on the shared child", () => {
  test("two concurrent runs on one owner child get their own prompts and text", async () => {
    const cache = new Map<string, string>()
    const active = new Set<string>()
    const prompts: string[] = []
    const runs: any[] = []
    const created: any[] = []
    const noted: Array<[string, string]> = []
    const host: any = {
      location: { directory: "/tmp" },
      session: {
        create: async (input: any) => { created.push(input); return { id: "ses_child" } },
        prompt: async (input: any) => { prompts.push(input.text) },
      },
    }
    const base = {
      host,
      cache,
      active,
      noteInternal: (id: string, agentID: string) => { noted.push([id, agentID]) },
      sessionID: "ses_owner",
      agentID: "evaluator",
      title: "Evaluator",
      model: { providerID: "provider", id: "model" },
      parentID: "ses_owner",
      signal: new AbortController().signal,
      promptRejected: () => {},
    }
    const spawn = (text: string) => spawnHostChild({ ...base, text, observe: (run: any) => { runs.push(run) } })
    const first = spawn("plan generation")
    const second = spawn("verdict generation")
    await waitFor(() => runs.length === 1 && prompts.length === 1)
    await new Promise((r) => setTimeout(r, 20))
    // Both generations target the same child; the second must wait instead of sharing the first's event stream.
    expect(prompts).toEqual(["plan generation"])
    expect(runs).toHaveLength(1)
    runs[0]!.finish("the distilled condition")
    expect((await first).text).toBe("the distilled condition")
    await waitFor(() => runs.length === 2 && prompts.length === 2)
    expect(prompts).toEqual(["plan generation", "verdict generation"])
    runs[1]!.finish("the verdict")
    expect((await second).text).toBe("the verdict")
    // One created child serves both generations: the first generation's create is cached by owner and
    // the second reuses it (no second session.create), parented to the owner in the host's location.
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ location: { directory: "/tmp" }, parentID: "ses_owner", agent: "evaluator", title: "Evaluator" })
    expect(cache.get("ses_owner")).toBe("ses_child")
    // Each generation registers the reused child under the default agent identity (no internalAgent override).
    expect(noted).toEqual([["ses_child", "evaluator"], ["ses_child", "evaluator"]])
  })

  test("an internalAgent override registers the child under the completion kind, not the agent identity", async () => {
    const cache = new Map<string, string>()
    const active = new Set<string>()
    const runs: any[] = []
    const noted: Array<[string, string]> = []
    const host: any = {
      location: { directory: "/tmp" },
      session: {
        create: async () => ({ id: "ses_child" }),
        prompt: async () => {},
      },
    }
    const spawned = spawnHostChild({
      host,
      cache,
      active,
      noteInternal: (id: string, agentID: string) => { noted.push([id, agentID]) },
      internalAgent: PLAN_COMPLETION_KIND,
      sessionID: "ses_owner",
      agentID: "evaluator",
      title: "Evaluator",
      model: { providerID: "provider", id: "model" },
      parentID: "ses_owner",
      text: "plan generation",
      signal: new AbortController().signal,
      observe: (run: any) => { runs.push(run) },
      promptRejected: () => {},
    })
    await waitFor(() => runs.length === 1)
    runs[0]!.finish("the distilled condition")
    await spawned
    // The arm-time plan child shares the evaluator child session but registers under the plan
    // completion kind, so evaluator-completion suppression never swallows the first work turn.
    expect(noted).toEqual([["ses_child", PLAN_COMPLETION_KIND]])
  })

  test("a failed generation removes its abandoned child session, a successful one keeps it", async () => {
    const cache = new Map<string, string>()
    const active = new Set<string>()
    const runs: any[] = []
    const removed: any[] = []
    const host: any = {
      location: { directory: "/tmp" },
      session: {
        create: async () => ({ id: "ses_child" }),
        prompt: async () => {},
        remove: async (input: any) => { removed.push(input) },
      },
    }
    const base = {
      host,
      cache,
      active,
      noteInternal: () => {},
      sessionID: "ses_owner",
      agentID: "evaluator",
      title: "Evaluator",
      model: { providerID: "provider", id: "model" },
      parentID: "ses_owner",
      signal: new AbortController().signal,
      promptRejected: () => {},
    }
    const spawn = (text: string) => spawnHostChild({ ...base, text, observe: (run: any) => { runs.push(run) } })

    // A failed generation drops the cached child; the abandoned host session must be removed too,
    // or every judge/planner failure leaves an orphan in the host session list.
    const failed = spawn("doomed generation")
    await waitFor(() => runs.length === 1)
    runs[0]!.fail(new Error("boom"))
    await failed
    expect(removed).toEqual([{ sessionID: "ses_child" }])
    expect(cache.has("ses_owner")).toBe(false)

    // A successful generation keeps its cached child for reuse — no removal.
    const kept = spawn("healthy generation")
    await waitFor(() => runs.length === 2)
    runs[1]!.finish("the verdict")
    await kept
    expect(removed).toEqual([{ sessionID: "ses_child" }])
    expect(cache.has("ses_owner")).toBe(true)
  })

  test("a failing abandoned-child removal is reported and never fails the generation", async () => {
    const cache = new Map<string, string>()
    const active = new Set<string>()
    const runs: any[] = []
    const removeErrors: Array<{ childID: string; error: unknown }> = []
    let removeMode: "reject" | "throw" = "reject"
    const host: any = {
      location: { directory: "/tmp" },
      session: {
        create: async () => ({ id: "ses_child" }),
        prompt: async () => {},
        remove: () => {
          if (removeMode === "throw") throw new Error("remove exploded")
          return Promise.reject(new Error("remove refused"))
        },
      },
    }
    const base = {
      host,
      cache,
      active,
      noteInternal: () => {},
      sessionID: "ses_owner",
      agentID: "evaluator",
      title: "Evaluator",
      model: { providerID: "provider", id: "model" },
      parentID: "ses_owner",
      signal: new AbortController().signal,
      promptRejected: () => {},
      onRemoveError: (childID: string, error: unknown) => { removeErrors.push({ childID, error }) },
    }
    const spawn = (text: string) => spawnHostChild({ ...base, text, observe: (run: any) => { runs.push(run) } })

    // The removal is best-effort by design: a refused or throwing remove must surface through the
    // reporter (that is the only trace of the orphaned host session) without failing the generation.
    const refused = spawn("doomed generation")
    await waitFor(() => runs.length === 1)
    runs[0]!.fail(new Error("boom"))
    await refused
    await waitFor(() => removeErrors.length === 1)
    expect(removeErrors[0]?.childID).toBe("ses_child")
    expect(String(removeErrors[0]?.error)).toContain("remove refused")
    expect(cache.has("ses_owner")).toBe(false)

    removeMode = "throw"
    const exploded = spawn("second doomed generation")
    await waitFor(() => runs.length === 2)
    runs[1]!.fail(new Error("boom again"))
    await exploded
    await waitFor(() => removeErrors.length === 2)
    expect(removeErrors[1]?.childID).toBe("ses_child")
    expect(String(removeErrors[1]?.error)).toContain("remove exploded")
    expect(cache.has("ses_owner")).toBe(false)
  })
})

describe("harness child parent contract", () => {
  test("a parentless harness child does not type-check", () => {
    type SpawnArgs = Parameters<typeof spawnHostChild>[0]
    // @ts-expect-error parentID is required: there is no parentless harness child.
    const parentless: SpawnArgs = {} as Omit<SpawnArgs, "parentID">
    expect(typeof parentless).toBe("object")
  })

  test("a falsy parent id is forwarded to the host, never dropped by a truthiness spread", async () => {
    const created: any[] = []
    const runs: any[] = []
    const host: any = {
      location: { directory: "/tmp" },
      session: {
        create: async (input: any) => { created.push(input); return { id: "ses_child" } },
        prompt: async () => {},
      },
    }
    const spawned = spawnHostChild({
      host,
      cache: new Map(),
      active: new Set(),
      noteInternal: () => {},
      sessionID: "ses_owner",
      agentID: "evaluator",
      title: "Evaluator",
      model: { providerID: "provider", id: "model" },
      parentID: "",
      text: "verdict",
      signal: new AbortController().signal,
      observe: (run: any) => { runs.push(run) },
      promptRejected: () => {},
    })
    await waitFor(() => runs.length === 1)
    // Empty is falsy: `...(parentID ? { parentID } : {})` would silently create a root session.
    expect(created[0]).toHaveProperty("parentID", "")
    runs[0]!.finish("done")
    await spawned
  })
})

describe("a short /goal body still parks the parent while the planner synthesizes", () => {
  test("even a single-line goal distils on the shared child before the directive reaches the parent", async () => {
    const directory = repository()
    const { ctx, calls, storage } = context(directory, { model: "provider/model" })
    const previousEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    try {
      ;(ctx.session as any).get = async () => ({ id: "ses_1", model: { providerID: "provider", id: "model" }, tokens: {} })
      ;(ctx.session as any).create = async () => ({ id: "ses_child" })
      const childCalls: any[] = []
      ;(ctx.session as any).prompt = async (input: any) => {
        if (input.sessionID === "ses_child") childCalls.push(input)
        else void calls.prompts.push(input)
      }
      let releasePlan!: () => void
      const planGate = new Promise<void>((resolve) => { releasePlan = resolve })
      const tick = () => new Promise((r) => setImmediate(r))
      ;(ctx as any).event = {
        subscribe: () => (async function* () {
          for (let i = 0; i < 1000 && !childCalls.some((c) => c.sessionID === "ses_child"); i++) await tick()
          await planGate
          yield { type: "session.text.delta", data: { sessionID: "ses_child", delta: "review the change and report the diff\nSCOPE: code" } }
          yield { type: "session.execution.succeeded", data: { sessionID: "ses_child" } }
          for (let i = 0; i < 1000 && !storage.has("goal/v1/ses_1"); i++) await tick()
          yield { type: "session.execution.started", data: { sessionID: "ses_1" } }
          yield { type: "session.execution.succeeded", data: { sessionID: "ses_1" } }
          await new Promise(() => {})
        })(),
      }
      const dispose = await (plugin as any).setup(ctx)
      try {
        const goal = calls.commands.find((command: any) => command.name === "goal")
        const executing = goal.execute({ sessionID: "ses_1", prompt: { text: "please review one small change." }, delivery: "steer" })
        // The screenshot goal is one short line. It must still spawn the planner and withhold the kickoff.
        await waitFor(() => childCalls.length >= 1)
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_1")).toHaveLength(0)
        expect(storage.has("goal/v1/ses_1")).toBe(false)
        releasePlan()
        await executing
        expect((storage.get("goal/v1/ses_1") as any)?.condition).toBe("review the change and report the diff")
      } finally {
        await dispose?.()
      }
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })
})

describe("planner model lookup failure", () => {
  const plannerHarness = (sessionGet: () => Promise<unknown>, host?: { create?: unknown; prompt?: unknown; event?: unknown }) => {
    const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
    const notices: Array<{ message?: unknown }> = []
    const planning: Array<{ action: string; sessionID: string }> = []
    const harness = createHarness({
      ctx: { location: { directory: "/tmp" }, session: { get: sessionGet, create: host?.create, prompt: host?.prompt }, event: host?.event },
      log: {
        info: () => {},
        warn: (message: string, fields?: Record<string, unknown>) => { warnings.push({ message, fields }) },
        error: () => {},
      },
      lifetime: new AbortController(),
      probe: false,
      nestedHeadless: false,
      controller: () => ({
        showPlanning: (sessionID: string) => { planning.push({ action: "show", sessionID }) },
        endPlanning: (sessionID: string) => { planning.push({ action: "end", sessionID }) },
      }) as any,
      background: () => ({ noteInternal: () => {}, internalAgentOf: () => undefined }),
      emit: () => ({ notice: (notice: { message?: unknown }) => { notices.push(notice) } }) as any,
      noteInternal: () => {},
      asEvaluatorError: (value: unknown) => new Error(String(value)),
      settle: async () => {},
      planScopeFor: () => undefined,
      EVALUATION_SUMMARY_CHARS: 4000,
      EVALUATION_SETTLE_MS: 0,
      sleep: async () => {},
    } as any)
    return { harness, warnings, notices, planning }
  }

  test("a failed lookup is warned and named as a lookup failure, and planning still falls back", async () => {
    const previousEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    try {
      const { harness, warnings, notices, planning } = plannerHarness(async () => { throw new Error("host session lookup down") })
      // The fallback is the point: a lookup failure must not break the arm, only name itself truthfully.
      expect(await harness.planGoal("ses_1", "raw goal body")).toBeUndefined()
      expect(warnings).toEqual([{ message: "goal planner model lookup failed", fields: { sessionID: "ses_1", error: "Error: host session lookup down" } }])
      expect(notices).toHaveLength(1)
      expect(String(notices[0]?.message)).toContain("model lookup failed")
      expect(String(notices[0]?.message)).not.toContain("no active model")
      expect(planning).toEqual([
        { action: "show", sessionID: "ses_1" },
        { action: "end", sessionID: "ses_1" },
      ])
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })

  test("a session with no model keeps the no-active-model notice and no warning", async () => {
    const previousEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      const { harness, warnings, notices } = plannerHarness(async () => ({}))
      expect(await harness.planGoal("ses_1", "raw goal body")).toBeUndefined()
      expect(warnings).toEqual([])
      expect(notices).toHaveLength(1)
      expect(String(notices[0]?.message)).toContain("no active model")
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })

  test("a throwing planner event stream warns once per distinct failure and still settles", async () => {
    const previousEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production" // planGoal deliberately skips under bun test; this pin needs the real path.
    try {
      let subscribers = 0
      const { harness, warnings } = plannerHarness(
        async () => ({ model: { providerID: "provider", id: "model" } }),
        {
          create: async () => ({ id: "ses_planner_child" }),
          prompt: async () => {},
          event: {
            subscribe: async function* () {
              subscribers++
              if (subscribers === 1) {
                yield { type: "session.execution.started", data: { sessionID: "ses_planner_child" } }
                throw new Error("planner stream down")
              }
              if (subscribers === 2) throw new Error("planner stream down")
              yield { type: "session.text.delta", data: { sessionID: "ses_planner_child", delta: "the distilled condition\nSCOPE: trivial" } }
              yield { type: "session.execution.succeeded", data: { sessionID: "ses_planner_child" } }
            },
          },
        },
      )
      const planned = await harness.planGoal("ses_planner_stream", "raw goal body pasted by a user")
      expect(planned?.text).toBe("the distilled condition")
      expect(subscribers).toBe(3)
      // The dead bus retries on a timer; an identical repeat must warn once, not flood the host log.
      expect(warnings).toEqual([{ message: "planner event stream dropped; re-subscribing", fields: { sessionID: "ses_planner_child", error: "Error: planner stream down" } }])
    } finally {
      if (previousEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previousEnv
    }
  })
})

describe("arm marks the directive planned only when a plan landed", () => {
  const plannerHarness = () => {
    const harness = createHarness({
      ctx: { location: { directory: "/tmp" }, session: { get: async () => ({}), create: async () => ({ id: "ses_child" }), prompt: async () => {} } },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      lifetime: new AbortController(),
      probe: false,
      nestedHeadless: false,
      controller: () => ({ showPlanning: () => {}, endPlanning: () => {} }) as any,
      background: () => ({ noteInternal: () => {}, internalAgentOf: () => undefined }),
      emit: () => ({ notice: () => {} }) as any,
      noteInternal: () => {},
      asEvaluatorError: (value: unknown) => new Error(String(value)),
      settle: async () => {},
      planScopeFor: () => undefined,
      EVALUATION_SUMMARY_CHARS: 4000,
      EVALUATION_SETTLE_MS: 0,
      sleep: async () => {},
    } as any)
    return harness
  }

  test("a failed plan keeps the unplanned directive", async () => {
    // Under `bun test` planGoal never runs, so this is exactly the no-plan path arm must not mark planned.
    const harness = plannerHarness()
    const dispatched: any[] = []
    await harness.arm({
      sessionID: "ses_1",
      raw: "make the parser correct",
      dispatch: async (input: any) => { dispatched.push(input) },
    })
    expect(dispatched).toHaveLength(1)
    expect("planned" in dispatched[0]).toBe(false)
    expect(harness.armedPlanScopes.has("ses_1")).toBe(false)
  })
})
