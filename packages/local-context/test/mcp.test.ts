import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import { EVENTS_SCHEMA } from "../src/store.ts"
import { callTool, handleMessage, TOOLS, MCP_SERVER_NAME, runMcpServer } from "../src/mcp.ts"
import { CONTEXT_NOTICE } from "../src/retrieval.ts"
import { SOCKET_LINE_MAX_BYTES } from "../src/limits.ts"

const CLI = join(import.meta.dir, "..", "src", "cli.ts")

const makeDb = (): { dir: string; path: string } => {
  const dir = mkdtempSync(join(tmpdir(), "lc-mcp-"))
  const path = join(dir, "context.db")
  const db = new Database(path)
  db.exec(EVENTS_SCHEMA)
  db.prepare("INSERT INTO events (ts, source, kind, repo, cwd, payload, summary) VALUES (1, 'shell', 'command', '/r', '/r', '{\"cmd\":\"ls\"}', 'shell ls exit=0')").run()
  db.close()
  return { dir, path }
}

describe("MCP read-only server", () => {
  test("initialize", () => {
    const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize" }, ":memory:")!
    const result = res["result"] as Record<string, unknown>
    expect(result["serverInfo"]).toEqual({ name: MCP_SERVER_NAME, version: expect.any(String) })
    expect(result["capabilities"]).toEqual({ tools: { listChanged: false } })
  })

  test("tools/list exposes exactly the four read-only tools", () => {
    const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ":memory:")!
    const tools = (res["result"] as { tools: typeof TOOLS }).tools
    expect(tools.map((t) => t.name)).toEqual(["recent_context", "search_context", "session_summary", "get_event"])
    for (const tool of tools) {
      expect(tool.annotations.readOnlyHint).toBe(true)
      expect(tool.annotations.destructiveHint).toBe(false)
    }
    // No write/edit/delete tool exists.
    expect(tools.some((t) => /write|delete|insert|update|clear/i.test(t.name))).toBe(false)
  })

  test("notifications get no response", () => {
    expect(handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, ":memory:")).toBeUndefined()
  })

  test("shape-invalid requests get an invalid-request error instead of a silent drop or crash", () => {
    for (const bad of [null, 42, "ping", [], true]) {
      const res = handleMessage(bad, ":memory:")!
      expect(res["id"]).toBeNull()
      expect((res["error"] as { code: number }).code).toBe(-32600)
    }
    const badMethod = handleMessage({ jsonrpc: "2.0", id: 7, method: 42 }, ":memory:")!
    expect(badMethod["id"]).toBe(7)
    expect((badMethod["error"] as { code: number }).code).toBe(-32600)
  })

  test("tools/call with non-object params or arguments gets invalid-params, not unknown-tool/defaults", () => {
    for (const params of [42, "x", [], null]) {
      const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params }, ":memory:")!
      expect((res["error"] as { code: number }).code).toBe(-32602)
    }
    const badArgs = handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "recent_context", arguments: "x" } }, ":memory:")!
    expect((badArgs["error"] as { code: number }).code).toBe(-32602)
    const arrayArgs = handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "recent_context", arguments: [] } }, ":memory:")!
    expect((arrayArgs["error"] as { code: number }).code).toBe(-32602)
  })

  test("session_summary folds the newest events into one capped text; bad source errors", () => {
    const { dir, path } = makeDb()
    try {
      const out = callTool("session_summary", {}, path) as unknown as { summary: string; count: number; event_ids: number[] }
      expect(out.count).toBe(1)
      expect(out.event_ids).toEqual([1])
      expect(out.summary).toBe("- [1] shell ls exit=0")
      const bad = callTool("session_summary", { source: "bogus" }, path) as { error: string }
      expect(bad.error).toContain("source")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("tools/call recent_context / search_context / get_event", () => {
    const { dir, path } = makeDb()
    try {
      const recent = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recent_context", arguments: {} } }, path)!
      const recentText = ((recent["result"] as { content: { text: string }[] }).content[0]!.text)
      expect(JSON.parse(recentText).events).toHaveLength(1)
      expect((recent["result"] as { isError: boolean }).isError).toBe(false)

      const search = handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_context", arguments: { query: "ls" } } }, path)!
      expect(JSON.parse(((search["result"] as { content: { text: string }[] }).content[0]!.text)).count).toBe(1)

      const got = handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_event", arguments: { id: 1 } } }, path)!
      expect(JSON.parse(((got["result"] as { content: { text: string }[] }).content[0]!.text)).raw).toEqual({ cmd: "ls" })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("search_context requires query; unknown tool -> isError", () => {
    const noQuery = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_context", arguments: {} } }, ":memory:")!
    expect((noQuery["result"] as { isError: boolean }).isError).toBe(true)
    const unknown = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nope", arguments: {} } }, ":memory:")!
    expect((unknown["result"] as { isError: boolean }).isError).toBe(true)
  })

  test("get_event requires a positive integer id", () => {
    for (const id of [1.9, 0, -1, "1"]) {
      const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_event", arguments: { id } } }, ":memory:")!
      expect((res["result"] as { isError: boolean }).isError).toBe(true)
    }
  })

  test("invalid source/since values -> isError; valid ones still work", () => {
    const { dir, path } = makeDb()
    try {
      const call = (name: string, args: Record<string, unknown>) =>
        handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, path)!
      const isError = (res: Record<string, unknown>) => (res["result"] as { isError: boolean }).isError

      expect(isError(call("recent_context", { source: "bogus" }))).toBe(true)
      expect(isError(call("search_context", { query: "ls", source: "bogus" }))).toBe(true)
      expect(isError(call("recent_context", { source: "shell" }))).toBe(false)

      expect(isError(call("recent_context", { since: "garbage" }))).toBe(true)
      expect(isError(call("search_context", { query: "ls", since: "garbage" }))).toBe(true)
      expect(isError(call("recent_context", { since: true }))).toBe(true)
      expect(isError(call("recent_context", { since: null }))).toBe(false)
      expect(isError(call("recent_context", { since: "1h" }))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("tools/call without a string name -> -32602; object request id -> response id null", () => {
    const noName = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} }, ":memory:")!
    expect((noName["error"] as { code: number }).code).toBe(-32602)
    const ping = handleMessage({ jsonrpc: "2.0", id: {}, method: "ping" }, ":memory:")!
    expect(ping["id"]).toBeNull()
  })

  test("callTool treats non-record args as {} instead of crashing", () => {
    const { dir, path } = makeDb()
    try {
      const out = callTool("recent_context", null as never, path) as unknown as { events: unknown[] }
      expect(out.events).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("missing DB -> empty results, not crash", () => {
    const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recent_context", arguments: {} } }, "/nonexistent/x.db")!
    expect(JSON.parse(((res["result"] as { content: { text: string }[] }).content[0]!.text)).events).toEqual([])
    expect(callTool("recent_context", {}, "/nonexistent/x.db")).toEqual({ context_notice: CONTEXT_NOTICE, count: 0, truncated: false, events: [] })
    expect(callTool("search_context", { query: "foo" }, "/nonexistent/x.db")).toEqual({ context_notice: CONTEXT_NOTICE, count: 0, truncated: false, events: [] })
  })

  test("no automatic injection: silent until asked; garbage input -> parse error only", async () => {
    const writes: string[] = []
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = ((chunk: string) => { writes.push(String(chunk)); return true }) as typeof process.stdout.write
    try {
      async function* input(): AsyncIterable<string> {
        yield "" // nothing to ask
      }
      await runMcpServer(":memory:", input())
      expect(writes).toEqual([])
    } finally {
      process.stdout.write = origWrite
    }
  })
})

describe("MCP stdio loop framing", () => {
  interface Captured {
    readonly stdoutLines: string[]
    readonly stderrLines: string[]
  }

  const runChunks = async (chunks: readonly string[], dbFile = ":memory:"): Promise<Captured> => {
    const stdoutLines: string[] = []
    const stderrLines: string[] = []
    const origOut = process.stdout.write.bind(process.stdout)
    const origErr = process.stderr.write.bind(process.stderr)
    process.stdout.write = ((chunk: string) => { stdoutLines.push(String(chunk)); return true }) as typeof process.stdout.write
    process.stderr.write = ((chunk: string) => { stderrLines.push(String(chunk)); return true }) as typeof process.stderr.write
    try {
      async function* input(): AsyncIterable<string> {
        yield* chunks
      }
      await runMcpServer(dbFile, input())
    } finally {
      process.stdout.write = origOut
      process.stderr.write = origErr
    }
    return { stdoutLines, stderrLines }
  }

  const reply = (line: string): Record<string, unknown> => JSON.parse(line) as Record<string, unknown>

  test("a request split across chunks is answered once, whole", async () => {
    const { stdoutLines } = await runChunks(['{"jsonrpc":"2.0","id":7,"method":"pi', 'ng"}\n'])
    expect(stdoutLines).toHaveLength(1)
    expect(reply(stdoutLines[0]!)).toEqual({ jsonrpc: "2.0", id: 7, result: {} })
  })

  test("several requests in one chunk are each answered, in order, and blank lines are skipped", async () => {
    const { stdoutLines } = await runChunks(['{"jsonrpc":"2.0","id":1,"method":"ping"}\n\n   \n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n'])
    expect(stdoutLines.map((line) => reply(line)["id"])).toEqual([1, 2])
    expect((reply(stdoutLines[1]!)["result"] as { tools: unknown[] }).tools).toHaveLength(TOOLS.length)
  })

  test("a final line without a trailing newline is processed", async () => {
    const { stdoutLines } = await runChunks(['{"jsonrpc":"2.0","id":3,"method":"ping"}'])
    expect(stdoutLines.map((line) => reply(line)["id"])).toEqual([3])
  })

  test("a parse error answers -32700 and the loop keeps serving later lines", async () => {
    const { stdoutLines } = await runChunks(["not json\n", '{"jsonrpc":"2.0","id":4,"method":"ping"}\n'])
    expect(stdoutLines).toHaveLength(2)
    expect(reply(stdoutLines[0]!)).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })
    expect(reply(stdoutLines[1]!)["id"]).toBe(4)
  })

  test("an overlong UTF-8 line is rejected whole and later requests still run", async () => {
    const { stdoutLines } = await runChunks([
      "é".repeat(SOCKET_LINE_MAX_BYTES / 2 + 1),
      '{"jsonrpc":"2.0","id":99,"method":"ping"}\n',
      '{"jsonrpc":"2.0","id":10,"method":"ping"}\n',
    ])
    expect(stdoutLines).toHaveLength(2)
    expect(reply(stdoutLines[0]!)).toMatchObject({ id: null, error: { code: -32600, message: `invalid request: line exceeds ${SOCKET_LINE_MAX_BYTES} bytes` } })
    expect(reply(stdoutLines[1]!)).toEqual({ jsonrpc: "2.0", id: 10, result: {} })
  })

  test("a split astral character at the byte limit is accepted", async () => {
    const prefix = '{"jsonrpc":"2.0","id":12,"method":"ping","pad":"';
    const suffix = '"}';
    const astral = "😀";
    const padding = "x".repeat(SOCKET_LINE_MAX_BYTES - Buffer.byteLength(prefix + astral + suffix, "utf8"));
    const line = `${prefix}${padding}${astral}${suffix}`;
    const split = line.indexOf(astral) + 1;
    expect(Buffer.byteLength(line, "utf8")).toBe(SOCKET_LINE_MAX_BYTES);
    const { stdoutLines } = await runChunks([line.slice(0, split), `${line.slice(split)}\n`]);
    expect(stdoutLines).toHaveLength(1);
    expect(reply(stdoutLines[0]!)).toEqual({ jsonrpc: "2.0", id: 12, result: {} });
  });

  test("an unknown method gets a method-not-found error", async () => {
    const { stdoutLines } = await runChunks(['{"jsonrpc":"2.0","id":8,"method":"resources/list"}\n'])
    expect(reply(stdoutLines[0]!)).toEqual({ jsonrpc: "2.0", id: 8, error: { code: -32601, message: "method not found: resources/list" } })
  })

  test("notifications and non-object messages: silent notification, invalid-request reply", async () => {
    const { stdoutLines } = await runChunks(['{"jsonrpc":"2.0","method":"notifications/initialized"}\n', "42\n"])
    expect(stdoutLines).toHaveLength(1)
    expect(reply(stdoutLines[0]!)).toMatchObject({ id: null, error: { code: -32600 } })
  })

  test("a tool result of null is answered as null, not as an error", async () => {
    const { stdoutLines } = await runChunks(['{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_event","arguments":{"id":999}}}\n'])
    const toolResult = reply(stdoutLines[0]!)["result"] as { content: { text: string }[]; isError: boolean }
    expect(toolResult.isError).toBe(false)
    expect(toolResult.content[0]!.text).toBe("null")
  })

  test("a corrupt store traces the read failure on stderr and still answers with an empty page", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-mcp-corrupt-"))
    const corrupt = join(dir, "corrupt.db")
    writeFileSync(corrupt, "not a database")
    try {
      const { stdoutLines, stderrLines } = await runChunks(['{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"recent_context","arguments":{}}}\n'], corrupt)
      expect(stderrLines.join("")).toContain("local-context: store read failed:")
      const toolResult = reply(stdoutLines[0]!)["result"] as { content: { text: string }[]; isError: boolean }
      expect(toolResult.isError).toBe(false)
      expect(JSON.parse(toolResult.content[0]!.text).events).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the real stdin reader serves a piped request end to end", () => {
    const spawned = spawnSync("bun", [CLI, "mcp", "--db", ":memory:"], {
      input: '{"jsonrpc":"2.0","id":9,"method":"ping"}\n',
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(spawned.status).toBe(0)
    expect(reply(spawned.stdout.trim())).toEqual({ jsonrpc: "2.0", id: 9, result: {} })
  })

  test("the real stdin reader rejects an overlong NDJSON line and keeps serving", () => {
    const spawned = spawnSync("bun", [CLI, "mcp", "--db", ":memory:"], {
      input: `${"x".repeat(SOCKET_LINE_MAX_BYTES + 1024)}\n{"jsonrpc":"2.0","id":11,"method":"ping"}\n`,
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(spawned.status).toBe(0)
    const lines = spawned.stdout.trim().split("\n")
    expect(lines).toHaveLength(2)
    expect(reply(lines[0]!)).toMatchObject({ id: null, error: { code: -32600 } })
    expect(reply(lines[1]!)).toEqual({ jsonrpc: "2.0", id: 11, result: {} })
  })
})
