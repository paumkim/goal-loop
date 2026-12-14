import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerHooks } from "../../src/plugin/host-hooks.ts"
import { EVALUATOR_AGENT_ID } from "../../src/core/judging/evaluator-agent.ts"
import { AGENT_MESSAGE_INTERPRETATION, PEER_PARENTS_HINT, coordinatorFlow, finalReportDirective, systemReminder } from "../../src/core/prompts.ts"

/**
 * The `prompt` hook must await `controller.onUserPrompt` so its durable commit lands before prompt
 * admission, and before any `session.execution.started` commit ordering matters.
 */
describe("prompt hook awaits onUserPrompt", () => {
  test("the hook does not resolve until onUserPrompt (and its commit) has settled", async () => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = { session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) } }
    let resolved = false
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const controller = {
      onUserPrompt: async (_sessionID: string) => {
        await gate
        resolved = true
      },
    }
    await registerHooks({
      ctx: ctx as any,
      config: { systemReminder: false, evaluator: {} } as any,
      controller: controller as any,
      evaluator: {} as any,
      nestedHeadless: false,
      messaging: {} as any,
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      handleBareLoop: async () => "status",
      startQueueLoop: (() => ({})) as any,
      stopQueueLoop: () => false,
      resetPending: new Map<string, string>(),
      isInjectedPrompt: () => false,
      evaluatorChildren: new Set<string>(),
      seenBackgroundResults: new Map<string, Set<string>>(),
      isPluginReport: () => false,
      coldReplay: { summary: "", metadata: { recent: "" } },
    })
    const pending = hooks.prompt!({ sessionID: "ses_1", prompt: { text: "hello" } })
    let hookSettled = false
    void pending.then(() => { hookSettled = true })
    await Promise.resolve()
    // onUserPrompt is still awaiting its commit; the hook must not have settled.
    expect(hookSettled).toBe(false)
    expect(resolved).toBe(false)
    release()
    await pending
    expect(resolved).toBe(true)
    expect(hookSettled).toBe(true)
  })
})

/**
 * The context hook is a pipeline of named steps. These cases pin that pipeline's
 * observable order and its worker/child split, so a later reshuffle cannot
 * silently reorder or re-scope an injection.
 */
describe("context hook step order", () => {
  const registerWith = async (overrides: Record<string, unknown> = {}, directory?: string) => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = {
      ...(directory === undefined ? {} : { location: { directory } }),
      session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) },
    }
    await registerHooks({
      ctx,
      config: { systemReminder: false, evaluator: {} },
      controller: {},
      evaluator: { isEvaluating: () => false },
      nestedHeadless: false,
      messaging: {},
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      handleBareLoop: async () => "status",
      startQueueLoop: () => ({}),
      stopQueueLoop: () => false,
      resetPending: new Map<string, string>(),
      isInjectedPrompt: () => false,
      evaluatorChildren: new Set<string>(),
      seenBackgroundResults: new Map<string, Set<string>>(),
      isPluginReport: () => false,
      coldReplay: { summary: "", metadata: { recent: "" } },
      ...overrides,
    } as any)
    return hooks
  }

  test("a worker request gets standing policy, reminder, final report and mailbox lines in that order", async () => {
    const policy = { required: true, mode: "coordinator", branch: "dev" }
    let counts = 0
    const hooks = await registerWith({
      config: { systemReminder: true, evaluator: {} },
      controller: {
        commitForSession: () => policy,
        live: () => undefined,
        activeCondition: () => "the condition",
        consumeFinalReport: () => ({ status: "achieved", reason: "done", iterations: 2 }),
        hasRecord: async () => true,
        hasTerminalRecord: () => false,
      },
      messaging: { count: async () => { counts++; return 2 } },
      background: { otherParentAddresses: () => ["ses_peer"] },
    })
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system })
    expect(system.map((entry) => entry.text)).toEqual([
      coordinatorFlow(policy as any),
      systemReminder("the condition", policy as any),
      finalReportDirective("achieved", "done", 2),
      AGENT_MESSAGE_INTERPRETATION,
      "goal-loop: 2 unread agent message(s). Call goal_msg_read to retrieve and clear them.",
      PEER_PARENTS_HINT,
    ])
    expect(counts).toBe(1)
  })

  test("a false tool-unavailable claim in the latest assistant turn gets one gentle line", async () => {
    const hooks = await registerWith({
      controller: {
        commitForSession: () => ({ required: false }),
        live: () => undefined,
        activeCondition: () => undefined,
        consumeFinalReport: () => undefined,
        hasRecord: async () => false,
        hasTerminalRecord: () => false,
      },
      messaging: { count: async () => 0 },
      background: { otherParentAddresses: () => [] },
    })
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({
      sessionID: "ses_1",
      agent: "build",
      model: {},
      system,
      messages: [
        { role: "user", content: [{ type: "text", text: "keep going" }] },
        { role: "assistant", content: [{ type: "text", text: "goal_reset_context isn't in this session's tool set, so I carried the recap forward." }] },
      ],
    })
    expect(system.map((entry) => entry.text)).toEqual([expect.stringContaining('search("goal_reset_context")')])
  })

  test("an evaluator child keeps only the judge identity prefix and never touches the mailbox", async () => {
    const identity = "You are the Evaluator, a subagent shipped by the goal-loop plugin"
    let counts = 0
    const hooks = await registerWith({
      controller: {
        commitForSession: () => ({ required: true, mode: "coordinator", branch: "dev" }),
        live: () => undefined,
        activeCondition: () => "the condition",
        consumeFinalReport: () => ({ status: "achieved", reason: "done", iterations: 2 }),
        hasRecord: async () => true,
        hasTerminalRecord: () => false,
      },
      messaging: { count: async () => { counts++; return 2 } },
    })
    const system = [
      { type: "text", text: "a ~7k-token AGENTS.md block" },
      { type: "text", text: `${identity} with the rubric` },
    ]
    await hooks.context!({
      sessionID: "ses_1",
      agent: EVALUATOR_AGENT_ID,
      model: { providerID: "openrouter" },
      system,
      messages: [{ role: "assistant", content: [{ type: "text", text: "goal_reset_context isn't available here." }] }],
    })
    expect(system.map((entry) => entry.text)).toEqual([`${identity} with the rubric`])
    expect(counts).toBe(0)
  })

  test("the built-in opencode provider keeps its full judge prefix", async () => {
    const identity = "You are the Evaluator, a subagent shipped by the goal-loop plugin"
    const hooks = await registerWith({
      controller: {
        commitForSession: () => ({ required: false }),
        live: () => undefined,
        activeCondition: () => undefined,
        consumeFinalReport: () => undefined,
        hasRecord: async () => false,
        hasTerminalRecord: () => false,
      },
    })
    const system = [
      { type: "text", text: "host prefix" },
      { type: "text", text: `${identity} with the rubric` },
    ]
    await hooks.context!({ sessionID: "ses_1", agent: EVALUATOR_AGENT_ID, model: { providerID: "opencode" }, system })
    expect(system.map((entry) => entry.text)).toEqual(["host prefix", `${identity} with the rubric`])
  })

  test("a revoked system or messages carrier reads as absent instead of throwing from Array.isArray", async () => {
    const revokedArray = () => {
      const handle = Proxy.revocable([], {})
      handle.revoke()
      return handle.proxy
    }
    const hooks = await registerWith({
      controller: {
        commitForSession: () => ({ required: false }),
        live: () => undefined,
        activeCondition: () => undefined,
        consumeFinalReport: () => undefined,
        hasRecord: async () => false,
        hasTerminalRecord: () => false,
      },
      messaging: { count: async () => 0 },
      background: { otherParentAddresses: () => [] },
    })
    // Evaluator path: the prefix trim narrows event.system before any push.
    await hooks.context!({
      sessionID: "ses_1",
      agent: EVALUATOR_AGENT_ID,
      model: { providerID: "openrouter" },
      system: revokedArray(),
      messages: revokedArray(),
    })
    // Worker path: message shaping, terminal reminder, tool nudge and the
    // agent-message check all narrow event.messages; system stays a real array.
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system, messages: revokedArray() })
    expect(system).toEqual([])
  })

  test("a revoked nested content carrier reads as absent through the whole context pipeline", async () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    const hooks = await registerWith({
      controller: {
        commitForSession: () => ({ required: false }),
        live: () => undefined,
        activeCondition: () => undefined,
        consumeFinalReport: () => undefined,
        hasRecord: async () => false,
        hasTerminalRecord: () => false,
      },
      messaging: { count: async () => 0 },
      background: { otherParentAddresses: () => [] },
    })
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({
      sessionID: "ses_1",
      agent: "build",
      model: {},
      system,
      messages: [{ role: "assistant", content: handle.proxy }],
    })
    expect(system).toEqual([])
  })
})

describe("research-only tool sandbox", () => {
  test("research keeps read-only tools until the next ordinary prompt", async () => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = { session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) } }
    await registerHooks({
      ctx,
      config: { systemReminder: false, evaluator: {} },
      controller: { onUserPrompt: async () => {} },
      evaluator: {},
      nestedHeadless: false,
      messaging: {},
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      handleBareLoop: async () => "status",
      startQueueLoop: () => ({}),
      stopQueueLoop: () => false,
      resetPending: new Map<string, string>(),
      isInjectedPrompt: () => false,
      evaluatorChildren: new Set<string>(),
      seenBackgroundResults: new Map<string, Set<string>>(),
      isPluginReport: () => false,
      coldReplay: { summary: "", metadata: { recent: "" } },
    } as any)
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "research" } })
    const tools = Object.fromEntries(["read", "grep", "glob", "websearch", "webfetch", "edit", "write", "shell", "bash", "execute", "subagent", "claim"].map((name) => [name, {}]))
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools })
    expect(Object.keys(tools).sort()).toEqual(["glob", "grep", "read", "webfetch", "websearch"])

    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "ordinary prompt" } })
    const nextTools = { edit: {}, shell: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools: nextTools })
    expect(Object.keys(nextTools).sort()).toEqual(["edit", "read", "shell"])
  })
})

describe("standing approvals ride the context hook", () => {
  test("a project's approvals are injected as one capped block, and an evaluator child gets none", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-approvals-hook-"))
    mkdirSync(join(directory, ".goal-loop"), { recursive: true })
    writeFileSync(join(directory, ".goal-loop", "approvals.md"), "# Standing approvals\n\n- merge to main and push\n- deploy after push\n")
    try {
      const register = async (agent: string) => {
        const hooks: Record<string, (event: any) => any> = {}
        const ctx = { location: { directory }, session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) } }
        await registerHooks({
          ctx,
          config: { systemReminder: false, evaluator: {} },
          controller: { commitForSession: () => ({ required: false }), live: () => undefined, activeCondition: () => undefined, consumeFinalReport: () => undefined, hasRecord: async () => false, hasTerminalRecord: () => false },
          evaluator: { isEvaluating: () => false },
          nestedHeadless: false,
          messaging: { count: async () => 0 },
          background: { otherParentAddresses: () => [] },
          agentIdFor: async () => agent,
          handleBareLoop: async () => "status",
          startQueueLoop: () => ({}),
          stopQueueLoop: () => false,
          resetPending: new Map<string, string>(),
          isInjectedPrompt: () => false,
          evaluatorChildren: new Set<string>(),
          seenBackgroundResults: new Map<string, Set<string>>(),
          isPluginReport: () => false,
          coldReplay: { summary: "", metadata: { recent: "" } },
        } as any)
        const system: Array<{ type: string; text: string }> = []
        await hooks.context!({ sessionID: "ses_1", agent, model: {}, system })
        return system.map((entry) => entry.text)
      }

      const worker = await register("build")
      const block = worker.find((text) => text.startsWith("Standing approvals"))
      expect(block).toBeDefined()
      expect(block ?? "").toContain("- merge to main and push")
      expect(block ?? "").toContain("- deploy after push")
      expect(block ?? "").toContain(".goal-loop/approvals.md")

      const judge = await register(EVALUATOR_AGENT_ID)
      expect(judge.some((text) => text.startsWith("Standing approvals"))).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
