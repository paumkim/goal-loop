import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import type { StoragePort } from "../../src/runtime/ports.ts"
import {
  extractSessionReportText,
  loadSessionReports,
  renderSessionReports,
  saveSessionReport,
  SESSION_REPORT_PREFIX,
} from "../../src/session-reports.ts"

function memoryStorage(): { port: StoragePort; map: Map<string, unknown> } {
  const map = new Map<string, unknown>()
  const port: StoragePort = {
    get: async (key) => map.get(key),
    set: async (key, value) => void map.set(key, value),
    remove: async (key) => void map.delete(key),
    scan: async ({ prefix }) => ({
      entries: [...map].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    }),
  }
  return { port, map }
}

const assistant = (parts: unknown[]) => ({ type: "assistant", content: parts })

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until && !predicate()) await new Promise((r) => setTimeout(r, 10))
  if (!predicate()) throw new Error("timed out waiting for a session report")
}

/** Enough of a host context to load the plugin and deliver terminal events. */
function fakeContext(reportText: string, eventTypes: readonly string[]) {
  const directory = mkdtempSync(join(tmpdir(), "goal-session-report-"))
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }))
  const git = join(directory, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  const { port: storage, map } = memoryStorage()
  const tools: any[] = []
  const messages = [
    assistant([{ type: "tool", name: "bash" }, { type: "text", text: "working on it" }]),
    assistant([{ type: "text", text: reportText }]),
    assistant([{ type: "tool", name: "bash" }]),
  ]
  const ctx = {
    options: {},
    location: { directory },
    agent: { transform: async (fn: (editor: any) => void) => fn({ update: () => {} }) },
    session: {
      prompt: async () => {},
      synthetic: async () => {},
      get: async (input: any) => ({ id: input.sessionID, parentID: undefined, tokens: {} }),
      context: async () => messages,
      compact: async () => {},
      hook: async () => {},
    },
    rpc: { register: async () => ({ events: { emit: async () => {} } }) },
    command: { transform: async (fn: (editor: any) => void) => fn({ add: () => {} }) },
    tool: {
      transform: async (fn: (editor: any) => void) => fn({
        add: (tool: any) => void tools.push(tool),
        update: () => {}, remove: () => {}, list: () => tools, namespace: () => {},
      }),
      hook: async () => {},
    },
    storage,
    event: {
      subscribe: async function* () {
        for (const [i, type] of eventTypes.entries()) {
          yield { id: `terminal-${i}`, type, data: { sessionID: "ses_worker" } }
        }
      },
    },
  }
  return { ctx, tools, map }
}

/** Host-shaped storage: scan returns one page and a cursor, so a cap must follow `next`. */
function pagedStorage(pageSize = 20): { port: StoragePort; map: Map<string, unknown>; scans: number } {
  const map = new Map<string, unknown>()
  let scans = 0
  const port: StoragePort = {
    get: async (key) => map.get(key),
    set: async (key, value) => void map.set(key, value),
    remove: async (key) => void map.delete(key),
    scan: async ({ prefix, after, limit }) => {
      scans++
      const keys = [...map.keys()].filter((key) => key.startsWith(prefix)).sort()
      const start = after ? keys.findIndex((key) => key > after) : 0
      const page = keys.slice(start < 0 ? keys.length : start, (start < 0 ? keys.length : start) + (limit ?? pageSize))
      return {
        entries: page.map((key) => ({ key, value: map.get(key) })),
        ...(page.length === pageSize || (after && page.length > 0) ? { next: page[page.length - 1] } : {}),
      }
    },
  }
  return { port, map, get scans() { return scans } }
}

describe("session report helpers", () => {
  test("the newest text-bearing assistant message wins, including a tool-only tail", () => {
    const messages = [
      assistant([{ type: "text", text: "old report" }]),
      assistant([{ type: "tool", name: "bash" }]),
      assistant([{ type: "text", text: "first part" }, { type: "text", text: "second part" }]),
      assistant([{ type: "tool", name: "bash" }]),
    ]
    expect(extractSessionReportText(messages)).toBe("first part\nsecond part")
  })

  test("tool-only and empty-text messages are not reports", () => {
    expect(extractSessionReportText([
      assistant([{ type: "tool", name: "bash" }]),
      assistant([{ type: "text", text: "   " }]),
    ])).toBeUndefined()
    expect(extractSessionReportText([])).toBeUndefined()
  })

  test("the report cap keeps the beginning and the end within the budget", () => {
    const text = `START ${"x".repeat(500)} END`
    const capped = extractSessionReportText([assistant([{ type: "text", text }])], 40)!
    expect(capped).toContain("START")
    expect(capped).toContain("END")
    expect(capped.length).toBeLessThanOrEqual(40)
  })

  test("the cap applies across host scan pages", async () => {
    const storage = pagedStorage(20)
    const { port, map } = storage
    for (let i = 1; i <= 100; i++) await saveSessionReport(port, { sessionID: `ses_${i}`, at: i, text: `report ${i}` }, 60)
    expect(map.size).toBe(60)
    expect(storage.scans).toBeGreaterThan(100)
    expect((await loadSessionReports(port)).length).toBe(60)
  })

  test("save, load and cap reports with an in-memory storage port", async () => {
    const { port, map } = memoryStorage()
    for (let i = 1; i <= 4; i++) {
      await saveSessionReport(port, { sessionID: `ses_${i}`, at: i, text: `report ${i}` }, 3)
    }
    expect([...map.keys()]).toEqual([
      `${SESSION_REPORT_PREFIX}ses_2`,
      `${SESSION_REPORT_PREFIX}ses_3`,
      `${SESSION_REPORT_PREFIX}ses_4`,
    ])
    expect((await loadSessionReports(port)).map((r) => r.sessionID)).toEqual(["ses_4", "ses_3", "ses_2"])
  })

  test("a newer capture replaces the previous report for the same session", async () => {
    const { port } = memoryStorage()
    await saveSessionReport(port, { sessionID: "ses_A", at: 1, text: "old" })
    await saveSessionReport(port, { sessionID: "ses_A", at: 2, text: "new" })
    expect(await loadSessionReports(port)).toEqual([{ sessionID: "ses_A", at: 2, text: "new" }])
  })

  test("invalid stored entries are dropped and the digest is bounded", async () => {
    const { port, map } = memoryStorage()
    map.set(`${SESSION_REPORT_PREFIX}bad`, { sessionID: "bad", at: "now", text: "x" })
    map.set(`${SESSION_REPORT_PREFIX}ses_A`, { sessionID: "ses_A", at: 10, text: "alpha   beta" })
    expect(await loadSessionReports(port)).toEqual([{ sessionID: "ses_A", at: 10, text: "alpha   beta" }])
    expect(renderSessionReports(await loadSessionReports(port))).toBe("- ses_A: alpha beta")
    expect(renderSessionReports([])).toBe("")
    expect(renderSessionReports([{ sessionID: "ses_A", at: 1, text: "alpha beta" }], 0)).toBe("")
  })
})

describe("automatic session reports in the plugin", () => {
  const toolContext = (sessionID: string) => ({ sessionID, agent: "primary", messageID: "msg_1", id: "call_1", signal: new AbortController().signal })

  test("a terminal event stores a report that both tools expose", async () => {
    const { ctx, tools, map } = fakeContext("Built the parser and ran the suite.", ["session.execution.succeeded"])
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const read = tools.find((tool: any) => tool.name === "goal_msg_read")
      const reports = tools.find((tool: any) => tool.name === "goal_session_reports")
      expect(read).toBeDefined()
      expect(reports).toBeDefined()

      const viaReports = await reports.execute({}, toolContext("ses_parent"))
      expect(viaReports.content).toContain("ses_worker")
      expect(viaReports.content).toContain("Built the parser and ran the suite.")
      const viaRead = await read.execute({}, toolContext("ses_parent"))
      expect(viaRead.content).toContain("[session reports]")
      expect(viaRead.content).toContain("ses_worker")
      expect(viaRead.content).toContain("Built the parser and ran the suite.")
    } finally {
      await dispose()
    }
  })

  test("duplicate terminal events do not create duplicate reports", async () => {
    const { ctx, map } = fakeContext("one report", [
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
    ])
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      await new Promise((r) => setTimeout(r, 30))
      expect([...map.keys()].filter((key) => key.startsWith(SESSION_REPORT_PREFIX))).toHaveLength(1)
    } finally {
      await dispose()
    }
  })

  test("probe mode stores no report", async () => {
    const previous = process.env.OPENCODE_GOAL_PROBE
    process.env.OPENCODE_GOAL_PROBE = "1"
    try {
      const { ctx, map } = fakeContext("hidden report", ["session.execution.succeeded"])
      const dispose = await (plugin as any).setup(ctx)
      try {
        await new Promise((r) => setTimeout(r, 50))
        expect([...map.keys()].filter((key) => key.startsWith(SESSION_REPORT_PREFIX))).toHaveLength(0)
      } finally {
        await dispose()
      }
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_GOAL_PROBE
      else process.env.OPENCODE_GOAL_PROBE = previous
    }
  })
})
