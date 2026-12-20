import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerHooks } from "../../src/plugin/host-hooks.ts"
import { AGENT_MESSAGE_INTERPRETATION, PEER_PARENTS_HINT } from "../../src/core/prompts/messaging.ts"
import { coordinatorFlow } from "../../src/core/prompts/policy.ts"
import { workRetryText, workWakeText } from "../../src/plugin/goal-loop/work-directive.ts"
import { maintainFlow } from "../../src/plugin/goal-loop/flows/maintain/index.ts"
import { reaFlow } from "../../src/plugin/goal-loop/flows/rea/index.ts"
import { checkReaToolPermission, isReaFlow, isReaGenerateTool, isReaToolAllowed } from "../../src/plugin/goal-loop/rea-permissions.ts"
import type { WorkFlow } from "../../src/plugin/goal-loop/work-flow.ts"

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
    // event.messages; system stays a real array on the worker patharness.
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
  const toolSet = () => ({ read: {}, grep: {}, glob: {}, shell: {}, bash: {}, edit: {}, write: {}, webfetch: {}, goal_msg_send: {} })
  const generate = async (hooks: Record<string, (event: any) => any>, sessionID: string, tools: Record<string, unknown>) => {
    await hooks.generate!({ sessionID, options: {}, tools })
    return Object.keys(tools).sort()
  }

  test("generate filters to local tools and execute.before rejects unsafe calls", async () => {
    const harness = await registerRea()
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: "work" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(["bash", "glob", "grep", "read", "shell"])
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
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(["bash", "glob", "grep", "read", "shell"])
    harness.setFlow(maintainFlow)
    await harness.hooks.prompt!({ sessionID: "ses_rea", prompt: { text: workWakeText("ses_rea") }, metadata: { source: "goal" } })
    expect(await generate(harness.hooks, "ses_rea", toolSet())).toEqual(Object.keys(toolSet()).sort())
  })

  test("a fresh hook registration re-resolves an armed session", async () => {
    const first = await registerRea()
    first.armed.add("ses_reload")
    expect(await generate(first.hooks, "ses_reload", toolSet())).toEqual(["bash", "glob", "grep", "read", "shell"])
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
})
const root = "/project"
const allowed = (tool: string, input: unknown): boolean => isReaToolAllowed(tool, input, root)

describe("REA host permissions", () => {
  test("recognizes REA by stable flow identity", () => {
    expect(isReaFlow(reaFlow)).toBe(true)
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
