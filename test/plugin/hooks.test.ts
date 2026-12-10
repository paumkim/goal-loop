import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { EVALUATOR_AGENT_ID } from "../../src/core/judging/evaluator-agent.ts"
import { PLAN_COMPLETION_KIND } from "../../src/agents/planner.ts"
import { AGENT_MESSAGE_INTERPRETATION } from "../../src/core/prompts.ts"
import { repository, coordinatorRepository, context, evidence, waitFor, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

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

  test("a host-delivered arm-time plan completion report never reaches the worker's model request", async () => {
    const directory = repository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const steer = message("the user's own line")
      const report = {
        role: "user",
        type: "synthetic",
        metadata: { source: "subagent", childID: "ses_plan", agent: PLAN_COMPLETION_KIND, state: "completed" },
        content: [{ type: "text", text: '<subagent sessionID="ses_plan" state="completed" description="plan">{"condition":"x"}</subagent>' }],
      }
      const event = {
        sessionID: "ses_1", agent: "build", model: {}, system: [] as any[],
        messages: [steer, report], tools: {}, options: {},
      }
      await hooks.context!(event)
      // The plan rides the arm-time child's own event stream; a synthetic completion report admitted on
      // wake would teach the worker a raw plan as if it were a user instruction.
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
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const kickoff = message("<goal>\nthe parser is correct\n</goal>")
      const keep = message("hello")
      const event = { sessionID: "ses_1", agent: "build", model: {}, system: [] as any[], messages: [kickoff, keep], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([keep])
      // No goal-shaped system line, but the standing coordinator claim rule and the interpretation rule
      // are present on every activation.
      expect(event.system).toHaveLength(2)
      expect((event.system[0] as any).text).toContain("Before editing: claim first")
      expect((event.system[1] as any).text).toBe(AGENT_MESSAGE_INTERPRETATION)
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
