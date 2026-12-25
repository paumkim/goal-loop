import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  consumeIssueLogs,
  formatIssueDigest,
  ISSUE_LOG_DIR,
  issueLogPath,
  parseIssueEntries,
  readIssueDigest,
  recordIssue,
  recordToolError,
  removeIssueLog,
  withIssueRecorder,
  type IssueEntry,
} from "../../src/core/telemetry/issue-log.ts"
import type { Logger } from "../../src/runtime/ports.ts"
const roots: string[] = []
const scratch = (): string => {
  const root = mkdtempSync(join(tmpdir(), "goal-loop-issues-"))
  roots.push(root)
  return root
}
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})
const fixedNow = () => Date.UTC(2026, 11, 23, 12, 0, 0)
const entry = (overrides: Partial<IssueEntry> = {}): IssueEntry => ({
  version: 1,
  at: "2026-12-23T12:00:00.000Z",
  kind: "warning",
  message: "boom",
  ...overrides,
})
describe("issue log recording", () => {
  test("recordIssue writes JSONL under .goal-loop/issues and redacts credentials", () => {
    const root = scratch()
    const file = issueLogPath(root, "ses_1")
    recordIssue(file, { kind: "error", message: "auth failed sk-abcdefghijklmnopqrstuvwxyz", sessionID: "ses_1" }, { now: fixedNow })
    expect(file).toBe(join(root, ISSUE_LOG_DIR, "ses_1.jsonl"))
    const entries = parseIssueEntries(readFileSync(file, "utf8"))
    expect(entries).toHaveLength(1)
    expect(entries[0]!.kind).toBe("error")
    expect(entries[0]!.at).toBe("2026-12-23T12:00:00.000Z")
    expect(entries[0]!.message).toContain("[REDACTED]")
    expect(entries[0]!.message).not.toContain("sk-abcdefghijklmnopqrstuvwxyz")
  })
  test("messages are collapsed and bounded before reaching disk", () => {
    const root = scratch()
    const file = issueLogPath(root, "ses_1")
    recordIssue(file, { kind: "warning", message: `  multi\nline   ${"x".repeat(500)}` })
    const [written] = parseIssueEntries(readFileSync(file, "utf8"))
    expect(written!.message).toContain("multi line")
    expect(written!.message.length).toBeLessThanOrEqual(161)
    expect(written!.message.endsWith("…")).toBe(true)
  })
  test("rotation keeps one previous generation when the file crosses maxBytes", () => {
    const root = scratch()
    const file = issueLogPath(root, "ses_1")
    recordIssue(file, { kind: "warning", message: "first" }, { maxBytes: 1 })
    expect(existsSync(`${file}.1`)).toBe(false)
    recordIssue(file, { kind: "warning", message: "second" }, { maxBytes: 1 })
    expect(readFileSync(`${file}.1`, "utf8")).toContain("first")
    expect(readFileSync(file, "utf8")).toContain("second")
  })
  test("a write failure never throws into the caller", () => {
    const root = scratch()
    const file = join(root, "as-directory")
    mkdirSync(file)
    expect(() => recordIssue(file, { kind: "warning", message: "boom" })).not.toThrow()
    expect(() => recordToolError(root, "ses_1", "bash", new Error("boom"))).not.toThrow()
  })
  test("recordToolError routes a failed tool call to the session log", () => {
    const root = scratch()
    recordToolError(root, "ses_1", "bash", { message: "exit 1: test failed" }, { now: fixedNow })
    const entries = parseIssueEntries(readFileSync(issueLogPath(root, "ses_1"), "utf8"))
    expect(entries).toEqual([
      {
        version: 1,
        at: "2026-12-23T12:00:00.000Z",
        kind: "tool_error",
        message: "exit 1: test failed",
        tool: "bash",
        sessionID: "ses_1",
      },
    ])
  })
  test("withIssueRecorder records warnings and errors, routing by session, and skips info/debug", () => {
    const root = scratch()
    const calls: string[] = []
    const base: Logger = {
      info: (message) => calls.push(`info:${message}`),
      warn: (message) => calls.push(`warn:${message}`),
      error: (message) => calls.push(`error:${message}`),
      debug: (message) => calls.push(`debug:${message}`),
    }
    const log = withIssueRecorder(base, root, { now: fixedNow })
    log.info("ignored info")
    log.debug?.("ignored debug")
    log.warn("goal work-loop wake failed", { sessionID: "ses_1", error: "Error: boom" })
    log.error("startup failed", { error: new Error("disk full") })
    expect(calls).toEqual(["info:ignored info", "debug:ignored debug", "warn:goal work-loop wake failed", "error:startup failed"])
    const sessionEntries = parseIssueEntries(readFileSync(issueLogPath(root, "ses_1"), "utf8"))
    expect(sessionEntries).toHaveLength(1)
    expect(sessionEntries[0]!.kind).toBe("warning")
    expect(sessionEntries[0]!.message).toBe("goal work-loop wake failed: Error: boom")
    const pluginEntries = parseIssueEntries(readFileSync(issueLogPath(root), "utf8"))
    expect(pluginEntries).toHaveLength(1)
    expect(pluginEntries[0]!.kind).toBe("error")
    expect(pluginEntries[0]!.message).toBe("startup failed: disk full")
  })
  test("withIssueRecorder carries scalar label fields into the log line so the wake digest names them", () => {
    const root = scratch()
    const base: Logger = { info: () => {}, warn: () => {}, error: () => {} }
    const log = withIssueRecorder(base, root, { now: fixedNow })
    // The work-loop idle probe's whole meaning lives in `blocker`: without it the digest is a bare phrase.
    log.warn("goal work-loop idle blocked", { sessionID: "ses_1", blocker: "background shells=1 subagents=0" })
    log.warn("coordinator lease flagged", { sessionID: "ses_1", slug: "demo", step: 2, count: 3 })
    // Non-scalar and unknown fields are dropped: they cannot group, and the line stays bounded.
    log.warn("goal work-loop wake failed", { sessionID: "ses_1", error: "Error: boom", paths: ["a", "b"], extra: { x: 1 } })
    const entries = parseIssueEntries(readFileSync(issueLogPath(root, "ses_1"), "utf8"))
    expect(entries.map((entry) => entry.message)).toEqual([
      "goal work-loop idle blocked (blocker=background shells=1 subagents=0)",
      "coordinator lease flagged (slug=demo, step=2, count=3)",
      "goal work-loop wake failed: Error: boom",
    ])
    expect(readIssueDigest(root, "ses_1")).toContain("- warning ×1: goal work-loop idle blocked (blocker=background shells=1 subagents=0)")
  })
  test("withIssueRecorder returns the base logger when no project root is available", () => {
    const base: Logger = { info: () => {}, warn: () => {}, error: () => {} }
    expect(withIssueRecorder(base, undefined)).toBe(base)
    expect(withIssueRecorder(base, "   ")).toBe(base)
  })
})
describe("issue log digest and consumption", () => {
  test("readIssueDigest groups repeated entries, counts them, and combines session and plugin logs", () => {
    const root = scratch()
    recordToolError(root, "ses_1", "bash", "exit 1")
    recordToolError(root, "ses_1", "bash", "exit 1")
    recordIssue(issueLogPath(root, "ses_1"), { kind: "warning", message: "goal work-loop wake failed" })
    recordIssue(issueLogPath(root), { kind: "error", message: "startup failed" })
    const digest = readIssueDigest(root, "ses_1")
    expect(digest).toBe([
      "- tool bash ×2: exit 1",
      "- error ×1: startup failed",
      "- warning ×1: goal work-loop wake failed",
    ].join("\n"))
  })
  test("formatIssueDigest bounds items and characters and returns undefined for no entries", () => {
    expect(formatIssueDigest([])).toBeUndefined()
    const entries = Array.from({ length: 10 }, (_, index) => entry({ message: `m${index} ${"x".repeat(100)}` }))
    expect(formatIssueDigest(entries, { maxItems: 2 })!.split("\n")).toHaveLength(2)
    const bounded = formatIssueDigest(entries, { maxItems: 2, maxChars: 80 })
    expect(bounded!.length).toBeLessThanOrEqual(81)
    expect(bounded!.endsWith("…")).toBe(true)
  })
  test("parseIssueEntries skips malformed and unknown-shape lines", () => {
    const text = [
      "",
      "not json",
      JSON.stringify({ version: 1, at: "t", kind: "unknown", message: "x" }),
      JSON.stringify(entry({ message: "kept" })),
    ].join("\n")
    expect(parseIssueEntries(text).map((parsed) => parsed.message)).toEqual(["kept"])
  })
  test("consumeIssueLogs rotates session and plugin logs, so the next digest is empty and one history generation remains", () => {
    const root = scratch()
    recordToolError(root, "ses_1", "bash", "exit 1")
    recordIssue(issueLogPath(root), { kind: "warning", message: "plugin warning" })
    expect(readIssueDigest(root, "ses_1")).toBeDefined()
    consumeIssueLogs(root, "ses_1")
    expect(readIssueDigest(root, "ses_1")).toBeUndefined()
    expect(readFileSync(`${issueLogPath(root, "ses_1")}.1`, "utf8")).toContain("exit 1")
    expect(readFileSync(`${issueLogPath(root)}.1`, "utf8")).toContain("plugin warning")
    // A second consumed batch replaces the previous history generation.
    recordToolError(root, "ses_1", "edit", "failed")
    consumeIssueLogs(root, "ses_1")
    expect(readFileSync(`${issueLogPath(root, "ses_1")}.1`, "utf8")).toContain("failed")
    expect(readFileSync(`${issueLogPath(root, "ses_1")}.1`, "utf8")).not.toContain("exit 1")
  })
  test("removeIssueLog deletes the session log and its history generation only", () => {
    const root = scratch()
    recordToolError(root, "ses_1", "bash", "exit 1")
    consumeIssueLogs(root, "ses_1")
    recordToolError(root, "ses_1", "bash", "exit 2")
    recordToolError(root, "ses_2", "bash", "keep")
    removeIssueLog(root, "ses_1")
    expect(existsSync(issueLogPath(root, "ses_1"))).toBe(false)
    expect(existsSync(`${issueLogPath(root, "ses_1")}.1`)).toBe(false)
    expect(existsSync(issueLogPath(root, "ses_2"))).toBe(true)
    expect(() => removeIssueLog(root, "not-a-session")).not.toThrow()
  })
  test("readIssueDigest tolerates corrupt JSONL and ignores a torn first line when reading a bounded tail", () => {
    const root = scratch()
    const file = issueLogPath(root, "ses_1")
    mkdirSync(join(root, ISSUE_LOG_DIR), { recursive: true })
    writeFileSync(file, `${JSON.stringify(entry({ message: "old" }))}\nnot-json\n${JSON.stringify(entry({ message: "new" }))}\n`)
    expect(readIssueDigest(root, "ses_1")).toContain("new")
  })
})
