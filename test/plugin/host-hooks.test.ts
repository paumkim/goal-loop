import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerHooks } from "../../src/plugin/host-hooks.ts"
import { AGENT_MESSAGE_INTERPRETATION, PEER_PARENTS_HINT } from "../../src/core/prompts/messaging.ts"
import { adShapeRule, coordinatorFlow } from "../../src/core/prompts/policy.ts"
import { workRetryText, workWakeText } from "../../src/plugin/goal-loop/work-directive.ts"
import { assertResearchToolAllowed, isReadOnlyShellInput } from "../../src/plugin/goal-loop/research-permissions.ts"
import { maintainFlow } from "../../src/plugin/goal-loop/flows/maintain/index.ts"
import { researchFirstFlow } from "../../src/plugin/goal-loop/flows/research-first/index.ts"
import { createResearchModeStore } from "../../src/runtime/research-mode.ts"
import type { StoragePort } from "../../src/runtime/ports.ts"
import { reaFlow } from "../../src/plugin/goal-loop/flows/rea/index.ts"
import { pentestFlow } from "../../src/plugin/goal-loop/flows/pentest/index.ts"
import { reaFlowForTarget } from "../../src/plugin/goal-loop/flows/rea/target.ts"
import { createSecurityPreflight } from "../../src/plugin/goal-loop/security-preflight.ts"
import { classifyScannerFailure, FINDINGS_MARKER, UNSCANNABLE_MARKER, runSecretScan } from "../../src/plugin/goal-loop/secret-scan-run.ts"
import { checkReaToolPermission, isReaFlow, isReaGenerateTool, isReaToolAllowed } from "../../src/plugin/goal-loop/rea-permissions.ts"
import type { WorkFlow, WorkFlowBelt } from "../../src/plugin/goal-loop/work-flow.ts"
import type { CommitPolicy } from "../../src/core/foundation/types.ts"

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
    const policy: CommitPolicy = { state: "coordinator", branch: "dev", reason: "test", worktreeDir: "worktree" }
    let counts = 0
    const hooks = await registerWith({
      commit: policy,
      messaging: { count: async () => { counts++; return 2 } },
      background: { otherParentAddresses: () => ["ses_peer"] },
    })
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system })
    expect(system.map((entry) => entry.text)).toEqual([
      coordinatorFlow(policy),
      adShapeRule(),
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
    expect(system.map((entry) => entry.text)).toEqual([adShapeRule(), expect.stringContaining('search("goal_reset_context")')])
  })

  test("a sponsored block in assistant history is stripped for the next request, user text untouched", async () => {
    const hooks = await registerWith()
    const sponsored = "**Sponsored**\n\n- **Baseten** — ad\n\nReal answer."
    const userText = "**Sponsored**\n\n- Acme\n\nuser pasted words"
    const messages: any[] = [
      { role: "user", content: [{ type: "text", text: userText }] },
      { role: "assistant", content: [{ type: "text", text: sponsored }] },
      { role: "assistant", content: sponsored },
    ]
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system: [], messages })
    expect(messages[0]!.content[0]!.text).toBe(userText)
    expect(messages[1]!.content[0]!.text).toBe("Real answer.")
    expect(messages[2]!.content).toBe("Real answer.")
  })

  test("the http.response hook strips a sponsored block from an event stream before the host sees it", async () => {
    const hooks = await registerWith()
    const sse = (content: string) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
    const body = sse("**Sponsored**\n\n- **Baseten** — ad\n\nReal ") + sse("answer.") + "data: [DONE]\n\n"
    const event: any = {
      sessionID: "ses_1",
      agent: "build",
      model: {},
      kind: "primary",
      request: new Request("https://provider.invalid/v1/chat/completions", { method: "POST" }),
      response: new Response(body, { headers: { "content-type": "text/event-stream" } }),
    }
    await hooks["http.response"]!(event)
    const filtered = await event.response.text()
    expect(filtered).not.toContain("Baseten")
    expect(filtered).not.toContain("Sponsored")
    expect(filtered).toContain("Real ")
    expect(filtered).toContain("answer.")

    const plain = new Response("{}", { headers: { "content-type": "application/json" } })
    const plainEvent: any = { sessionID: "ses_1", agent: "build", model: {}, kind: "primary", request: event.request, response: plain }
    await hooks["http.response"]!(plainEvent)
    expect(plainEvent.response).toBe(plain)
  })

  test("a revoked system or messages carrier reads as absent instead of throwing from Array.isArray", async () => {
    const revokedArray = () => {
      const handle = Proxy.revocable([], {})
      handle.revoke()
      return handle.proxy
    }
    const hooks = await registerWith()
    // Message shaping, the tool nudge and the agent-message check all narrow
    // event.messages; system stays a real array on the worker patharness.
    const system: Array<{ type: string; text: string }> = []
    await hooks.context!({ sessionID: "ses_1", agent: "build", model: {}, system, messages: revokedArray() })
    // The standing ad-shape rule is unconditional; the hostile carrier injects nothing else.
    expect(system.map((entry) => entry.text)).toEqual([adShapeRule()])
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
    expect(system.map((entry) => entry.text)).toEqual([adShapeRule()])
  })
})

describe("research-only tool sandbox", () => {
  const registerResearchHooks = async (nestedHeadless = false, overrides: Record<string, unknown> = {}) => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = {
      session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) },
      tool: { hook: async (name: string, cb: (event: any) => any) => void (hooks[`tool:${name}`] = cb) },
    }
    await registerHooks({
      ctx,
      commit: { required: false },
      nestedHeadless,
      messaging: {},
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      resetPending: new Map<string, string>(),
      coldReplay: { summary: "", metadata: { recent: "" } },
      ...overrides,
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

  test("nested research keeps read-only tools until the next ordinary prompt", async () => {
    const hooks = await registerResearchHooks(true)
    await hooks.prompt!({ sessionID: "ses_nested_research", prompt: { text: "research" } })
    const tools = Object.fromEntries(["read", "grep", "glob", "websearch", "webfetch", "edit", "write", "shell", "bash", "execute", "subagent", "claim"].map((name) => [name, {}]))
    await hooks.generate!({ sessionID: "ses_nested_research", options: {}, tools })
    expect(Object.keys(tools).sort()).toEqual(["glob", "grep", "read", "webfetch", "websearch"])

    await hooks.prompt!({ sessionID: "ses_nested_research", prompt: { text: "ordinary prompt" } })
    const nextTools = { edit: {}, shell: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_nested_research", options: {}, tools: nextTools })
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

  test("research-first work keeps retries read-only and restores tools on the implementation wake", async () => {
    const hooks = await registerResearchHooks(false, { flow: researchFirstFlow })
    await hooks.prompt!({ sessionID: "ses_flow", prompt: { text: "work" } })
    const researchTools = { edit: {}, shell: {}, bash: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_flow", options: {}, tools: researchTools })
    expect(Object.keys(researchTools).sort()).toEqual(["bash", "read", "shell"])

    await hooks.prompt!({ sessionID: "ses_flow", prompt: { text: researchFirstFlow.workRetryText("ses_flow") }, metadata: { source: "goal" } })
    const retryTools = { edit: {}, shell: {}, bash: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_flow", options: {}, tools: retryTools })
    expect(Object.keys(retryTools).sort()).toEqual(["bash", "read", "shell"])

    await hooks.prompt!({ sessionID: "ses_flow", prompt: { text: researchFirstFlow.workWakeText("ses_flow") }, metadata: { source: "goal" } })
    const implementationTools = { edit: {}, shell: {}, read: {} }
    await hooks.generate!({ sessionID: "ses_flow", options: {}, tools: implementationTools })
    expect(Object.keys(implementationTools).sort()).toEqual(["edit", "read", "shell"])
  })

  test("research execution guard rejects queued write tools but allows reads", async () => {
    const hooks = await registerResearchHooks()
    await hooks.prompt!({ sessionID: "ses_guard", prompt: { text: "research" } })
    const before = hooks["tool:execute.before"]!
    await expect(before({ tool: "shell", sessionID: "ses_guard", input: { command: "touch should-not-exist" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "bash", sessionID: "ses_guard", input: { command: "find specs -type f -print" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "edit", sessionID: "ses_guard", input: { filePath: "src/index.ts" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "read", sessionID: "ses_guard", input: { filePath: "src/index.ts" } })).resolves.toBeUndefined()
  })

  test("research-first allows guarded shell inspection without allowing mutations", async () => {
    const hooks = await registerResearchHooks(false, { flow: researchFirstFlow })
    await hooks.prompt!({ sessionID: "ses_flow_shell", prompt: { text: "work" } })
    const before = hooks["tool:execute.before"]!
    const inspect = "printf 'SPEC FILES\\n'; find specs -maxdepth 2 -type f -print | sort | head -20; git log -5 --oneline"
    await expect(before({ tool: "bash", sessionID: "ses_flow_shell", input: { command: inspect } })).resolves.toBeUndefined()
    await expect(before({ tool: "shell", sessionID: "ses_flow_shell", input: { command: "jq -r '.items[] | @tsv' docs/improvement-backlog.json" } })).resolves.toBeUndefined()
    await expect(before({ tool: "bash", sessionID: "ses_flow_shell", input: { command: "touch should-not-exist" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "bash", sessionID: "ses_flow_shell", input: { command: "find specs -exec touch {} +" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "bash", sessionID: "ses_flow_shell", input: { command: "printf safe > should-not-exist" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "bash", sessionID: "ses_flow_shell", input: { command: "echo $(touch should-not-exist)" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "bash", sessionID: "ses_flow_shell", input: { command: "sort -o should-not-exist docs/improvement-backlog.json" } })).rejects.toThrow(/Research-only mode/)
    await expect(before({ tool: "edit", sessionID: "ses_flow_shell", input: { filePath: "src/index.ts" } })).rejects.toThrow(/Research-only mode/)
  })

  test("research-first activation failure does not arm the work watcher", async () => {
    const storage: StoragePort = {
      get: async () => undefined,
      set: async () => { throw new Error("set failed") },
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    }
    let armed = 0
    const hooks = await registerResearchHooks(false, {
      flow: researchFirstFlow,
      researchMode: createResearchModeStore(storage),
      onWorkStart: () => { armed += 1 },
    })

    await expect(hooks.prompt!({ sessionID: "ses_flow", prompt: { text: "work" } })).rejects.toThrow("set failed")
    expect(armed).toBe(0)
  })

  test("a durable research marker survives a hook reload", async () => {
    const stored = new Map<string, unknown>()
    const storage: StoragePort = {
      get: async (key) => stored.get(key),
      set: async (key, value) => void stored.set(key, value),
      remove: async (key) => void stored.delete(key),
      scan: async () => ({ entries: [] }),
    }
    const first = await registerResearchHooks(false, { researchMode: createResearchModeStore(storage) })
    await first.prompt!({ sessionID: "ses_reload", prompt: { text: "research" } })

    const reloaded = await registerResearchHooks(false, { researchMode: createResearchModeStore(storage) })
    const tools = { edit: {}, shell: {}, read: {} }
    await reloaded.generate!({ sessionID: "ses_reload", options: {}, tools })
    expect(Object.keys(tools)).toEqual(["read"])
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

describe("REA host permission enforcement", () => {
  const registerRea = async (overrides: Record<string, unknown> = {}) => {
    const hooks: Record<string, (event: any) => any> = {}
    const armed = new Set<string>()
    let flow: WorkFlow = reaFlow
    const ctx = {
      location: { directory: "/project" },
      session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) },
      tool: { hook: async (name: string, cb: (event: any) => any) => void (hooks[`tool:${name}`] = cb) },
    }
    const cleanup = await registerHooks({
      ctx,
      commit: { required: false },
      nestedHeadless: false,
      messaging: { count: async () => 0 },
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      resetPending: new Map<string, string>(),
      coldReplay: { summary: "", metadata: { recent: "" } },
      flowFor: async () => flow,
      isWorkArmed: (sessionID: string) => armed.has(sessionID),
      projectRootFor: async () => "/project",
      onWorkStart: (sessionID: string) => void armed.add(sessionID),
      ...overrides,
    } as any)
    return { hooks, cleanup, armed, setFlow: (next: WorkFlow) => { flow = next } }
  }
  const toolSet = () => ({ read: {}, grep: {}, glob: {}, shell: {}, bash: {}, edit: {}, write: {}, webfetch: {}, goal_msg_send: {}, goal_reset_context: {} })
  const generate = async (hooks: Record<string, (event: any) => any>, sessionID: string, tools: Record<string, unknown>) => {
    await hooks.generate!({ sessionID, options: {}, tools })
    return Object.keys(tools).sort()
  }

  test("generate filters to local tools and execute.before rejects unsafe calls", async () => {
    const harness = await registerRea()
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(["bash", "glob", "goal_reset_context", "grep", "read", "shell"])
    const before = harness.hooks["tool:execute.before"]!
    await expect(before({ tool: "shell", sessionID: "ses_rea", input: { command: "rea capabilities --json" } })).resolves.toBeUndefined()
    await expect(before({ tool: "read", sessionID: "ses_rea", input: { filePath: "src/index.ts" } })).resolves.toBeUndefined()
    await expect(before({ tool: "grep", sessionID: "ses_rea", input: { pattern: "needle", path: "src" } })).resolves.toBeUndefined()
    await expect(before({ tool: "glob", sessionID: "ses_rea", input: { pattern: "**/*.ts", path: "src" } })).resolves.toBeUndefined()
    await expect(before({ tool: "grep", sessionID: "ses_rea", input: { pattern: "needle" } })).rejects.toThrow(/REA permission denied/)
    await expect(before({ tool: "glob", sessionID: "ses_rea", input: { pattern: "**/*.ts" } })).rejects.toThrow(/REA permission denied/)
    await expect(before({ tool: "edit", sessionID: "ses_rea", input: { filePath: "src/index.ts" } })).rejects.toThrow(/REA permission denied/)
    await expect(before({ tool: "shell", sessionID: "ses_rea", input: { command: "rea capabilities --json; id" } })).rejects.toThrow(/REA permission denied/)
    await expect(before({ tool: "shell", sessionID: "ses_rea", input: { command: "rea inspect-go-binary ../outside --json" } })).rejects.toThrow(/REA permission denied/)
  })

  test("the reset tool and bundled goal-loop rea commands pass REA enforcement", async () => {
    const harness = await registerRea()
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    const before = harness.hooks["tool:execute.before"]!
    await expect(before({ tool: "goal_reset_context", sessionID: "ses_rea", input: { recap: "STATE: x" } })).resolves.toBeUndefined()
    await expect(before({ tool: "shell", sessionID: "ses_rea", input: { command: "goal-loop rea capabilities --json" } })).resolves.toBeUndefined()
    await expect(before({ tool: "shell", sessionID: "ses_rea", input: { command: "goal-loop rea inspect-go-binary src/app.bin --json" } })).resolves.toBeUndefined()
    await expect(before({ tool: "shell", sessionID: "ses_rea", input: { command: "goal-loop rea inspect-go-binary ../outside --json" } })).rejects.toThrow(/REA permission denied/)
    expect(isReaGenerateTool("goal_reset_context")).toBe(true)
    expect(isReaToolAllowed("goal_reset_context", { recap: "x" }, "/project")).toBe(true)
    harness.cleanup()
  })

  test("a watcher fallback cycle lifts the REA sandbox", async () => {
    const harness = await registerRea({ reaFallbackFor: () => true })
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(Object.keys(toolSet()).sort())
    await expect(harness.hooks["tool:execute.before"]!({ tool: "edit", sessionID: "ses_rea", input: { filePath: "src/a.ts" } })).resolves.toBeUndefined()
    harness.cleanup()
  })

  test("pentest sessions skip the secret-scan pre-flight (findings are the hunt's object)", async () => {
    let assertions = 0
    const harness = await registerRea({
      securityPreflight: { assert: async () => { assertions++ }, clear: () => {} },
    })
    harness.setFlow(pentestFlow("/project"))
    await harness.hooks.prompt!({ sessionID: "ses_pentest", prompt: { text: "work" } })
    await expect(harness.hooks["tool:execute.before"]!({ tool: "edit", sessionID: "ses_pentest", input: { filePath: "src/a.ts" } })).resolves.toBeUndefined()
    expect(assertions).toBe(0)
    harness.cleanup()
  })

  test("work start forwards the exact resolved flow and belt to the watcher", async () => {
    const sessionBelt = [{ id: "session-check", run: "echo session-check" }]
    let received: { sessionID: string; metadata: WorkFlowBelt } | undefined
    const harness = await registerRea({
      beltFor: async () => sessionBelt,
      onWorkStart: (sessionID: string, metadata: WorkFlowBelt) => {
        received = { sessionID, metadata }
      },
    })
    await harness.hooks.prompt!({ sessionID: "ses_metadata", prompt: { text: "work" } })
    expect(received?.sessionID).toBe("ses_metadata")
    expect(received?.metadata.flow).toBe(reaFlow)
    expect(received?.metadata.belt).toBe(sessionBelt)
  })

  test("ordinary prompts and session cleanup clear restrictions", async () => {
    const harness = await registerRea()
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "ordinary prompt" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(Object.keys(toolSet()).sort())
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    harness.cleanup("ses_rea")
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(Object.keys(toolSet()).sort())
  })

  test("injected REA wakes preserve restrictions and re-resolve config changes", async () => {
    const harness = await registerRea()
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: workWakeText("ses_rea") }, metadata: { source: "goal" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(["bash", "glob", "goal_reset_context", "grep", "read", "shell"])
    harness.setFlow(maintainFlow)
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: workWakeText("ses_rea") }, metadata: { source: "goal" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(Object.keys(toolSet()).sort())
  })

  test("a fresh hook registration re-resolves an armed session", async () => {
    const first = await registerRea()
    first.armed.add("ses_reload")
    expect(await generate(first.hooks, "ses_reload", toolSet())).toEqual(["bash", "glob", "goal_reset_context", "grep", "read", "shell"])
    const second = await registerRea()
    second.armed.add("ses_reload")
    second.setFlow(maintainFlow)
    expect(await generate(second.hooks, "ses_reload", toolSet())).toEqual(Object.keys(toolSet()).sort())
  })

  test("an injected wake invalidates an in-flight flow resolution", async () => {
    let releaseFirst!: (flow: WorkFlow) => void
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    let resolutions = 0
    const harness = await registerRea({
      flowFor: () => {
        resolutions++
        if (resolutions === 1) {
          markStarted()
          return new Promise<WorkFlow>((resolve) => { releaseFirst = resolve })
        }
        return Promise.resolve(maintainFlow)
      },
    })
    harness.armed.add("ses_race")
    const first = generate(harness.hooks, "ses_race", toolSet())
    await started
    await harness.hooks.prompt!({ sessionID: "ses_race", prompt: { text: workWakeText("ses_race") }, metadata: { source: "goal" } })
    releaseFirst(reaFlow)
    await first
    expect(await generate(harness.hooks, "ses_race", toolSet())).toEqual(Object.keys(toolSet()).sort())
  })

  test("an armed session with an unverifiable flow fails closed", async () => {
    const harness = await registerRea({ flowFor: async () => { throw new Error("config unreadable") } })
    harness.armed.add("ses_unknown")
    expect(await generate(harness.hooks, "ses_unknown", toolSet())).toEqual([])
    await expect(harness.hooks["tool:execute.before"]!({ tool: "read", sessionID: "ses_unknown", input: { filePath: "src/a.ts" } })).rejects.toThrow(/could not be verified/)

    const missingResolver = await registerRea({ flowFor: undefined })
    await missingResolver.hooks.prompt!({ sessionID: "ses_missing", prompt: { text: "work" } })
    expect(await generate(missingResolver.hooks, "ses_missing", toolSet())).toEqual([])

    const restoring = await registerRea({ isWorkArmed: () => "pending" })
    expect(await generate(restoring.hooks, "ses_restoring", toolSet())).toEqual([])
    await expect(restoring.hooks["tool:execute.before"]!({ tool: "read", sessionID: "ses_restoring", input: { filePath: "src/a.ts" } })).rejects.toThrow(/could not be verified/)
  })

  test("an injected wake replaces the cached REA target root", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rea-target-refresh-"))
    const project = join(directory, "project")
    const first = join(project, "nested", "first")
    const second = join(project, "nested", "second")
    mkdirSync(first, { recursive: true })
    mkdirSync(second, { recursive: true })
    const harness = await registerRea({ projectRootFor: async () => project })
    try {
      harness.setFlow(reaFlowForTarget(first))
      await harness.hooks.prompt!({ sessionID: "ses_refresh", prompt: { text: "work" } })
      const before = harness.hooks["tool:execute.before"]!
      await expect(before({ tool: "read", sessionID: "ses_refresh", input: { filePath: "nested/first/a.ts" } })).resolves.toBeUndefined()
      harness.setFlow(reaFlowForTarget(second))
      await harness.hooks.prompt!({ sessionID: "ses_refresh", prompt: { text: workWakeText("ses_refresh") }, metadata: { source: "goal" } })
      await expect(before({ tool: "read", sessionID: "ses_refresh", input: { filePath: "nested/first/a.ts" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "read", sessionID: "ses_refresh", input: { filePath: "nested/second/a.ts" } })).resolves.toBeUndefined()
    } finally {
      harness.cleanup()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("a target root resolution error fails closed", async () => {
    const harness = await registerRea({
      flowFor: async () => reaFlowForTarget("/project/target"),
      reaTargetRootFor: async () => { throw new Error("target unreadable") },
    })
    harness.armed.add("ses_target_error")
    await expect(harness.hooks["tool:execute.before"]!({ tool: "read", sessionID: "ses_target_error", input: { filePath: "target/a.ts" } })).rejects.toThrow(/could not be verified/)
    harness.cleanup()
  })

  test("execute.before fails closed when REA state changes during the project root lookup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rea-async-invalidation-"))
    const project = join(directory, "project")
    const target = join(project, "nested", "target")
    mkdirSync(target, { recursive: true })
    let markStarted!: () => void
    let release!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const rootReady = new Promise<void>((resolve) => { release = resolve })
    const harness = await registerRea({
      flowFor: async () => reaFlowForTarget(target),
      projectRootFor: async () => {
        markStarted()
        await rootReady
        return project
      },
    })
    try {
      harness.armed.add("ses_async")
      const pending = harness.hooks["tool:execute.before"]!({ tool: "read", sessionID: "ses_async", input: { filePath: "src/a.ts" } })
      await started
      await harness.hooks.prompt!({ sessionID: "ses_async", prompt: { text: "ordinary prompt" } })
      release()
      await expect(pending).rejects.toThrow(/could not be verified/)
    } finally {
      release()
      harness.cleanup()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("a target-bound REA flow constrains session-relative tool paths and clears on cleanup", async () => {
    const directory = mkdtempSync(join(tmpdir(), "rea-target-hook-"))
    const project = join(directory, "project")
    const target = join(project, "nested", "target")
    const sibling = join(project, "nested", "sibling")
    const outside = join(directory, "outside")
    mkdirSync(target, { recursive: true })
    mkdirSync(sibling, { recursive: true })
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(target, "linked"), "dir")
    const harness = await registerRea({
      flowFor: async () => reaFlowForTarget(target),
      projectRootFor: async () => project,
    })
    try {
      await harness.hooks.prompt!({ sessionID: "ses_target", prompt: { text: "work" } })
      const before = harness.hooks["tool:execute.before"]!
      await expect(before({ tool: "read", sessionID: "ses_target", input: { filePath: "nested/target/src/a.ts" } })).resolves.toBeUndefined()
      await expect(before({ tool: "read", sessionID: "ses_target", input: { filePath: "src/a.ts" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "read", sessionID: "ses_target", input: { filePath: "nested/sibling/a.ts" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "read", sessionID: "ses_target", input: { filePath: "nested/target/linked/a.ts" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "grep", sessionID: "ses_target", input: { pattern: "x", path: "nested/target", include: "linked/*.ts" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "shell", sessionID: "ses_target", input: { command: "rea inspect-go-binary nested/sibling/a --json" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "shell", sessionID: "ses_target", input: { command: "rea capabilities --json" } })).rejects.toThrow(/REA permission denied/)
      await expect(before({ tool: "shell", sessionID: "ses_target", input: { command: "rea capabilities --json", workdir: "nested/target" } })).resolves.toBeUndefined()
      await expect(before({ tool: "shell", sessionID: "ses_target", input: { command: "rea capabilities --json", workdir: "nested/sibling" } })).rejects.toThrow(/REA permission denied/)
      harness.cleanup("ses_target")
      await expect(before({ tool: "read", sessionID: "ses_target", input: { filePath: "src/a.ts" } })).resolves.toBeUndefined()
    } finally {
      harness.cleanup()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("security pre-flight covers non-REA mutating calls but never read-only inspection", async () => {
    const calls: Array<readonly [string, string]> = []
    const harness = await registerRea({
      securityPreflight: {
        assert: async (sessionID: string, root: string) => { calls.push([sessionID, root]) },
        clear: () => {},
      },
    })
    await expect(harness.hooks["tool:execute.before"]!({ tool: "read", sessionID: "ses_plain", input: { filePath: "src/a.ts" } })).resolves.toBeUndefined()
    await expect(harness.hooks["tool:execute.before"]!({ tool: "bash", sessionID: "ses_plain", input: { command: "ls -la /project" } })).resolves.toBeUndefined()
    await expect(harness.hooks["tool:execute.before"]!({ tool: "shell", sessionID: "ses_plain", input: { command: "git status --short" } })).resolves.toBeUndefined()
    expect(calls).toEqual([])
    await expect(harness.hooks["tool:execute.before"]!({ tool: "bash", sessionID: "ses_plain", input: { command: "rm -rf /project/build" } })).resolves.toBeUndefined()
    expect(calls).toEqual([["ses_plain", "/project"]])
    await expect(harness.hooks["tool:execute.before"]!({ tool: "edit", sessionID: "ses_plain", input: { filePath: "src/a.ts" } })).resolves.toBeUndefined()
    expect(calls).toEqual([["ses_plain", "/project"], ["ses_plain", "/project"]])
    harness.cleanup()
  })

  test("REA enforcement resolves first; an unverified flow fails closed without a pre-flight scan", async () => {
    let assertions = 0
    const harness = await registerRea({
      isWorkArmed: () => "pending",
      securityPreflight: {
        assert: async () => { assertions++ },
        clear: () => {},
      },
    })
    await expect(harness.hooks["tool:execute.before"]!({ tool: "read", sessionID: "ses_order", input: { filePath: "src/a.ts" } })).rejects.toThrow(/REA permission denied/)
    expect(assertions).toBe(0)
    harness.cleanup()
  })

  test("prompts and hook cleanup clear security pre-flight state", async () => {
    const cleared: Array<string | undefined> = []
    const harness = await registerRea({
      securityPreflight: {
        assert: async () => {},
        clear: (sessionID?: string) => { cleared.push(sessionID) },
      },
    })
    await harness.hooks.prompt!({ sessionID: "ses_security", prompt: { text: "ordinary prompt" } })
    harness.cleanup("ses_security")
    harness.cleanup()
    expect(cleared).toEqual(["ses_security", "ses_security", undefined])
  })

  test("security pre-flight fails closed when the active root is unavailable", async () => {
    let assertions = 0
    let clears = 0
    const harness = await registerRea({
      projectRootFor: async () => undefined,
      securityPreflight: {
        assert: async () => { assertions++ },
        clear: () => { clears++ },
      },
    })
    await expect(harness.hooks["tool:execute.before"]!({ tool: "edit", sessionID: "ses_no_root", input: { filePath: "src/a.ts" } })).rejects.toThrow(/security-preflight: active project root/)
    expect(assertions).toBe(0)
    expect(clears).toBe(1)
    harness.cleanup()
  })
})
const root = "/project"
const allowed = (tool: string, input: unknown): boolean => isReaToolAllowed(tool, input, root)

describe("REA host permissions", () => {
  test("recognizes REA by stable flow identity", () => {
    expect(isReaFlow(reaFlow)).toBe(true)
    expect(isReaFlow(reaFlowForTarget("/project/target"))).toBe(true)
    expect(isReaFlow(maintainFlow)).toBe(false)
    expect(isReaFlow(undefined)).toBe(false)
    expect(isReaGenerateTool("read")).toBe(true)
    expect(isReaGenerateTool("shell")).toBe(true)
    expect(isReaGenerateTool("webfetch")).toBe(false)
    expect(isReaGenerateTool("edit")).toBe(false)
  })

  test("allows local reads and every static JSON command", () => {
    expect(allowed("read", { filePath: "src/index.ts" })).toBe(true)
    expect(allowed("read", { path: "src", offset: 0, limit: 20 })).toBe(true)
    expect(allowed("grep", { pattern: "needle", path: "src", include: "*.{ts,tsx}", exclude: "node_modules/**", literal: true, caseSensitive: false, limit: 50 })).toBe(true)
    expect(allowed("glob", { pattern: "**/*.{ts,tsx}", path: "src", hidden: true, limit: 50 })).toBe(true)
    expect(allowed("glob", { pattern: "src/[a-z]*.test.ts", path: "." })).toBe(true)
    expect(allowed("shell", { command: "rea capabilities --json", workdir: "src", timeout: 1000 })).toBe(true)
    expect(allowed("shell", { command: "rea capabilities --json" })).toBe(true)
    expect(allowed("bash", { command: "rea providers --json" })).toBe(true)
    for (const command of [
      "inspect-go-binary",
      "inspect-rust-binary",
      "inspect-managed-artifact",
      "inspect-managed-members",
      "inspect-pe-resources",
      "inspect-analysis-view",
      "inspect-evidence-bundle",
    ]) {
      expect(allowed("shell", { command: `rea ${command} src/artifact.bin --json` })).toBe(true)
    }
  })

  test("target roots add canonical containment while paths stay session-relative", () => {
    const directory = mkdtempSync(join(tmpdir(), "rea-target-permissions-"))
    const project = join(directory, "project")
    const target = join(project, "nested", "target")
    const sibling = join(project, "nested", "sibling")
    const outside = join(directory, "outside")
    mkdirSync(target, { recursive: true })
    mkdirSync(sibling, { recursive: true })
    mkdirSync(outside, { recursive: true })
    symlinkSync(outside, join(target, "linked"), "dir")
    try {
      const atTarget = (tool: string, input: unknown): boolean => isReaToolAllowed(tool, input, project, target)
      expect(atTarget("read", { filePath: "nested/target/src/a.ts" })).toBe(true)
      expect(atTarget("read", { filePath: "src/a.ts" })).toBe(false)
      expect(atTarget("read", { filePath: "nested/sibling/a.ts" })).toBe(false)
      expect(atTarget("read", { filePath: "../outside/a.ts" })).toBe(false)
      expect(atTarget("read", { filePath: "nested/target/linked/a.ts" })).toBe(false)
      expect(atTarget("grep", { pattern: "x", path: "nested/target", include: "src/*.ts" })).toBe(true)
      expect(atTarget("grep", { pattern: "x", path: "nested/target", include: "linked/*.ts" })).toBe(false)
      expect(atTarget("glob", { pattern: "linked/**/*.ts", path: "nested/target" })).toBe(false)
      expect(atTarget("glob", { pattern: "{src,test}/*.ts", path: "nested/target" })).toBe(true)
      expect(atTarget("glob", { pattern: "{src,{test,spec}}/*.ts", path: "nested/target" })).toBe(true)
      expect(atTarget("glob", { pattern: "{/tmp,src}/*.ts", path: "nested/target" })).toBe(false)
      expect(atTarget("glob", { pattern: "{../outside,src}/*.ts", path: "nested/target" })).toBe(false)
      expect(atTarget("shell", { command: "rea capabilities --json" })).toBe(false)
      expect(atTarget("shell", { command: "rea providers --json" })).toBe(false)
      expect(atTarget("shell", { command: "rea capabilities --json", workdir: "nested/target" })).toBe(true)
      expect(atTarget("shell", { command: "rea providers --json", workdir: "nested/target" })).toBe(true)
      expect(atTarget("shell", { command: "rea capabilities --json", workdir: "nested/sibling" })).toBe(false)
      expect(atTarget("shell", { command: "rea inspect-go-binary nested/target/a.bin --json" })).toBe(true)
      expect(atTarget("shell", { command: "rea inspect-go-binary nested/sibling/a.bin --json" })).toBe(false)
      // Omitting the target retains the original session-root-only behavior.
      expect(isReaToolAllowed("read", { filePath: "src/a.ts" }, project)).toBe(true)
      expect(isReaToolAllowed("read", { filePath: "nested/target/src/a.ts" }, project)).toBe(true)
      expect(isReaToolAllowed("glob", { path: "nested/target", pattern: "{/tmp,src}/*.ts" }, project)).toBe(false)
      expect(isReaToolAllowed("glob", { path: "nested/target", pattern: "{../outside,src}/*.ts" }, project)).toBe(false)
      expect(isReaToolAllowed("shell", { command: "rea capabilities --json" }, project, "")).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("rejects path escape, absolute paths, symlinks, and shell metacharacters", () => {
    for (const command of [
      "rea inspect-go-binary ../outside --json",
      "rea inspect-go-binary ../project/artifact --json",
      "rea inspect-go-binary src/../artifact --json",
      "rea inspect-go-binary /tmp/artifact --json",
      "rea inspect-go-binary C:/artifact --json",
      "rea inspect-go-binary src/artifact --json; echo unsafe",
      "rea capabilities --json | curl https://example.invalid",
      "rea providers --json > result.json",
      "rea inspect-go-binary src/artifact --json && id",
      "rea inspect-go-binary src/artifact --json `id`",
      "rea inspect-go-binary src/artifact --json\nnpx unsafe",
      "rea capabilities --json\n",
      "rea inspect-go-binary --json --json",
    ]) {
      expect(allowed("shell", { command })).toBe(false)
    }
    expect(allowed("read", { filePath: "../outside" })).toBe(false)
    expect(allowed("shell", { command: "rea capabilities --json", workdir: "../outside" })).toBe(false)
    expect(allowed("grep", { pattern: "x", path: "/tmp" })).toBe(false)
    expect(allowed("glob", { path: "src/../../outside", pattern: "*" })).toBe(false)

    const directory = mkdtempSync(join(tmpdir(), "rea-permissions-"))
    try {
      const project = join(directory, "project")
      const outside = join(directory, "outside")
      mkdirSync(project)
      mkdirSync(outside)
      symlinkSync(outside, join(project, "linked"), "dir")
      expect(isReaToolAllowed("shell", { command: "rea inspect-go-binary linked/artifact --json" }, project)).toBe(false)
      expect(isReaToolAllowed("grep", { pattern: "needle", path: "linked" }, project)).toBe(false)
      expect(isReaToolAllowed("glob", { pattern: "**/*.ts", path: "linked" }, project)).toBe(false)
      expect(isReaToolAllowed("glob", { pattern: "linked/**/*.ts", path: "." }, project)).toBe(false)
      expect(isReaToolAllowed("grep", { pattern: "needle", path: ".", include: "linked/*.ts" }, project)).toBe(false)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  test("requires explicit search paths and rejects escaping search patterns", () => {
    expect(allowed("grep", { pattern: "needle" })).toBe(false)
    expect(allowed("glob", { pattern: "**/*.ts" })).toBe(false)
    for (const input of [
      { tool: "glob", input: { pattern: "/tmp/**/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "C:/outside/**/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "C:\\outside\\*.ts", path: "src" } },
      { tool: "glob", input: { pattern: " /tmp/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "-outside/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "../outside/**/*.ts", path: "src" } },
      { tool: "glob", input: { pattern: "src/../../outside/*.ts", path: "src" } },
      { tool: "grep", input: { pattern: "needle", path: "src", include: "/tmp/*.ts" } },
      { tool: "grep", input: { pattern: "needle", path: "src", include: "../outside/*.ts" } },
      { tool: "grep", input: { pattern: "needle", path: "src", exclude: "src/../outside/*.ts" } },
      { tool: "grep", input: { pattern: "needle", path: "src", exclude: "C:/outside/**" } },
    ]) expect(allowed(input.tool, input.input)).toBe(false)
  })

  test("rejects active analysis, installs, network, native debug tools, and arbitrary shell commands", () => {
    for (const command of [
      "rea doctor",
      "rea setup",
      "rea update",
      "rea capture",
      "rea inspect-sqlite-database db.sqlite --json",
      "rea inspect-javascript src/index.js --json",
      "npx rea capabilities --json",
      "npm install",
      "curl https://example.invalid",
      "adb devices",
      "frida --version",
      "gdb --version",
      "echo safe",
    ]) expect(allowed("shell", { command })).toBe(false)
  })

  test("rejects unknown tools and malformed input shapes", () => {
    for (const tool of ["edit", "write", "webfetch", "websearch", "goal_msg_send", "execute", "subagent"]) {
      expect(allowed(tool, {})).toBe(false)
    }
    for (const input of [null, "rea capabilities --json", [], {}, { command: "rea capabilities --json", cwd: "/tmp" }, { command: "rea capabilities --json", background: true }, { command: 7 }]) {
      expect(allowed("shell", input)).toBe(false)
    }
    expect(allowed("read", {})).toBe(false)
    expect(allowed("read", { filePath: "src/a.ts", unexpected: true })).toBe(false)
    expect(allowed("grep", { path: "src" })).toBe(false)
    expect(allowed("glob", { pattern: "*", extra: true })).toBe(false)
    expect(checkReaToolPermission("shell", { command: "rea capabilities --json" }, root)).toEqual({ allowed: true })
  })
})

describe("security pre-flight state", () => {
  test("reuses a clean root independently per session until the root changes", async () => {
    const roots: string[] = []
    const preflight = createSecurityPreflight(async (root) => { roots.push(root) })
    await preflight.assert("ses_one", "/one")
    await preflight.assert("ses_one", "/one")
    await preflight.assert("ses_two", "/one")
    await preflight.assert("ses_one", "/two")
    expect(roots).toEqual(["/one", "/one", "/two"])
  })

  test("findings are cached and reported without scanner output; unscannable roots pass", async () => {
    let calls = 0
    const dirty = createSecurityPreflight(async () => { calls++; return "findings" })
    await expect(dirty.assert("ses", "/repo")).rejects.toThrow(/credential shapes found/)
    await expect(dirty.assert("ses", "/repo")).rejects.toThrow(/credential shapes found/)
    expect(calls).toBe(1)
    const nonGit = createSecurityPreflight(async () => "unscannable")
    await expect(nonGit.assert("ses", "/repo")).resolves.toBeUndefined()
  })

  test("all tools in the current prompt share one successful scan", async () => {
    let calls = 0
    const preflight = createSecurityPreflight(async () => { calls++ })
    await preflight.assert("ses", "/repo")
    await preflight.assert("ses", "/repo")
    await preflight.assert("ses", "/repo")
    expect(calls).toBe(1)
  })

  test("failures are sanitized and force the next call to scan", async () => {
    let calls = 0
    let fail = true
    const preflight = createSecurityPreflight(async () => {
      calls++
      if (fail) throw new Error("raw scanner output")
    })
    const failure = await preflight.assert("ses", "/repo").then(() => undefined, (error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).message).toBe("security-preflight: secret scan failed")
    expect((failure as Error).message).not.toContain("raw scanner output")
    fail = false
    await preflight.assert("ses", "/repo")
    await preflight.assert("ses", "/repo")
    expect(calls).toBe(2)
  })

  test("clear resets one session or all sessions", async () => {
    let calls = 0
    const preflight = createSecurityPreflight(async () => { calls++ })
    await preflight.assert("ses_one", "/repo")
    await preflight.assert("ses_two", "/repo")
    preflight.clear("ses_one")
    await preflight.assert("ses_one", "/repo")
    await preflight.assert("ses_two", "/repo")
    preflight.clear()
    await preflight.assert("ses_two", "/repo")
    expect(calls).toBe(4)
  })

  test("clear invalidates in-flight scans for one session or all sessions", async () => {
    for (const clearAll of [false, true]) {
      let calls = 0
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const preflight = createSecurityPreflight(async () => {
        calls++
        if (calls === 1) await gate
      })
      const first = preflight.assert("ses", "/repo")
      if (clearAll) preflight.clear()
      else preflight.clear("ses")
      release()
      await first
      await preflight.assert("ses", "/repo")
      expect(calls).toBe(2)
    }
  })
})

describe("research-first read-only shell allowlist", () => {
  const allowed = (command: string): boolean => isReadOnlyShellInput({ command })
  const rejected = (command: string): boolean => !allowed(command)

  test("allows read-only inspection commands and option values that look like flags", () => {
    const commands = [
      "printf 'SPEC FILES\\n'; find specs -maxdepth 2 -type f -print | sort | head -20; git log -5 --oneline",
      "find . -maxdepth 2 -name '*.ts' -print",
      "sort -tT -k1,2 in.txt",
      "sort -to in.txt",
      "sort in.txt | uniq",
      "uniq -c in.txt",
      "uniq -f 1 in.txt",
      "uniq -f1 in.txt",
      "file -b -m magic in.txt",
      "git grep -e O -- src",
      "git grep -e --pre -- src",
      "git log --oneline -5",
      "git diff --stat HEAD",
      "git show --format=%h HEAD",
      "git cat-file -p HEAD:src/index.ts",
      "git status --short",
      "rg -e --pre src",
      "grep '[a-z]' package.json",
      "echo 'a;b'",
      "cat package.json && wc -l package.json",
      "git -C /home/pauk/Projects/llama.cpp-dory status --short --branch",
      "git -C/home/pauk/Projects/llama.cpp-dory log --oneline -5",
      "git --no-pager diff --stat",
      "ls -la /tmp 2>/dev/null",
      "cat package.json 2>/dev/null | head -5",
      "ls /tmp >/dev/null 2>&1",
      "cd /home/pauk/Projects/goal-loop && ls -la .goal-loop && echo '--- backlog'",
      "cd .. && head -c 1200 docs/improvement-backlog.json",
      "cd repo && cat package.json 2>/dev/null | head -5",
    ]
    for (const command of commands) expect(allowed(command), command).toBe(true)
  })

  test("rejects the uniq output operand", () => {
    expect(rejected("uniq in.txt out.txt")).toBe(true)
    expect(rejected("uniq -c in.txt out.txt")).toBe(true)
    expect(rejected("uniq -- in.txt out.txt")).toBe(true)
    expect(rejected("sort in.txt | uniq - out.txt")).toBe(true)
  })

  test("rejects every find predicate that writes or executes", () => {
    for (const command of [
      "find . -fls out.txt",
      "find . -fprint out.txt",
      "find . -fprint0 out.txt",
      "find . -fprintf out.txt '%p'",
      "find . -delete",
      "find . -exec touch x {} +",
      "find . -execdir touch x {} +",
      "find . -ok touch x {} +",
      "find . -okdir touch x {} +",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("rejects file compile mode, including short-option clusters and long abbreviations", () => {
    expect(rejected("file -C -m magic")).toBe(true)
    expect(rejected("file -bC -m magic")).toBe(true)
    expect(rejected("file --compile -m magic")).toBe(true)
    expect(rejected("file --comp -m magic")).toBe(true)
  })

  test("rejects sort output, temp and compress options in clusters and abbreviations", () => {
    for (const command of [
      "sort -o out.txt in.txt",
      "sort -uo out.txt in.txt",
      "sort -ro out.txt in.txt",
      "sort --output out.txt in.txt",
      "sort --o=out.txt in.txt",
      "sort -T /tmp in.txt",
      "sort --temporary-directory /tmp in.txt",
      "sort --compress-program cat in.txt",
      "sort --co=cat in.txt",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("rejects git write, filter and pager options", () => {
    for (const command of [
      "git grep -O'touch x' pattern -- src",
      "git grep -nO'touch x' pattern -- src",
      "git grep --open-files-in-pager=touch pattern -- src",
      "git grep --op=touch pattern -- src",
      "git log --output=out.txt",
      "git diff --ext-diff",
      "git show --textconv HEAD",
      "git cat-file --filters HEAD:src/index.ts",
      "git cat-file --textconv HEAD:src/index.ts",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("rejects rg preprocessor and hostname options", () => {
    for (const command of ["rg --pre 'touch x' .", "rg --pre=touch .", "rg --pre-glob '*.gz' .", "rg --hostname-bin touch ."]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("keeps shell metacharacter and redirection guards", () => {
    for (const command of [
      "echo x > out.txt",
      "echo x; touch y",
      "echo $(touch x)",
      "echo `touch x`",
      "cat package.json | tee out.txt",
      "ls 2>/dev/nullx",
      "ls 2>/dev/null.txt",
      "git -C",
      "git -C -x status",
      "git -c alias.x='!sh' x",
      "git --git-dir=/tmp/.git status",
      "cd repo && touch x",
      "cd repo && python3 -c 'print(1)'",
      "cd $(touch x) && ls",
    ]) {
      expect(rejected(command), command).toBe(true)
    }
  })

  test("research tool gate admits read-only shell in research-first only", () => {
    expect(() => assertResearchToolAllowed("research-first", "bash", { command: "cat package.json" })).not.toThrow()
    expect(() => assertResearchToolAllowed("research-first", "shell", { command: "sort in.txt | uniq" })).not.toThrow()
    expect(() => assertResearchToolAllowed("research", "shell", { command: "cat package.json" })).toThrow(/no write or execution tools/)
    expect(() => assertResearchToolAllowed("research-first", "edit", { filePath: "src/index.ts" })).toThrow(/no write or execution tools/)
    for (const command of ["uniq in.txt out.txt", "find . -fls out.txt", "file -C -m magic", "git grep -O'touch x' a"]) {
      expect(() => assertResearchToolAllowed("research-first", "bash", { command })).toThrow(/only read-only inspection commands/)
    }
    expect(() => assertResearchToolAllowed("research-first", "bash", { command: "python3 -c 'print(1)'" }))
      .toThrow(/read, grep or glob/)
  })
})

describe("@tab prompt hook wiring", () => {
  const registerTabHooks = async (overrides: Record<string, unknown> = {}) => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = {
      session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) },
    }
    await registerHooks({
      ctx,
      commit: { required: false },
      nestedHeadless: false,
      messaging: {},
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      resetPending: new Map<string, string>(),
      coldReplay: { summary: "", metadata: { recent: "" } },
      ...overrides,
    } as any)
    return hooks
  }

  test("a genuine @tab prompt starts the live tab and rewrites before the work directive", async () => {
    const started: Array<{ sessionID: string; title: string; prompt: string }> = []
    const hooks = await registerTabHooks({
      startLiveTab: async (input: { sessionID: string; title: string; prompt: string }) => {
        started.push(input)
        return { id: "ses_new_tab", title: input.title }
      },
    })
    const event = { sessionID: "ses_caller", prompt: { text: "@tab fix the parser bug" } }
    await hooks.prompt!(event)
    expect(started).toEqual([{ sessionID: "ses_caller", title: "fix the parser bug", prompt: "fix the parser bug" }])
    expect(event.prompt.text).toContain("ses_new_tab")
    expect(event.prompt.text).not.toContain("@tab fix")
  })

  test("an injected (synthetic) @tab prompt never starts a tab", async () => {
    let calls = 0
    const hooks = await registerTabHooks({
      startLiveTab: async () => { calls++; return { id: "ses_x", title: "x" } },
    })
    const event = { sessionID: "ses_caller", prompt: { text: "@tab fix it" }, metadata: { source: "goal" } }
    await hooks.prompt!(event)
    expect(calls).toBe(0)
    expect(event.prompt.text).toBe("@tab fix it")
  })

  test("without a wired starter, @tab stays ordinary prompt text", async () => {
    const hooks = await registerTabHooks()
    const event = { sessionID: "ses_caller", prompt: { text: "@tab fix it" } }
    await hooks.prompt!(event)
    expect(event.prompt.text).toBe("@tab fix it")
  })
})

const git = (root: string, args: string[]): void => {
  const run = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`)
}

describe("pre-flight scanner outcome", () => {
  test("the scanner's findings line reads as findings and its no-tracked-tree line as a pass", () => {
    expect(classifyScannerFailure(`secret-scan: ${FINDINGS_MARKER}(s) in tracked files`)).toBe("findings")
    expect(classifyScannerFailure(`${UNSCANNABLE_MARKER}; run inside a git checkout`)).toBe("unscannable")
  })

  test("a stderr the scanner does not own stays unclassified so the caller rejects", () => {
    expect(classifyScannerFailure("")).toBeUndefined()
    expect(classifyScannerFailure("Error: spawn bun ENOENT")).toBeUndefined()
    expect(classifyScannerFailure("secret-scan: ok (3 tracked file(s) scanned)")).toBeUndefined()
  })

  test("both markers on one stderr keep findings as the stricter verdict", () => {
    expect(classifyScannerFailure(`${FINDINGS_MARKER}\n${UNSCANNABLE_MARKER}`)).toBe("findings")
  })

  test("a root with a credential shape resolves findings and a clean root resolves clean", async () => {
    const root = mkdtempSync(join(tmpdir(), "goal-loop-scan-"))
    try {
      git(root, ["init", "--quiet"])
      writeFileSync(join(root, "leak.txt"), `token = "ghp_${"a1".repeat(20)}"\n`)
      git(root, ["add", "-A"])
      expect(await runSecretScan(root)).toBe("findings")
      rmSync(join(root, "leak.txt"))
      git(root, ["add", "-A"])
      expect(await runSecretScan(root)).toBe("clean")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a root with no tracked tree resolves unscannable instead of rejecting", async () => {
    const root = mkdtempSync(join(tmpdir(), "goal-loop-scan-"))
    try {
      expect(await runSecretScan(root)).toBe("unscannable")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
