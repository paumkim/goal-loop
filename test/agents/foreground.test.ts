/** The opt-in foreground wrappers: default is a no-op; opt-in restores v1 task/shell behavior. */
import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  FOREGROUND_TIMEOUT_MS,
  MAX_FOREGROUND_OUTPUT,
  applyForeground,
  assistantTextFromEvent,
  createShellExits,
  createSubagentTextBuffer,
  registerForeground,
  type ToolEditor,
  type ToolInfo,
} from "../../src/agents/foreground.ts"
const tool = (name: string, execute: ToolInfo["execute"]): ToolInfo => ({ name, execute })
function editorWith(tools: Record<string, ToolInfo>) {
  const updates: string[] = []
  const editor: ToolEditor = {
    get(id) {
      const found = tools[id]
      return found ? { ...found, id } : undefined
    },
    update(id, update) {
      updates.push(id)
      update(tools[id]!)
    },
  }
  return { editor, updates, tools }
}
const noShell = { waitExit: async () => {} }
describe("foreground wrappers", () => {
  test("stock settings leave every tool untouched", () => {
    const original = async () => ({})
    const { editor, updates, tools } = editorWith({
      subagent: tool("subagent", original),
      task: tool("task", original),
      shell: tool("shell", original),
      bash: tool("bash", original),
    })
    applyForeground(
      editor,
      { subagentForeground: false, shellForeground: false },
      { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell },
    )
    expect(updates).toEqual([])
    expect(tools.subagent!.execute).toBe(original)
    expect(tools.shell!.execute).toBe(original)
  })
  test("subagent wrapper waits for the child and returns its final text", async () => {
    const waited: string[] = []
    const buffer = createSubagentTextBuffer()
    buffer.ingest({
      type: "message.updated",
      properties: { sessionID: "ses_child", info: { type: "assistant", content: [{ type: "text", text: "child answer" }] } },
    })
    const { editor, tools } = editorWith({
      subagent: tool("subagent", async () => ({ output: { sessionID: "ses_child" } })),
    })
    applyForeground(
      editor,
      { subagentForeground: true, shellForeground: false },
      {
        subagent: {
          wait: async (sessionID) => {
            waited.push(sessionID)
          },
          latestText: buffer.latest,
        },
        shell: noShell,
      },
    )
    const result = await tools.subagent!.execute({}, {})
    expect(waited).toEqual(["ses_child"])
    expect(result.output).toBe("child answer")
    expect((result.metadata as Record<string, unknown>).foreground).toBe(true)
  })
  test("subagent wrapper covers the task alias and falls back when no text was buffered", async () => {
    const { editor, updates, tools } = editorWith({
      task: tool("task", async () => ({ output: { sessionID: "ses_child" } })),
    })
    applyForeground(
      editor,
      { subagentForeground: true, shellForeground: false },
      { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell },
    )
    expect(updates).toEqual(["task"])
    const result = await tools.task!.execute({}, {})
    expect(result.output).toBe("Subagent completed without a text response.")
  })
  test("a failed subagent wait warns but still returns the buffered text", async () => {
    const buffer = createSubagentTextBuffer()
    buffer.ingest({
      type: "message.updated",
      properties: { sessionID: "ses_child", info: { type: "assistant", content: [{ type: "text", text: "child answer" }] } },
    })
    const { editor, tools } = editorWith({
      subagent: tool("subagent", async () => ({ output: { sessionID: "ses_child" } })),
    })
    applyForeground(
      editor,
      { subagentForeground: true, shellForeground: false },
      {
        subagent: {
          wait: async () => {
            throw new Error("host wait exploded")
          },
          latestText: buffer.latest,
        },
        shell: noShell,
      },
    )
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    try {
      const result = await tools.subagent!.execute({}, {})
      expect(result.output).toBe("child answer")
      expect((result.metadata as Record<string, unknown>).foreground).toBe(true)
    } finally {
      console.warn = originalWarn
    }
    // A host wait failure must not pass as a user stop: both stay visible in the log.
    expect(warnings.some((line) => line.includes("foreground subagent wait failed"))).toBe(true)
    expect(warnings.some((line) => line.includes("ses_child") && line.includes("host wait exploded"))).toBe(true)
  })
  test("a user stop ends the subagent wait silently", async () => {
    const buffer = createSubagentTextBuffer()
    buffer.ingest({
      type: "message.updated",
      properties: { sessionID: "ses_child", info: { type: "assistant", content: [{ type: "text", text: "child answer" }] } },
    })
    const { editor, tools } = editorWith({
      subagent: tool("subagent", async () => ({ output: { sessionID: "ses_child" } })),
    })
    applyForeground(
      editor,
      { subagentForeground: true, shellForeground: false },
      { subagent: { wait: () => new Promise(() => {}), latestText: buffer.latest }, shell: noShell },
    )
    const stopSignal = new AbortController()
    stopSignal.abort()
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "))
    try {
      const result = await tools.subagent!.execute({}, { signal: stopSignal.signal })
      expect(result.output).toBe("child answer")
    } finally {
      console.warn = originalWarn
    }
    expect(warnings.some((line) => line.includes("foreground subagent wait failed"))).toBe(false)
  })
  test("a throwing logger does not block the buffered-text fallback when the wait fails", async () => {
    const { editor, tools } = editorWith({
      subagent: tool("subagent", async () => ({ output: { sessionID: "ses_child" } })),
    })
    applyForeground(
      editor,
      { subagentForeground: true, shellForeground: false },
      {
        subagent: {
          wait: async () => {
            throw new Error("host wait exploded")
          },
          latestText: () => "child answer",
        },
        shell: noShell,
      },
    )
    const originalWarn = console.warn
    console.warn = () => {
      throw new Error("logger failed")
    }
    try {
      const result = await tools.subagent!.execute({}, {})
      expect(result.output).toBe("child answer")
    } finally {
      console.warn = originalWarn
    }
  })
  test("shell wrapper forces background false and the long timeout", async () => {
    const seen: Record<string, unknown>[] = []
    const exits: string[] = []
    const { editor, tools } = editorWith({
      shell: tool("shell", async (input) => {
        seen.push(input as Record<string, unknown>)
        return { output: { shellID: "sh1", output: "partial", outputPath: "/tmp/sh1.log" }, metadata: { status: "running" } }
      }),
    })
    applyForeground(
      editor,
      { subagentForeground: false, shellForeground: true },
      {
        subagent: { wait: async () => {}, latestText: () => undefined },
        shell: {
          waitExit: async (shellID) => {
            exits.push(shellID)
          },
          readOutput: () => "final output",
        },
      },
    )
    const result = await tools.shell!.execute({ command: "make", background: true }, {})
    expect(seen[0]).toEqual({ command: "make", background: false, timeout: FOREGROUND_TIMEOUT_MS })
    expect(exits).toEqual(["sh1"])
    expect((result.output as Record<string, unknown>).output).toBe("final output")
    expect((result.metadata as Record<string, unknown>).status).toBe("completed")
  })
  test("a failed default shell output read warns but still returns the inline output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-foreground-shell-"))
    const missingPath = join(dir, "missing.log")
    try {
      const { editor, tools } = editorWith({
        shell: tool("shell", async () => ({
          output: { shellID: "sh1", output: "partial", outputPath: missingPath },
          metadata: { status: "running" },
        })),
      })
      applyForeground(
        editor,
        { subagentForeground: false, shellForeground: true },
        { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell },
      )
      const warnings: string[] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
      try {
        const result = await tools.shell!.execute({ command: "make" }, {})
        expect((result.output as Record<string, unknown>).output).toBe("partial")
        expect((result.metadata as Record<string, unknown>).status).toBe("completed")
      } finally {
        console.warn = originalWarn
      }
      // The partial inline text must not pass as the full streamed output with no trace.
      expect(warnings.some((line) => line.includes("foreground shell output read failed"))).toBe(true)
      expect(warnings.some((line) => line.includes(missingPath))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  test("a successful default shell output read returns the file text silently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-foreground-shell-"))
    const outputPath = join(dir, "sh1.log")
    writeFileSync(outputPath, "streamed final output")
    try {
      const { editor, tools } = editorWith({
        shell: tool("shell", async () => ({
          output: { shellID: "sh1", output: "partial", outputPath },
          metadata: { status: "running" },
        })),
      })
      applyForeground(
        editor,
        { subagentForeground: false, shellForeground: true },
        { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell },
      )
      const warnings: string[] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "))
      try {
        const result = await tools.shell!.execute({ command: "make" }, {})
        expect((result.output as Record<string, unknown>).output).toBe("streamed final output")
      } finally {
        console.warn = originalWarn
      }
      expect(warnings).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  test("a streamed output over the cap keeps its tail on a clean surrogate boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-foreground-shell-"))
    const outputPath = join(dir, "sh1.log")
    const kept = "z".repeat(MAX_FOREGROUND_OUTPUT - 1)
    // The kept window would start on the emoji's low half: the pair is dropped whole, never half kept.
    writeFileSync(outputPath, `${"x".repeat(MAX_FOREGROUND_OUTPUT - 1)}\u{1F600}${kept}`)
    try {
      const { editor, tools } = editorWith({
        shell: tool("shell", async () => ({
          output: { shellID: "sh1", output: "partial", outputPath },
          metadata: { status: "running" },
        })),
      })
      applyForeground(editor, { subagentForeground: false, shellForeground: true }, { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell })
      const result = await tools.shell!.execute({ command: "make" }, {})
      expect((result.output as Record<string, unknown>).output).toBe(kept)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  test("a throwing logger does not block the inline fallback when the output read fails", async () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-foreground-shell-"))
    const missingPath = join(dir, "missing.log")
    try {
      const { editor, tools } = editorWith({
        shell: tool("shell", async () => ({
          output: { shellID: "sh1", output: "partial", outputPath: missingPath },
          metadata: { status: "running" },
        })),
      })
      applyForeground(
        editor,
        { subagentForeground: false, shellForeground: true },
        { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell },
      )
      const originalWarn = console.warn
      console.warn = () => {
        throw new Error("logger failed")
      }
      try {
        const result = await tools.shell!.execute({ command: "make" }, {})
        expect((result.output as Record<string, unknown>).output).toBe("partial")
        expect((result.metadata as Record<string, unknown>).status).toBe("completed")
      } finally {
        console.warn = originalWarn
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  test("shell wrapper covers the bash alias", () => {
    const { editor, updates } = editorWith({ bash: tool("bash", async () => ({})) })
    applyForeground(
      editor,
      { subagentForeground: false, shellForeground: true },
      { subagent: { wait: async () => {}, latestText: () => undefined }, shell: noShell },
    )
    expect(updates).toEqual(["bash"])
  })
})
describe("shell exit tracking", () => {
  test("an exit ingested before the wait resolves it immediately", async () => {
    const exits = createShellExits()
    exits.ingest({ type: "shell.exited", properties: { id: "sh_fast" } })
    // A fast command must not hang the wait: the exit is remembered, not missed.
    await exits.waitExit("sh_fast")
  })
  test("a wait placed first resolves when the exit arrives", async () => {
    const exits = createShellExits()
    let settled = false
    const waiting = exits.waitExit("sh_slow").then(() => (settled = true))
    await Promise.resolve()
    expect(settled).toBe(false)
    // The runtime's envelope shape: the id sits under `data`, not `properties`.
    exits.ingest({ type: "shell.exited", data: { id: "sh_slow" } })
    await waiting
    expect(settled).toBe(true)
  })
  test("only the named shell resolves, and a non-string id is ignored", async () => {
    const exits = createShellExits()
    const resolved: string[] = []
    const firstWait = exits.waitExit("sh_a").then(() => resolved.push("a"))
    void exits.waitExit("sh_b").then(() => resolved.push("b"))
    exits.ingest({ properties: { id: 42 } })
    exits.ingest({ properties: { id: "sh_a" } })
    await firstWait
    await Promise.resolve()
    expect(resolved).toEqual(["a"])
  })
  test("a repeated exit is harmless and a later wait still resolves", async () => {
    const exits = createShellExits()
    exits.ingest({ properties: { id: "sh_once" } })
    await exits.waitExit("sh_once")
    exits.ingest({ properties: { id: "sh_once" } })
    await exits.waitExit("sh_once")
  })
  test("the registered event stream feeds shell exits, not just buffered text", async () => {
    const { editor, tools } = editorWith({
      shell: tool("shell", async () => ({ output: { shellID: "sh_stream" }, metadata: { status: "running" } })),
    })
    const ctx = {
      tool: { transform: async (fn: (editor: unknown) => void) => fn(editor) },
      session: { wait: async () => {} },
      event: {
        subscribe: async function* () {
          yield { type: "shell.exited", properties: { id: "sh_stream" } }
        },
      },
    }
    await registerForeground(ctx as never, { subagentForeground: false, shellForeground: true })
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The exit arrived through the stream: the wrapped call must not hang waiting for it.
    const result = await tools.shell!.execute({ command: "make" }, {})
    expect((result.metadata as Record<string, unknown>).status).toBe("completed")
  })
  test("a wrapped shell tool waits for the real exit and returns the streamed output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-foreground-exit-"))
    const outputPath = join(dir, "sh.log")
    writeFileSync(outputPath, "streamed after exit")
    try {
      const exits = createShellExits()
      const { editor, tools } = editorWith({
        shell: tool("shell", async () => ({
          output: { shellID: "sh_wrap", output: "inline", outputPath },
          metadata: { status: "running" },
        })),
      })
      applyForeground(
        editor,
        { subagentForeground: false, shellForeground: true },
        { subagent: { wait: async () => {}, latestText: () => undefined }, shell: { waitExit: exits.waitExit } },
      )
      let settled = false
      const running = tools.shell!.execute({ command: "make" }, {}).then((result) => {
        settled = true
        return result
      })
      for (let i = 0; i < 10; i += 1) await Promise.resolve()
      expect(settled).toBe(false)
      exits.ingest({ type: "shell.exited", properties: { id: "sh_wrap" } })
      const result = await running
      expect(settled).toBe(true)
      expect((result.output as Record<string, unknown>).output).toBe("streamed after exit")
      expect((result.metadata as Record<string, unknown>).status).toBe("completed")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
describe("registerForeground event stream", () => {
  function ctxWithDroppingStream() {
    const { editor } = editorWith({ subagent: tool("subagent", async () => ({ output: { sessionID: "ses_child" } })) })
    return {
      tool: {
        transform: async (fn: (editor: unknown) => void) => fn(editor),
      },
      session: { wait: async () => {} },
      event: {
        subscribe: async function* () {
          throw new Error("event stream dropped")
        },
      },
    }
  }
  const flushStream = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  test("a dropped event stream warns instead of dying silently", async () => {
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "))
    try {
      await registerForeground(ctxWithDroppingStream() as never, { subagentForeground: true, shellForeground: false })
      await flushStream()
    } finally {
      console.warn = originalWarn
    }
    // The stream feeds both wrappers and never resubscribes: a silent drop freezes the buffered
    // text and shell exits forever with no trace.
    expect(warnings.some((line) => line.includes("foreground event stream"))).toBe(true)
    expect(warnings.some((line) => line.includes("event stream dropped"))).toBe(true)
  })
  test("a throwing logger does not turn a dropped stream into an unhandled rejection", async () => {
    const originalWarn = console.warn
    console.warn = () => {
      throw new Error("logger failed")
    }
    try {
      await registerForeground(ctxWithDroppingStream() as never, { subagentForeground: true, shellForeground: false })
      await flushStream()
    } finally {
      console.warn = originalWarn
    }
  })
})
describe("event parsing", () => {
  test("only assistant text parts count", () => {
    expect(assistantTextFromEvent({ properties: { info: { type: "user", content: [{ type: "text", text: "hi" }] } } })).toBeUndefined()
    expect(
      assistantTextFromEvent({
        properties: { info: { type: "assistant", content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] } },
      }),
    ).toBe("a\n\nb")
  })
  test("a revoked content carrier reads as no text instead of throwing", () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    expect(assistantTextFromEvent({ properties: { info: { type: "assistant", content: handle.proxy } } })).toBeUndefined()
  })
  test("array payloads are not records, so they never parse as an event or message", () => {
    expect(assistantTextFromEvent(["assistant"])).toBeUndefined()
    expect(assistantTextFromEvent({ properties: [{ info: { type: "assistant", content: [{ type: "text", text: "hi" }] } }] })).toBeUndefined()
  })
})