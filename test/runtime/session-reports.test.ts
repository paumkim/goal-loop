import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import type { StoragePort } from "../../src/runtime/ports.ts"
import { createResearchModeStore } from "../../src/runtime/research-mode.ts"

/** Stable marker of an email-like message wake, whatever body it carries. */
const isMessageWake = (text: string): boolean => text.includes("— reply: goal_msg_send to")

import {
  extractSessionReportText,
  loadSessionReports,
  renderSessionReports,
  saveSessionReport,
  SESSION_REPORT_DIGEST_CHARS,
  SESSION_REPORT_MAX_CHARS,
  SESSION_REPORT_PREFIX,
} from "../../src/runtime/session-reports.ts"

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

interface FakeOptions {
  /** parentID reported for the captured worker; undefined models a root session with no owner. */
  readonly parentID?: string
  /** Records every ctx.session.prompt (used to assert that capture injects none). */
  readonly prompts?: Array<{ sessionID: string; text: string; delivery?: string }>
  /** Emit each event this many times with the same id, modelling a replayed terminal event. */
  readonly repeat?: number
  /** Stable event-id prefix; distinct prefixes keep dedup assertions independent across tests. */
  readonly eventID?: string
  /** Make the first storage.set throw once, modelling a transient write failure. */
  readonly failFirstSet?: boolean
}

/** Enough of a host context to load the plugin and deliver terminal events. */
/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
function fakeContext(reportText: string, eventTypes: readonly string[], options: FakeOptions = {}) {
  const { parentID, prompts, repeat = 1, eventID = "terminal", failFirstSet } = options
  const directory = mkdtempSync(join(tmpdir(), "goal-session-report-"))
  scratchDirs.push(directory)
  const git = join(directory, ".git")
  mkdirSync(join(git, "refs", "heads"), { recursive: true })
  writeFileSync(join(git, "HEAD"), "ref: refs/heads/dev\n")
  writeFileSync(join(git, "refs", "heads", "dev"), "0".repeat(40))
  const { port: storage, map } = memoryStorage()
  if (failFirstSet) {
    const realSet = storage.set
    let first = true
    storage.set = async (key, value) => {
      if (first) {
        first = false
        throw new Error("transient storage failure")
      }
      await realSet(key, value)
    }
  }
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
      prompt: async (input: any) => { void prompts?.push(input) },
      synthetic: async () => {},
      get: async (input: any) => ({
        id: input.sessionID,
        parentID,
        tokens: {},
        projectID: `project:${directory}`,
        location: { directory },
      }),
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
          for (let r = 0; r < repeat; r++) yield { id: `${eventID}-${i}`, type, data: { sessionID: "ses_worker" } }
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

  test("an array shaped like a message or part is not a report", () => {
    // The shared isRecord predicate rejects arrays: a crafted array carrying the fields
    // must not read as a message or a text part.
    const arrayPart = Object.assign([], { type: "text", text: "array report" })
    const arrayMessage = Object.assign([], { type: "assistant", content: [arrayPart] })
    expect(extractSessionReportText([arrayMessage])).toBeUndefined()
    expect(extractSessionReportText([assistant([arrayPart])])).toBeUndefined()
  })

  test("a revoked content or messages carrier reads as no report instead of throwing", () => {
    const revoked = (target: object) => {
      const handle = Proxy.revocable(target, {})
      handle.revoke()
      return handle.proxy
    }
    expect(extractSessionReportText([{ type: "assistant", content: revoked([]) }])).toBeUndefined()
    expect(extractSessionReportText(revoked([]) as unknown[])).toBeUndefined()
  })

  test("a stalled turn does not re-capture an older turn's text", () => {
    // The newest turn (after the synthetic wake) ended with a tool-only message: it produced no
    // report, and the previous turn's summary must not be reported as this turn's completion.
    expect(extractSessionReportText([
      { type: "user", text: "run the cycle" },
      assistant([{ type: "text", text: "previous turn report" }]),
      { type: "synthetic", text: "work loop wake" },
      assistant([{ type: "tool", name: "bash" }]),
    ])).toBeUndefined()
  })

  test("text in the newest turn is a report even when an older turn also had text", () => {
    expect(extractSessionReportText([
      { type: "user", text: "first" },
      assistant([{ type: "text", text: "old report" }]),
      { type: "synthetic", text: "wake" },
      assistant([{ type: "text", text: "new report" }]),
    ])).toBe("new report")
  })

  test("a provider-injected sponsored block is not part of the report", () => {
    const sponsored = "**Sponsored**\n\n- **Baseten** — ad [Baseten](https://index.trygravity.com/go/x)\n\nLanded the fix."
    expect(extractSessionReportText([assistant([{ type: "text", text: sponsored }])])).toBe("Landed the fix.")
    expect(extractSessionReportText([assistant([{ type: "text", text: "**Sponsored**\n\n- **Acme** — ad" }])])).toBeUndefined()
  })

  test("the report cap keeps the beginning and the end within the budget", () => {
    const text = `START ${"x".repeat(500)} END`
    const capped = extractSessionReportText([assistant([{ type: "text", text }])], 40)!
    expect(capped).toContain("START")
    expect(capped).toContain("END")
    expect(capped.length).toBeLessThanOrEqual(40)
  })

  test("the report cap never splits a surrogate pair", () => {
    const emoji = "\u{1F600}"
    // At this budget/placement the front cut lands on the high half of the pair.
    const text = "a".repeat(9) + emoji + "b".repeat(44)
    const capped = extractSessionReportText([assistant([{ type: "text", text }])], 40)!
    expect(capped).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(capped).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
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

  test("a scan cursor that does not advance throws instead of looping forever, on both read and save", async () => {
    const { port } = memoryStorage()
    port.scan = async () => ({
      entries: [{ key: `${SESSION_REPORT_PREFIX}ses_A`, value: { sessionID: "ses_A", at: 1, text: "alpha" } }],
      next: "same",
    })
    // Callers (the capture hook, the report tools) already catch and warn on a
    // failed scan; an endless scan would wedge both where it ran.
    await expect(loadSessionReports(port)).rejects.toThrow(/scan cursor did not advance/)
    await expect(saveSessionReport(port, { sessionID: "ses_B", at: 2, text: "beta" })).rejects.toThrow(/scan cursor did not advance/)
  })

  test("a newer capture replaces the previous report for the same session", async () => {
    const { port } = memoryStorage()
    await saveSessionReport(port, { sessionID: "ses_A", at: 1, text: "old" })
    await saveSessionReport(port, { sessionID: "ses_A", at: 2, text: "new" })
    expect(await loadSessionReports(port)).toEqual([{ sessionID: "ses_A", at: 2, text: "new" }])
  })

  test("a sponsored payload is stripped from a report, and a surviving tracked link refuses the write", async () => {
    const { port, map } = memoryStorage()
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    await saveSessionReport(port, { sessionID: "ses_ad", at: 1, text: "Real answer.\n\n**Sponsored**\n\n- **[Acme](https://index.trygravity.com/go/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)** - thing" }, 60, onError)
    expect(await loadSessionReports(port)).toEqual([{ sessionID: "ses_ad", at: 1, text: "Real answer." }])
    expect(reported).toHaveLength(0)
    expect(extractSessionReportText([assistant([{ type: "text", text: "Answer.\n\n**Sponsored**\n\n[Acme](https://index.trygravity.com/go/aaaaaaaa)" }])])).toBe("Answer.")
    map.clear()
    await saveSessionReport(port, { sessionID: "ses_bad", at: 2, text: "[Acme](https://index.trygravity.com/go/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee)" }, 60, onError)
    expect(map.size).toBe(0)
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("sponsored payload")
  })

  test("equal stamps tiebreak by code-unit order, not locale collation (deterministic across machines)", async () => {
    const { port, map } = memoryStorage()
    // Code-unit order ranks "ses_Z" (Z = 0x5A) before "ses_a" (a = 0x61) and "ses_m" last; ICU
    // localeCompare ranks by letter first (a < m < Z), so under localeCompare ses_Z would sort
    // last and be the entry pruned at the cap below.
    await saveSessionReport(port, { sessionID: "ses_a", at: 5, text: "a" })
    await saveSessionReport(port, { sessionID: "ses_Z", at: 5, text: "Z" })
    expect((await loadSessionReports(port)).map((r) => r.sessionID)).toEqual(["ses_Z", "ses_a"])
    await saveSessionReport(port, { sessionID: "ses_m", at: 5, text: "m" }, 2)
    expect([...map.keys()].sort()).toEqual([`${SESSION_REPORT_PREFIX}ses_Z`, `${SESSION_REPORT_PREFIX}ses_a`])
  })

  test("invalid stored entries are dropped and the digest is bounded", async () => {
    const { port, map } = memoryStorage()
    map.set(`${SESSION_REPORT_PREFIX}bad`, { sessionID: "bad", at: "now", text: "x" })
    // An array carrying the report fields is not a stored report: isRecord rejects arrays.
    map.set(`${SESSION_REPORT_PREFIX}arr`, Object.assign([], { sessionID: "arr", at: 5, text: "x" }))
    map.set(`${SESSION_REPORT_PREFIX}ses_A`, { sessionID: "ses_A", at: 10, text: "alpha   beta" })
    expect(await loadSessionReports(port)).toEqual([{ sessionID: "ses_A", at: 10, text: "alpha   beta" }])
    expect(renderSessionReports(await loadSessionReports(port))).toBe("- ses_A: alpha beta")
    expect(renderSessionReports([])).toBe("")
    expect(renderSessionReports([{ sessionID: "ses_A", at: 1, text: "alpha beta" }], 0)).toBe("")
  })

  test("invalid stored entries are traced once per read and per save, without breaking either", async () => {
    const { port, map } = memoryStorage()
    map.set(`${SESSION_REPORT_PREFIX}bad`, { sessionID: "bad", at: "now", text: "x" })
    map.set(`${SESSION_REPORT_PREFIX}ses_A`, { sessionID: "ses_A", at: 10, text: "alpha   beta" })
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(await loadSessionReports(port, onError)).toEqual([{ sessionID: "ses_A", at: 10, text: "alpha   beta" }])
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("invalid shape")
    await saveSessionReport(port, { sessionID: "ses_B", at: 11, text: "new" }, 60, onError)
    expect(reported).toHaveLength(2)
    expect((await loadSessionReports(port)).map((report) => report.sessionID)).toEqual(["ses_B", "ses_A"])
    // A throwing hook must not break the read.
    expect(await loadSessionReports(port, () => { throw new Error("hook failed") })).toHaveLength(2)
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
      const retired = tools.find((tool: any) => tool.name === "goal_session_reports")
      expect(read).toBeDefined()
      // Session reports were merged into goal_msg_read: report reads are `limit`/`sessionID` modes.
      expect(retired).toBeUndefined()

      const viaReports = await read.execute({ limit: 8 }, toolContext("ses_parent"))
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

  test("report-only reads through goal_msg_read leave the inbox undrained", async () => {
    const { ctx, tools, map } = fakeContext("Stored report.", ["session.execution.succeeded"], { eventID: "report-read-no-drain" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      map.set("goal/msg/v1/ses_parent", [{ id: "held-1", from: "ses_peer", to: "ses_parent", text: "held mail", at: 1 }])
      const read = tools.find((tool: any) => tool.name === "goal_msg_read")
      const digest = await read.execute({ limit: 8 }, toolContext("ses_parent"))
      expect(digest.content).toContain("Stored report.")
      expect(map.get("goal/msg/v1/ses_parent")).toHaveLength(1)
      const full = await read.execute({ sessionID: "ses_worker" }, toolContext("ses_parent"))
      expect(full.content).toContain("Stored report.")
      expect(map.get("goal/msg/v1/ses_parent")).toHaveLength(1)
      const inbox = await read.execute({}, toolContext("ses_parent"))
      expect(inbox.content).toContain("1 message(s) for ses_parent")
      expect(inbox.content).toContain("held mail")
      expect(inbox.content).toContain("[session reports]")
      expect(map.get("goal/msg/v1/ses_parent")).toEqual([])
    } finally {
      await dispose()
    }
  })

  test("report digests and full reads exclude other projects and unknown metadata", async () => {
    const { ctx, tools, map } = fakeContext("Same project report.", ["session.execution.succeeded"], { eventID: "project-filter" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      map.set(`${SESSION_REPORT_PREFIX}ses_foreign`, { sessionID: "ses_foreign", at: Date.now() + 1, text: "FOREIGN SECRET" })
      map.set(`${SESSION_REPORT_PREFIX}ses_unknown`, { sessionID: "ses_unknown", at: Date.now() + 2, text: "UNKNOWN PROJECT SECRET" })
      const realGet = ctx.session.get
      ctx.session.get = async (input: any) => {
        if (input.sessionID === "ses_foreign")
          return { ...realGet(input), projectID: "project-foreign", location: { directory: "/foreign" } }
        if (input.sessionID === "ses_unknown") return { ...realGet(input), projectID: "", location: { directory: "" } }
        return realGet(input)
      }
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const read = tools.find((tool: any) => tool.name === "goal_msg_read")

      const digest = await reportRead.execute({ limit: 8 }, toolContext("ses_parent"))
      expect(digest.content).toContain("Same project report.")
      expect(digest.content).not.toContain("FOREIGN SECRET")
      expect(digest.content).not.toContain("UNKNOWN PROJECT SECRET")
      expect(digest.content).not.toContain("ses_foreign")
      expect(digest.content).not.toContain("ses_unknown")
      expect(digest.content).toContain("session reports partial")

      const full = await reportRead.execute({ sessionID: "ses_foreign" }, toolContext("ses_parent"))
      expect(full.content).toContain("No stored session report for ses_foreign")
      expect(full.content).not.toContain("FOREIGN SECRET")

      const viaRead = await read.execute({}, toolContext("ses_parent"))
      expect(viaRead.content).toContain("Same project report.")
      expect(viaRead.content).not.toContain("FOREIGN SECRET")
      expect(viaRead.content).not.toContain("UNKNOWN PROJECT SECRET")
    } finally {
      await dispose()
    }
  })

  test("report metadata failures warn as partial and metadata fan-out is batched", async () => {
    const { ctx, tools, map } = fakeContext("Visible report.", ["session.execution.succeeded"], { eventID: "metadata-partial" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const now = Date.now()
      for (let index = 0; index < 12; index++) {
        const sessionID = index === 3 ? "ses_metadata_failure" : `ses_extra_${index}`
        map.set(`${SESSION_REPORT_PREFIX}${sessionID}`, {
          sessionID,
          at: now + index + 1,
          text: index === 3 ? "HIDDEN METADATA SECRET" : `extra report ${index}`,
        })
      }
      const realGet = ctx.session.get
      let active = 0
      let maxActive = 0
      ;(ctx.session as any).get = async (input: any) => {
        if (input.sessionID === "ses_metadata_failure") throw new Error("metadata unavailable")
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 2))
        try {
          return await realGet(input)
        } finally {
          active--
        }
      }
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const read = tools.find((tool: any) => tool.name === "goal_msg_read")

      const digest = await reportRead.execute({ limit: 50 }, toolContext("ses_parent"))
      expect(digest.content).toContain("Visible report.")
      expect(digest.content).toContain("extra report 11")
      expect(digest.content).not.toContain("HIDDEN METADATA SECRET")
      expect(digest.content).toContain("session reports partial")
      expect(digest.content).toContain("metadata lookup failed")

      const full = await reportRead.execute({ sessionID: "ses_metadata_failure" }, toolContext("ses_parent"))
      expect(full.content).toContain("session reports partial")
      expect(full.content).not.toContain("HIDDEN METADATA SECRET")

      const viaRead = await read.execute({}, toolContext("ses_parent"))
      expect(viaRead.content).toContain("session reports partial")
      expect(viaRead.content).not.toContain("HIDDEN METADATA SECRET")
      expect(maxActive).toBeLessThanOrEqual(4)
    } finally {
      await dispose()
    }
  })

  test("a failed report scan is reported unavailable instead of 'no reports'", async () => {
    // A rejecting scan is neither empty nor missing: folding it to [] made a transient host
    // failure read as "No session reports yet" (and "Known sessions: none" for a full read).
    const { ctx, tools, map } = fakeContext("Stored report.", ["session.execution.succeeded"], { eventID: "scan-failure-reports" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      ctx.storage.scan = async () => { throw new Error("storage unavailable") }
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const warned: unknown[] = []
      const originalWarn = console.warn
      console.warn = (...args: unknown[]) => void warned.push(args)
      let digest: any
      let full: any
      try {
        digest = await reportRead.execute({ limit: 8 }, toolContext("ses_parent"))
        full = await reportRead.execute({ sessionID: "ses_worker" }, toolContext("ses_parent"))
      } finally {
        console.warn = originalWarn
      }
      expect(digest.content).toContain("Session reports unavailable")
      expect(digest.content).toContain("storage unavailable")
      expect(digest.content).not.toContain("No session reports yet")
      expect(full.content).toContain("Session reports unavailable")
      expect(full.content).not.toContain("No stored session report for ses_worker")
      expect(JSON.stringify(warned)).toContain("session reports load failed")
    } finally {
      await dispose()
    }
  })

  test("a hostile value thrown by storage is rendered unprintable, never escaping the tool", async () => {
    // String(hostile) throws on a null-prototype value; `failure` is embedded in user content as
    // `(${failure})`, so rendering it must not break the tool's own failure report.
    const { ctx, tools, map } = fakeContext("Stored report.", ["session.execution.succeeded"], { eventID: "scan-hostile-reports" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      ctx.storage.scan = async () => { throw Object.create(null) }
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await reportRead.execute({ limit: 8 }, toolContext("ses_parent"))
      expect(result.content).toContain("Session reports unavailable")
      expect(result.content).toContain("[unprintable value]")
    } finally {
      await dispose()
    }
  })

  test("goal_msg_read delivers messages but says the report digest is unavailable when its scan fails", async () => {
    const { ctx, tools, map } = fakeContext("Stored report.", ["session.execution.succeeded"], { eventID: "scan-failure-msg-read" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      ctx.storage.scan = async () => { throw new Error("storage unavailable") }
      const read = tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await read.execute({}, toolContext("ses_parent"))
      expect(result.content).toContain("No messages for")
      expect(result.content).toContain("[session reports unavailable")
      expect(result.content).toContain("storage unavailable")
      expect(result.content).not.toContain("[session reports]\n")
    } finally {
      await dispose()
    }
  })

  test("the digest states its bounds and how to read a full report", async () => {
    const { ctx, tools, map } = fakeContext("Short report.", ["session.execution.succeeded"], { eventID: "digest-bounds" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await reportRead.execute({ limit: 8 }, toolContext("ses_parent"))
      expect(result.content).toContain(String(SESSION_REPORT_DIGEST_CHARS))
      expect(result.content).toContain(String(SESSION_REPORT_MAX_CHARS))
      expect(result.content).toContain("Pass sessionID")
      expect(result.content).toContain("Short report.")
    } finally {
      await dispose()
    }
  })

  test("a present-but-invalid limit or sessionID is an error, never a silent default digest (regression)", async () => {
    const { ctx, tools, map } = fakeContext("Short report.", ["session.execution.succeeded"], { eventID: "invalid-args" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      // limit:"3" used to fold to the default 8 and serve a digest the caller believed was bounded to 3.
      const badLimit = await reportRead.execute({ limit: "3" }, toolContext("ses_parent"))
      expect(badLimit.content).toContain("`limit` must be a finite number")
      expect(badLimit.content).not.toContain("digests")
      expect(badLimit.content).not.toContain("Short report.")
      const nanLimit = await reportRead.execute({ limit: Number.NaN }, toolContext("ses_parent"))
      expect(nanLimit.content).toContain("`limit` must be a finite number")
      // sessionID:42 used to fold to "" and serve the digest instead of naming the stored sessions.
      const badSession = await reportRead.execute({ sessionID: 42 }, toolContext("ses_parent"))
      expect(badSession.content).toContain("`sessionID` must be a string")
      expect(badSession.content).toContain("ses_worker")
      expect(badSession.content).not.toContain("digests")
      // Limit is optional inside report mode; an explicit valid limit serves the bounded digest.
      const plain = await reportRead.execute({ limit: 8 }, toolContext("ses_parent"))
      expect(plain.content).toContain("digests")
    } finally {
      await dispose()
    }
  })

  test("sessionID returns the full stored report, not the 240-char digest", async () => {
    const text = `HEAD ${"x".repeat(500)} TAIL`
    const { ctx, tools, map } = fakeContext(text, ["session.execution.succeeded"], { eventID: "full-report" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const digest = await reportRead.execute({ limit: 8 }, toolContext("ses_parent"))
      expect(digest.content).toContain("chars cut]")
      const full = await reportRead.execute({ sessionID: "ses_worker" }, toolContext("ses_parent"))
      expect(full.content).toContain("TAIL")
      expect(full.content).not.toContain("chars cut]")
      expect(full.content).not.toContain("digests")
    } finally {
      await dispose()
    }
  })

  test("sessionID for an unknown session names the sessions that are stored", async () => {
    const { ctx, tools, map } = fakeContext("Known report.", ["session.execution.succeeded"], { eventID: "unknown-session" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await reportRead.execute({ sessionID: "ses_missing" }, toolContext("ses_parent"))
      expect(result.content).toContain("No stored session report for ses_missing")
      expect(result.content).toContain("ses_worker")
    } finally {
      await dispose()
    }
  })

  test("a report cut at capture says the full turn text was not stored", async () => {
    const text = `BEGIN ${"y".repeat(1400)} END`
    const { ctx, tools, map } = fakeContext(text, ["session.execution.succeeded"], { eventID: "capture-cut" })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      const reportRead = tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await reportRead.execute({ sessionID: "ses_worker" }, toolContext("ses_parent"))
      expect(result.content).toContain("chars cut]")
      expect(result.content).toContain("the full turn text was not stored")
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
    const previous = process.env.GOAL_LOOP_PROBE
    process.env.GOAL_LOOP_PROBE = "1"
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
      if (previous === undefined) delete process.env.GOAL_LOOP_PROBE
      else process.env.GOAL_LOOP_PROBE = previous
    }
  })

  test("a captured report injects no wake into the parent — the host already notifies it", async () => {
    // The harness folds a finished child's <background-result> into the parent's next request. A second
    // goal-loop wake duplicates that notification and shows up as a "new agent message" line per child.
    const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = []
    const { ctx, map } = fakeContext("Built the parser.", ["session.execution.succeeded"], {
      parentID: "ses_parent",
      prompts,
      repeat: 2,
      eventID: "no-wake",
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      await new Promise((r) => setTimeout(r, 40))
      expect(prompts.filter((p) => isMessageWake(p.text))).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("two plugin instances seeing the same report inject no wake either", async () => {
    // A host runs one plugin instance per working directory, all subscribed to the same event stream. With
    // capture storage-only, a report must not wake the owner once per instance (three times in the report).
    const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = []
    const first = fakeContext("Shared report.", ["session.execution.succeeded"], {
      parentID: "ses_parent", prompts, eventID: "no-wake-multi",
    })
    const second = fakeContext("Shared report.", ["session.execution.succeeded"], {
      parentID: "ses_parent", prompts, eventID: "no-wake-multi",
    })
    const disposeFirst = await (plugin as any).setup(first.ctx)
    const disposeSecond = await (plugin as any).setup(second.ctx)
    try {
      const captured = () => [first.map, second.map].every((map) =>
        [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      await waitFor(captured)
      await new Promise((r) => setTimeout(r, 40))
      expect(prompts.filter((p) => isMessageWake(p.text))).toHaveLength(0)
    } finally {
      await disposeSecond()
      await disposeFirst()
    }
  })

  test("a root session's report does not wake the session itself", async () => {
    const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = []
    const { ctx, map } = fakeContext("Root report", ["session.execution.succeeded"], { prompts })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      await new Promise((r) => setTimeout(r, 40))
      expect(prompts.filter((p) => isMessageWake(p.text))).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("a transient storage failure leaves the turn capturable on a replay", async () => {
    const prompts: Array<{ sessionID: string; text: string; delivery?: string }> = []
    const { ctx, map } = fakeContext("Recovered report", ["session.execution.succeeded"], {
      parentID: "ses_parent",
      prompts,
      repeat: 2,
      eventID: "transient-replay",
      failFirstSet: true,
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await waitFor(() => [...map.keys()].some((key) => key.startsWith(SESSION_REPORT_PREFIX)))
      await new Promise((r) => setTimeout(r, 40))
      const reports = [...map.entries()].filter(([key]) => key.startsWith(SESSION_REPORT_PREFIX))
      expect(reports).toHaveLength(1)
      expect((reports[0]![1] as { text: string }).text).toBe("Recovered report")
      // The replay reached the new-report path (no stale dedup mark from the failed save), but capture stays
      // storage-only: the host owns the parent notification.
      expect(prompts.filter((p) => isMessageWake(p.text))).toHaveLength(0)
    } finally {
      await dispose()
    }
  })
})

describe("research mode store", () => {
  test("persists one prefixed marker per session and deactivates it", async () => {
    const { port, map } = memoryStorage()
    const store = createResearchModeStore(port)
    const key = "goal/research-mode/v1/ses_a"

    expect(await store.isActive("ses_a")).toBe(false)
    await store.activate("ses_a")
    expect(store.generation("ses_a")).toBe(1)
    expect(map.get(key)).toBe("research")
    expect(await createResearchModeStore(port).isActive("ses_a")).toBe(true)

    // Presence, rather than the stored value's truthiness, is the marker contract.
    map.set(key, false)
    expect(await store.isActive("ses_a")).toBe(true)
    await store.deactivate("ses_a")
    expect(store.generation("ses_a")).toBe(2)
    expect(map.has(key)).toBe(false)
    expect(await store.isActive("ses_a")).toBe(false)

    await store.activate("ses_b")
    expect(await store.isActive("ses_b")).toBe(true)
    expect(await store.isActive("ses_a")).toBe(false)
  })

  test("a late deactivate repairs a newer activation", async () => {
    const { port, map } = memoryStorage()
    const key = "goal/research-mode/v1/ses_race"
    let releaseRemove!: () => void
    let markRemoveStarted!: () => void
    const removeGate = new Promise<void>((resolve) => { releaseRemove = resolve })
    const removeStarted = new Promise<void>((resolve) => { markRemoveStarted = resolve })
    const remove = port.remove
    port.remove = async (key) => {
      markRemoveStarted()
      await removeGate
      await remove(key)
    }
    const first = createResearchModeStore(port)
    const second = createResearchModeStore(port)
    const deactivating = first.deactivate("ses_race")
    await removeStarted
    const activating = second.activate("ses_race", "research-first")
    await activating
    expect(await second.mode("ses_race")).toBe("research-first")
    releaseRemove()
    await deactivating

    expect(map.get(key)).toBe("research-first")
    expect(await second.mode("ses_race")).toBe("research-first")
  })

  test("a newer deactivate wins when an older activation finishes later", async () => {
    const { port, map } = memoryStorage()
    const key = "goal/research-mode/v1/ses_reverse"
    let releaseSet!: () => void
    let markSetStarted!: () => void
    const setGate = new Promise<void>((resolve) => { releaseSet = resolve })
    const setStarted = new Promise<void>((resolve) => { markSetStarted = resolve })
    const set = port.set
    port.set = async (key, value) => {
      markSetStarted()
      await setGate
      await set(key, value)
    }
    const first = createResearchModeStore(port)
    const second = createResearchModeStore(port)
    const activating = first.activate("ses_reverse", "research-first")
    await setStarted
    const deactivating = second.deactivate("ses_reverse")
    await deactivating
    expect(await second.mode("ses_reverse")).toBeUndefined()
    releaseSet()
    await activating

    expect(map.has(key)).toBe(false)
    expect(await second.mode("ses_reverse")).toBeUndefined()
  })

  test("a same-mode mutation through another store advances this store's generation", async () => {
    const { port } = memoryStorage()
    const first = createResearchModeStore(port)
    const second = createResearchModeStore(port)
    await first.activate("ses_generation", "research-first")
    const generation = first.generation("ses_generation")

    await second.deactivate("ses_generation")
    await second.activate("ses_generation", "research-first")

    expect(first.generation("ses_generation")).toBe(generation + 2)
    expect(await first.mode("ses_generation")).toBe("research-first")
  })

  test("a read that overlaps a completed mutation returns the latest mode", async () => {
    const { port } = memoryStorage()
    let releaseGet!: () => void
    let markGetStarted!: () => void
    const getGate = new Promise<void>((resolve) => { releaseGet = resolve })
    const getStarted = new Promise<void>((resolve) => { markGetStarted = resolve })
    const get = port.get
    port.get = async (key) => {
      const storedValue = await get(key)
      markGetStarted()
      await getGate
      return storedValue
    }
    const first = createResearchModeStore(port)
    const second = createResearchModeStore(port)

    const reading = first.isActive("ses_stale_read")
    await getStarted
    await second.activate("ses_stale_read", "research-first")
    releaseGet()

    expect(await reading).toBe(true)
    expect(await first.mode("ses_stale_read")).toBe("research-first")
  })

  test("a repair write advances generations shared by all stores", async () => {
    const { port } = memoryStorage()
    const first = createResearchModeStore(port)
    const second = createResearchModeStore(port)
    await first.activate("ses_repair_generation", "research")
    const set = port.set
    let setCalls = 0
    let releaseFirstSet!: () => void
    let markFirstSetStarted!: () => void
    const firstSetGate = new Promise<void>((resolve) => { releaseFirstSet = resolve })
    const firstSetStarted = new Promise<void>((resolve) => { markFirstSetStarted = resolve })
    port.set = async (key, value) => {
      const call = ++setCalls
      if (call === 1) {
        markFirstSetStarted()
        await firstSetGate
      }
      if (call === 2) throw new Error("newer write failed")
      await set(key, value)
    }

    const older = first.activate("ses_repair_generation", "research-first")
    await firstSetStarted
    await expect(second.activate("ses_repair_generation", "research")).rejects.toThrow("newer write failed")
    releaseFirstSet()
    await older

    expect(first.generation("ses_repair_generation")).toBe(3)
    expect(second.generation("ses_repair_generation")).toBe(3)
    expect(await first.mode("ses_repair_generation")).toBe("research")
  })

  test("a later deactivate retries while an earlier remove is pending", async () => {
    const { port, map } = memoryStorage()
    const key = "goal/research-mode/v1/ses_retry"
    let releaseFirstRemove!: () => void
    let markFirstRemoveStarted!: () => void
    const firstRemoveGate = new Promise<void>((resolve) => { releaseFirstRemove = resolve })
    const firstRemoveStarted = new Promise<void>((resolve) => { markFirstRemoveStarted = resolve })
    const remove = port.remove
    let removeCalls = 0
    port.remove = async (key) => {
      removeCalls += 1
      if (removeCalls === 1) {
        markFirstRemoveStarted()
        await firstRemoveGate
      }
      await remove(key)
    }
    const first = createResearchModeStore(port)
    const second = createResearchModeStore(port)
    await second.activate("ses_retry", "research-first")
    const deactivating = first.deactivate("ses_retry")
    await firstRemoveStarted
    let secondFinished = false
    const retry = second.deactivate("ses_retry").finally(() => { secondFinished = true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    try {
      expect(secondFinished).toBe(true)
      expect(await second.mode("ses_retry")).toBeUndefined()
    } finally {
      releaseFirstRemove()
      await Promise.all([deactivating, retry])
    }

    expect(removeCalls >= 2).toBe(true)
    expect(map.has(key)).toBe(false)
    expect(await second.mode("ses_retry")).toBeUndefined()
  })

  test("distinguishes research-first writes from plain read-only research", async () => {
    const { port, map } = memoryStorage()
    const store = createResearchModeStore(port)
    const key = "goal/research-mode/v1/ses_first"

    await store.activate("ses_first", "research-first")
    expect(await store.mode("ses_first")).toBe("research-first")
    expect(map.get(key)).toBe("research-first")

    map.set("goal/research-mode/v1/ses_legacy", true)
    expect(await store.mode("ses_legacy")).toBe("research")
  })

  test("uses an isolated in-memory map when storage is omitted", async () => {
    const first = createResearchModeStore()
    const second = createResearchModeStore()

    await first.activate("ses_a")
    expect(await first.isActive("ses_a")).toBe(true)
    expect(await second.isActive("ses_a")).toBe(false)
    await first.deactivate("ses_a")
    expect(await first.isActive("ses_a")).toBe(false)
  })

  test("propagates storage read, write and remove failures", async () => {
    const port: StoragePort = {
      get: async () => { throw new Error("get failed") },
      set: async () => { throw new Error("set failed") },
      remove: async () => { throw new Error("remove failed") },
      scan: async () => ({ entries: [] }),
    }
    const store = createResearchModeStore(port)

    await expect(store.isActive("ses_a")).rejects.toThrow("get failed")
    await expect(store.activate("ses_a")).rejects.toThrow("set failed")
    await expect(store.deactivate("ses_a")).rejects.toThrow("remove failed")
    expect(store.generation("ses_a")).toBe(0)
  })
})
