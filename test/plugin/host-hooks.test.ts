import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerHooks } from "../../src/plugin/host-hooks.ts"
import { AGENT_MESSAGE_INTERPRETATION, PEER_PARENTS_HINT } from "../../src/core/prompts/messaging.ts"
import { coordinatorFlow } from "../../src/core/prompts/policy.ts"
import { workRetryText, workWakeText } from "../../src/plugin/goal-loop/work-directive.ts"

/**
 * The context hook is a pipeline of named steps. These cases pin that pipeline's
 * observable output and its fail-closed handling of hostile carriers, so a later
 * reshuffle cannot silently reorder or re-scope an injection.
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
      commit: { required: false },
      nestedHeadless: false,
      messaging: { count: async () => 0 },
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      resetPending: new Map<string, string>(),
      coldReplay: { summary: "", metadata: { recent: "" } },
      ...overrides,
    } as any)
    return hooks
  }

  test("a worker request gets standing policy and the mailbox lines in that order", async () => {
    const policy = { required: true, mode: "coordinator", branch: "dev" }
    let counts = 0
    const hooks = await registerWith({
      commit: policy,
      messaging: { count: async () => { counts++; return 2 } },
      background: { otherParentAddresses: () => ["ses_peer"] },
    })
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system })
    expect(system.map((entry) => entry.text)).toEqual([
      coordinatorFlow(policy as any),
      AGENT_MESSAGE_INTERPRETATION,
      "goal-loop: 2 unread agent message(s). Call goal_msg_read to retrieve and clear them.",
      PEER_PARENTS_HINT,
    ])
    expect(counts).toBe(1)
  })

  test("a false tool-unavailable claim in the latest assistant turn gets one gentle line", async () => {
    const hooks = await registerWith()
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

  test("a revoked system or messages carrier reads as absent instead of throwing from Array.isArray", async () => {
    const revokedArray = () => {
      const handle = Proxy.revocable([], {})
      handle.revoke()
      return handle.proxy
    }
    const hooks = await registerWith()
    // Message shaping, the tool nudge and the agent-message check all narrow
    // event.messages; system stays a real array on the worker path.
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system, messages: revokedArray() })
    expect(system).toEqual([])
  })

  test("a revoked nested content carrier reads as absent through the whole context pipeline", async () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    const hooks = await registerWith()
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
  const registerResearchHooks = async () => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = { session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) } }
    await registerHooks({
      ctx,
      commit: { required: false },
      nestedHeadless: false,
      messaging: {},
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      resetPending: new Map<string, string>(),
      coldReplay: { summary: "", metadata: { recent: "" } },
    } as any)
    return hooks
  }

  test("research keeps read-only tools until the next ordinary prompt", async () => {
    const hooks = await registerResearchHooks()
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "research" } })
    const tools = Object.fromEntries(["read", "grep", "glob", "websearch", "webfetch", "edit", "write", "shell", "bash", "execute", "subagent", "claim"].map((name) => [name, {}]))
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools })
    expect(Object.keys(tools).sort()).toEqual(["glob", "grep", "read", "webfetch", "websearch"])

    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "ordinary prompt" } })
    const nextTools = { edit: {}, shell: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools: nextTools })
    expect(Object.keys(nextTools).sort()).toEqual(["edit", "read", "shell"])
  })

  test("an injected continuation keeps the sandbox but a work wake ends it", async () => {
    const hooks = await registerResearchHooks()
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "research" } })
    // Same-turn injected continuations are still the research turn: tools stay read-only.
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "continue" }, metadata: { source: "goal" } })
    const continuationTools = { edit: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools: continuationTools })
    expect(Object.keys(continuationTools).sort()).toEqual(["read"])

    // A work wake opens a new cycle: the sandbox must not strip its edit/shell/claim tools.
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: workWakeText("ses_research") }, metadata: { source: "goal" } })
    const wakeTools = { edit: {}, shell: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools: wakeTools })
    expect(Object.keys(wakeTools).sort()).toEqual(["edit", "read", "shell"])
  })

  test("the no-reset retry wake also ends the sandbox", async () => {
    const hooks = await registerResearchHooks()
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: "research" } })
    // The retry wake continues the cycle in the carried context: still an autonomous work
    // turn, so the sandbox must not leave it read-only (it could neither edit, shell nor claim).
    await hooks.prompt!({ sessionID: "ses_research", prompt: { text: workRetryText("ses_research") }, metadata: { source: "goal" } })
    const tools = { edit: {}, shell: {}, read: {}, claim: {} }
    await hooks.generate!({ sessionID: "ses_research", options: {}, tools })
    expect(Object.keys(tools).sort()).toEqual(["claim", "edit", "read", "shell"])
  })
})

describe("standing approvals ride the context hook", () => {
  test("a project's approvals are injected as one capped block", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-approvals-hook-"))
    mkdirSync(join(directory, ".goal-loop"), { recursive: true })
    writeFileSync(join(directory, ".goal-loop", "approvals.md"), "# Standing approvals\n\n- merge to main and push\n- deploy after push\n")
    try {
      const hooks: Record<string, (event: any) => any> = {}
      const ctx = { location: { directory }, session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) } }
      await registerHooks({
        ctx,
        commit: { required: false },
        nestedHeadless: false,
        messaging: { count: async () => 0 },
        background: { otherParentAddresses: () => [] },
        agentIdFor: async () => "build",
        resetPending: new Map<string, string>(),
        coldReplay: { summary: "", metadata: { recent: "" } },
      } as any)
      const system: Array<{ type: string; text: string }> = []
      await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system })
      const block = system.map((entry) => entry.text).find((text) => text.startsWith("Standing approvals"))
      expect(block).toBeDefined()
      expect(block ?? "").toContain("- merge to main and push")
      expect(block ?? "").toContain("- deploy after push")
      expect(block ?? "").toContain(".goal-loop/approvals.md")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
