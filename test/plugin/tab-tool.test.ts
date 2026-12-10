import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { registerTools } from "../../src/plugin/hooks/tools.ts"
import { repository, context, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

describe("tab_new (instant in-process tab)", () => {
  const toolContext = (sessionID: string) => ({
    sessionID,
    agent: "goal-loop",
    messageID: "msg_tab",
    id: "call_tab",
    signal: new AbortController().signal,
    progress: async () => {},
  })

  /** Register real tools through the plugin, find `tab_new`, and run it against one fake context. */
  const withTool = async (fn: (tool: any, world: ReturnType<typeof context>) => Promise<void>) => {
    const world = context(repository())
    const dispose = await (plugin as any).setup(world.ctx)
    try {
      const tool = world.calls.tools.find((t: any) => t.name === "tab_new")
      expect(tool).toBeDefined()
      await fn(tool, world)
    } finally {
      await dispose()
    }
  }

  test("creates a top-level tab in-process and queues an optional prompt", async () => {
    await withTool(async (tool, { ctx, calls }) => {
      const result = await tool.execute({ title: "  Feature work  ", prompt: "start the thing" }, toolContext("ses_agent"))
      // One in-process host create: title trimmed, project directory, and parentID null to force a top-level tab.
      expect(calls.creates).toHaveLength(1)
      expect(calls.creates[0]).toEqual({ title: "Feature work", location: { directory: ctx.location.directory }, parentID: null })
      // The first prompt is queued on the created session, not steered into the caller's turn.
      expect(calls.prompts).toEqual([{ sessionID: "ses_created_1", text: "start the thing", delivery: "queue" }])
      // The new session is announced on the RPC bus so the TUI can open it as a real tab.
      expect(calls.notices).toContainEqual({ name: "tab", sessionID: "ses_created_1" })
      expect(result.content).toContain("ses_created_1")
      expect(result.content).toContain("Feature work")
    })
  })

  test("a present-but-non-string prompt is refused before creating the tab (regression)", async () => {
    await withTool(async (tool, { calls }) => {
      // prompt:42 used to fold to "" after session.create: the tab was created and the prompt silently
      // dropped, with the result claiming a plain creation.
      const badPrompt = await tool.execute({ title: "Feature work", prompt: 42 }, toolContext("ses_agent"))
      expect(badPrompt.content).toContain("`prompt` must be a string")
      expect(badPrompt.content).toContain("no tab was created")
      expect(calls.creates).toHaveLength(0)
      expect(calls.prompts).toHaveLength(0)
    })
  })

  test("inherits the calling session's current model (provider + id + variant)", async () => {
    await withTool(async (tool, { ctx, calls }) => {
      let queriedSessionID: unknown
      ;(ctx.session as any).get = async (input: any) => {
        queriedSessionID = input?.sessionID
        return { id: input?.sessionID, tokens: {}, model: { providerID: "anthropic", id: "claude-opus-4-1", variant: "thinking" } }
      }
      await tool.execute({ title: "Same model" }, toolContext("ses_agent"))
      expect(queriedSessionID).toBe("ses_agent")
      expect(calls.creates).toHaveLength(1)
      expect(calls.creates[0]).toEqual({
        title: "Same model",
        location: { directory: ctx.location.directory },
        parentID: null,
        model: { providerID: "anthropic", id: "claude-opus-4-1", variant: "thinking" },
      })
    })
  })

  test("inherits provider + id when the calling session has no variant", async () => {
    await withTool(async (tool, { ctx, calls }) => {
      ;(ctx.session as any).get = async (input: any) => ({ id: input?.sessionID, tokens: {}, model: { providerID: "openai", id: "gpt-5" } })
      await tool.execute({ title: "Same model" }, toolContext("ses_agent"))
      expect(calls.creates[0].model).toEqual({ providerID: "openai", id: "gpt-5" })
    })
  })

  test("a calling session without a model creates a tab with no model override", async () => {
    await withTool(async (tool, { calls }) => {
      await tool.execute({ title: "No model" }, toolContext("ses_agent"))
      expect(calls.creates).toHaveLength(1)
      expect("model" in calls.creates[0]).toBe(false)
    })
  })

  test("a model read failure does not block tab creation", async () => {
    await withTool(async (tool, { ctx, calls }) => {
      ;(ctx.session as any).get = async () => { throw new Error("unknown session") }
      // The plugin logger is console-backed (setup.ts createLogger), so capture warn around the call.
      const warnings: string[] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg)).join(" "))
      try {
        const result = await tool.execute({ title: "Still created" }, toolContext("ses_agent"))
        expect(calls.creates).toHaveLength(1)
        expect("model" in calls.creates[0]).toBe(false)
        expect(result.content).toContain("ses_created_1")
      } finally {
        console.warn = originalWarn
      }
      // Falling back to the host default silently would recreate the wrong-model bug; it must warn.
      expect(warnings.some((line) => line.includes("tab_new inherited model read failed"))).toBe(true)
      expect(warnings.some((line) => line.includes("ses_agent") && line.includes("unknown session"))).toBe(true)
    })
  })

  test("a throwing logger does not block tab creation when the model read fails", async () => {
    await withTool(async (tool, { ctx, calls }) => {
      ;(ctx.session as any).get = async () => { throw new Error("unknown session") }
      const originalWarn = console.warn
      console.warn = () => { throw new Error("logger failed") }
      try {
        const result = await tool.execute({ title: "Still created" }, toolContext("ses_agent"))
        expect(calls.creates).toHaveLength(1)
        expect("model" in calls.creates[0]).toBe(false)
        expect(result.content).toContain("ses_created_1")
      } finally {
        console.warn = originalWarn
      }
    })
  })

  /** Register tools directly against a fake context so `emitTab` itself can be made to throw. */
  const withDirectTool = async (
    deps: { readonly emitTab: (sessionID: string) => void; readonly warn?: (message: string, fields?: Record<string, unknown>) => void },
    fn: (tool: any) => Promise<void>,
  ) => {
    const tools: any[] = []
    const fakeLog = {
      warn: deps.warn ?? (() => {}),
      info: () => {},
      error: () => {},
      debug: () => {},
    }
    await registerTools({
      ctx: {
        location: { directory: "/work/project" },
        session: {
          create: async () => ({ id: "ses_created_1" }),
          get: async () => ({}),
          prompt: async () => {},
        },
        tool: { transform: async (register: (editor: any) => void) => register({ add: (tool: any) => tools.push(tool) }) },
      } as any,
      log: fakeLog as any,
      probe: false,
      coordinatorStatePath: undefined,
      session: {} as any,
      messaging: {} as any,
      agentIdFor: async () => "",
      replyViaJudge: async () => false,
      deliverMessageWake: async () => undefined,
      pendingMessageWakes: new Map(),
      resetPending: new Map(),
      recapMaxLines: 0,
      recapMaxChars: 0,
      emitTab: deps.emitTab,
    })
    const tool = tools.find((candidate: any) => candidate.name === "tab_new")
    expect(tool).toBeDefined()
    await fn(tool)
  }

  test("a synchronous tab emit failure warns but does not fail the created tab", async () => {
    const warnings: string[] = []
    await withDirectTool(
      {
        emitTab: () => { throw new Error("bus gone") },
        warn: (message, fields) => warnings.push(`${message} ${JSON.stringify(fields)}`),
      },
      async (tool) => {
        const result = await tool.execute({ title: "Still created" }, toolContext("ses_agent"))
        expect(result.content).toContain("ses_created_1")
      },
    )
    // Async emit rejections already warn through setup's `quiet` sink; a synchronous throw
    // reaches only this catch, so without the warn the tab silently never opens in the TUI
    // while the result still claims it does.
    expect(warnings.some((line) => line.includes("tab_new tab emit failed") && line.includes("ses_created_1") && line.includes("bus gone"))).toBe(true)
  })

  test("a throwing logger does not fail tab creation when the tab emit throws", async () => {
    await withDirectTool(
      {
        emitTab: () => { throw new Error("bus gone") },
        warn: () => { throw new Error("logger failed") },
      },
      async (tool) => {
        const result = await tool.execute({ title: "Still created" }, toolContext("ses_agent"))
        expect(result.content).toContain("ses_created_1")
      },
    )
  })

  test("no prompt means no prompt call", async () => {
    await withTool(async (tool, { calls }) => {
      const result = await tool.execute({ title: "Bare tab" }, toolContext("ses_agent"))
      expect(calls.creates).toHaveLength(1)
      expect(calls.prompts).toHaveLength(0)
      expect(result.content).toContain("ses_created_1")
    })
  })

  test("an empty prompt is treated as absent", async () => {
    await withTool(async (tool, { calls }) => {
      await tool.execute({ title: "Bare tab", prompt: "   " }, toolContext("ses_agent"))
      expect(calls.creates).toHaveLength(1)
      expect(calls.prompts).toHaveLength(0)
    })
  })

  test("empty or whitespace title is refused and creates nothing", async () => {
    await withTool(async (tool, { calls }) => {
      const empty = await tool.execute({ title: "" }, toolContext("ses_agent"))
      const blank = await tool.execute({ title: "   " }, toolContext("ses_agent"))
      expect(calls.creates).toHaveLength(0)
      expect(calls.prompts).toHaveLength(0)
      expect(empty.content).toContain("non-empty `title`")
      expect(blank.content).toContain("non-empty `title`")
    })
  })

  test("probe (read-only) mode refuses and creates nothing", async () => {
    const previous = process.env.GOAL_LOOP_PROBE
    process.env.GOAL_LOOP_PROBE = "1"
    try {
      await withTool(async (tool, { calls }) => {
        const result = await tool.execute({ title: "Blocked", prompt: "nope" }, toolContext("ses_agent"))
        expect(calls.creates).toHaveLength(0)
        expect(calls.prompts).toHaveLength(0)
        expect(result.content).toContain("probe")
      })
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_PROBE
      else process.env.GOAL_LOOP_PROBE = previous
    }
  })
})
