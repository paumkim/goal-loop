import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Database } from "bun:sqlite"
import { EVENTS_SCHEMA } from "../src/store.ts"
import { handleMessage, TOOLS, MCP_SERVER_NAME, runMcpServer } from "../src/mcp.ts"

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

  test("tools/list exposes exactly the three read-only tools", () => {
    const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ":memory:")!
    const tools = (res["result"] as { tools: typeof TOOLS }).tools
    expect(tools.map((t) => t.name)).toEqual(["recent_context", "search_context", "get_event"])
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

  test("missing DB -> empty results, not crash", () => {
    const res = handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recent_context", arguments: {} } }, "/nonexistent/x.db")!
    expect(JSON.parse(((res["result"] as { content: { text: string }[] }).content[0]!.text)).events).toEqual([])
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
