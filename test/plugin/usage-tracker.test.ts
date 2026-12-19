import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createUsageTracker, usageHtmlIgnoreCovered, usageIgnoreCovered, usageTrackingIgnoreCovered, USAGE_TRACKING_REL } from "../../src/plugin/usage-tracker.ts"
import { appendGitignoreRules } from "../../src/core/foundation/workflow.ts"
import type { ServerEvent } from "../../src/runtime/events.ts"

const scratch: string[] = []
const log = { info() {}, warn() {}, error() {}, debug() {} }

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function root(): string {
  const directory = mkdtempSync(join(tmpdir(), "goal-usage-tracker-"))
  scratch.push(directory)
  return directory
}

function tracker(projectRoot: string, probe = false) {
  return createUsageTracker({ projectRoot, log, probe, rootFor: (directory) => directory })
}

function usage(id: string, at: number, directory: string, cost: unknown = 1, tokens: unknown = { input: 10, output: 20, reasoning: 3, cache: { read: 4, write: 5 } }, sessionID = "ses_1"): ServerEvent {
  return {
    id,
    type: "session.usage.updated",
    created: at,
    location: { directory },
    data: { sessionID, cost, tokens },
  }
}

function moved(id: string, at: number, directory: string): ServerEvent {
  return { id, type: "session.moved", created: at, data: { sessionID: "ses_1", location: { directory } } }
}

function deleted(id: string, at: number): ServerEvent {
  return { id, type: "session.deleted", created: at, data: { sessionID: "ses_1" } }
}

function report(projectRoot: string): any {
  return JSON.parse(readFileSync(join(projectRoot, USAGE_TRACKING_REL), "utf8"))
}

describe("repo-local forward usage tracking", () => {
  test("requires ignore coverage before private tracking can be enabled", () => {
    const projectRoot = root()
    expect(usageIgnoreCovered(projectRoot)).toBe(false)
    execFileSync("git", ["init", "-q", projectRoot])
    writeFileSync(join(projectRoot, ".gitignore"), [
      USAGE_TRACKING_REL,
      ".goal-loop/usage/tracking.json.lock",
      ".goal-loop/usage/.tracking.json.tmp-*",
      ".goal-loop/usage/report.html",
      ".goal-loop/usage/.report.html.tmp-*",
    ].join("\n"))
    expect(usageIgnoreCovered(projectRoot)).toBe(true)
    writeFileSync(join(projectRoot, ".gitignore"), `${readFileSync(join(projectRoot, ".gitignore"), "utf8")}\n!.goal-loop/usage/tracking.json\n`)
    expect(usageIgnoreCovered(projectRoot)).toBe(false)
  })

  test("separates HTML coverage and rejects probe-only or tracked temp rules", () => {
    const projectRoot = root()
    execFileSync("git", ["init", "-q", projectRoot])
    const trackingRules = [USAGE_TRACKING_REL, ".goal-loop/usage/tracking.json.lock", ".goal-loop/usage/.tracking.json.tmp-*"]
    writeFileSync(join(projectRoot, ".gitignore"), trackingRules.join("\n"))
    expect(usageTrackingIgnoreCovered(projectRoot)).toBe(true)
    expect(usageHtmlIgnoreCovered(projectRoot)).toBe(false)
    expect(usageIgnoreCovered(projectRoot)).toBe(false)

    writeFileSync(join(projectRoot, ".gitignore"), [...trackingRules, ".goal-loop/usage/report.html", ".goal-loop/usage/.report.html.tmp-check"].join("\n"))
    expect(usageHtmlIgnoreCovered(projectRoot)).toBe(false)

    const htmlRules = [".goal-loop/usage/report.html", ".goal-loop/usage/.report.html.tmp-check"]
    writeFileSync(join(projectRoot, ".gitignore"), [...trackingRules, ...htmlRules, ".goal-loop/usage/.report.html.tmp-*-*-*-*"].join("\n"))
    expect(usageHtmlIgnoreCovered(projectRoot)).toBe(false)

    writeFileSync(join(projectRoot, ".gitignore"), [...trackingRules, ...htmlRules, ".goal-loop/usage/.report.html.tmp-*-*"].join("\n"))
    expect(usageHtmlIgnoreCovered(projectRoot)).toBe(true)

    writeFileSync(join(projectRoot, ".gitignore"), [...trackingRules, ".goal-loop/usage/report.html", ".goal-loop/usage/.report.html.tmp-*"].join("\n"))
    expect(usageHtmlIgnoreCovered(projectRoot)).toBe(true)
    mkdirSync(join(projectRoot, ".goal-loop", "usage"), { recursive: true })
    writeFileSync(join(projectRoot, ".goal-loop", "usage", ".report.html.tmp-123-4"), "private")
    execFileSync("git", ["-C", projectRoot, "add", "-f", ".goal-loop/usage/.report.html.tmp-123-4"])
    expect(usageHtmlIgnoreCovered(projectRoot)).toBe(false)
  })

  test("initializes an empty report idempotently and never initializes in probe mode", () => {
    const projectRoot = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    const file = join(projectRoot, USAGE_TRACKING_REL)
    const initial = readFileSync(file, "utf8")
    expect(JSON.parse(initial)).toEqual({ version: 1, directory: projectRoot, sessions: [], tombstones: [], updatedAt: null })
    tracker.initialize()
    expect(readFileSync(file, "utf8")).toBe(initial)

    const probeRoot = root()
    trackerFor(probeRoot, true).initialize()
    expect(existsSync(join(probeRoot, USAGE_TRACKING_REL))).toBe(false)
  })

  test("uses the first past snapshot only as a baseline and deduplicates forward events", async () => {
    const projectRoot = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(usage("e1", 1000, projectRoot))
    await tracker.handleEvent(usage("e1", 1000, projectRoot))
    await tracker.flush()
    let current = report(projectRoot)
    expect(current.sessions[0].baseline.cost).toBe(1)
    expect(current.sessions[0].events).toEqual([])

    await tracker.handleEvent(usage("e2", 2000, projectRoot, 2))
    await tracker.handleEvent(usage("e0", 500, projectRoot, 0))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].events).toHaveLength(1)
    expect(current.sessions[0].events[0].cost).toBe(2)
    expect(current.sessions[0].baseline.eventId).toBe("e2")
    expect(current.sessions[0].lastEventId).toBe("e2")
  })

  test("accepts distinct equal-timestamp events but rejects replay after restart", async () => {
    const projectRoot = root()
    const first = trackerFor(projectRoot)
    first.initialize()
    await first.handleEvent(usage("e1", 1000, projectRoot, 1))
    await first.handleEvent(usage("e2", 1000, projectRoot, 2))
    await first.flush()
    expect(report(projectRoot).sessions[0].events).toHaveLength(1)

    const restarted = trackerFor(projectRoot)
    await restarted.handleEvent(usage("e2", 1000, projectRoot, 2))
    await restarted.handleEvent(usage("e3", 1000, projectRoot, 3))
    await restarted.flush()
    const current = report(projectRoot)
    expect(current.sessions[0].events.map((event: { cost: number }) => event.cost)).toEqual([2, 3])
  })

  test("does not transfer cumulative usage across a moved session", async () => {
    const projectRoot = root()
    const other = join(projectRoot, "other")
    mkdirSync(other)
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(usage("e1", 1000, projectRoot, 1))
    await tracker.handleEvent(usage("e2", 1500, projectRoot, 2))
    await tracker.handleEvent(moved("e3", 2000, other))
    await tracker.handleEvent(usage("e4", 3000, other, 3))
    await tracker.flush()
    let current = report(projectRoot)
    expect(current.sessions[0].status).toBe("moved")
    expect(current.sessions[0].baseline).toBeNull()
    expect(current.sessions[0].events).toEqual([])

    await tracker.handleEvent(moved("return", 4000, projectRoot))
    await tracker.handleEvent(usage("e6", 5000, projectRoot, 4))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].status).toBe("active")
    expect(current.sessions[0].baseline.cost).toBe(4)
    expect(current.sessions[0].events).toEqual([])

    await tracker.handleEvent(usage("e7", 6000, projectRoot, 5))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].events.map((event: { cost: number }) => event.cost)).toEqual([5])
  })

  test("keeps null fields and requires a fresh baseline after an invalid snapshot", async () => {
    const projectRoot = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(usage("e1", 1000, projectRoot, null, { input: 10 }))
    await tracker.flush()
    let current = report(projectRoot)
    expect(current.sessions[0].baseline.cost).toBeNull()
    expect(current.sessions[0].baseline.tokens).toEqual({
      input: 10,
      output: null,
      reasoning: null,
      cache: { read: null, write: null },
    })

    await tracker.handleEvent(usage("forward", 1500, projectRoot, 2))
    await tracker.handleEvent(usage("e2", 2000, projectRoot, -1, null))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].status).toBe("needs-baseline")
    expect(current.sessions[0].baseline).toBeNull()
    expect(current.sessions[0].events).toEqual([])

    await tracker.handleEvent(usage("e3", 3000, projectRoot, 3))
    await tracker.handleEvent(usage("e4", 4000, projectRoot, 4))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].baseline.cost).toBe(4)
    expect(current.sessions[0].events).toHaveLength(1)
  })

  test("remembers unknown moves and deletes against delayed usage", async () => {
    const projectRoot = root()
    const other = join(projectRoot, "other")
    mkdirSync(other)
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(moved("move", 2000, other))
    await tracker.handleEvent(usage("old", 1000, projectRoot, 1))
    await tracker.handleEvent(usage("older", 1500, projectRoot, 2))
    await tracker.handleEvent(deleted("delete", 2500))
    await tracker.handleEvent(usage("delayed", 2600, projectRoot, 3))
    await tracker.flush()
    let current = report(projectRoot)
    expect(current.sessions).toEqual([])
    expect(current.tombstones[0].status).toBe("deleted")

    await tracker.handleEvent(moved("return", 3000, projectRoot))
    await tracker.handleEvent(usage("fresh", 4000, projectRoot, 4))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.tombstones).toEqual([])
    expect(current.sessions[0].baseline.cost).toBe(4)
    expect(current.sessions[0].events).toEqual([])

    await tracker.handleEvent(usage("next", 5000, projectRoot, 5))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].events.map((event: { cost: number }) => event.cost)).toEqual([5])
  })

  test("preserves tombstone IDs across a same-timestamp move-back restart", async () => {
    const projectRoot = root()
    const other = join(projectRoot, "other")
    mkdirSync(other)
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(moved("move", 2000, other))
    await tracker.handleEvent(moved("return", 2000, projectRoot))
    await tracker.flush()

    const restarted = trackerFor(projectRoot)
    await restarted.handleEvent(moved("move", 2000, other))
    await restarted.handleEvent(usage("fresh", 3000, projectRoot, 4))
    await restarted.handleEvent(usage("next", 4000, projectRoot, 5))
    await restarted.flush()
    const current = report(projectRoot)
    expect(current.tombstones).toEqual([])
    expect(current.sessions[0].status).toBe("active")
    expect(current.sessions[0].events.map((event: { cost: number }) => event.cost)).toEqual([5])
  })

  test("ignores session creation events from another repository", async () => {
    const projectRoot = root()
    const other = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent({
      id: "foreign-created",
      type: "session.created",
      created: 1000,
      data: { sessionID: "foreign-session", location: { directory: other } },
    })
    await tracker.flush()
    expect(report(projectRoot).sessions).toEqual([])
  })

  test("serializes tracker instances without losing sessions", async () => {
    const projectRoot = root()
    const first = trackerFor(projectRoot)
    const second = trackerFor(projectRoot)
    first.initialize()
    second.initialize()
    await Promise.all([
      first.handleEvent(usage("a1", 1000, projectRoot, 1, undefined, "ses_a")),
      second.handleEvent(usage("b1", 1000, projectRoot, 1, undefined, "ses_b")),
    ])
    await Promise.all([first.flush(), second.flush()])
    const current = report(projectRoot)
    expect(current.sessions.map((session: { sessionID: string }) => session.sessionID).sort()).toEqual(["ses_a", "ses_b"])
  })

  test("rejects a symlinked tracking directory before writing outside", () => {
    const projectRoot = root()
    const outside = root()
    symlinkSync(outside, join(projectRoot, ".goal-loop"), "dir")
    expect(() => trackerFor(projectRoot).initialize()).toThrow(/symlink/)
    expect(existsSync(join(outside, "usage", "tracking.json"))).toBe(false)
  })

  test("does not write through a symlinked gitignore", () => {
    const projectRoot = root()
    const outside = root()
    const target = join(outside, "gitignore")
    writeFileSync(target, "base\n")
    symlinkSync(target, join(projectRoot, ".gitignore"))
    const notes: string[] = []
    const result = appendGitignoreRules(projectRoot, ["example-rule"], notes)
    expect(result.added).toEqual([])
    expect(readFileSync(target, "utf8")).toBe("base\n")
    expect(notes.some((note) => note.includes("symlink"))).toBe(true)
  })

  test("rejects a symlinked tracking report without modifying its target", () => {
    const projectRoot = root()
    const outside = join(projectRoot, "outside.json")
    writeFileSync(outside, "keep")
    mkdirSync(join(projectRoot, ".goal-loop", "usage"), { recursive: true })
    symlinkSync(outside, join(projectRoot, USAGE_TRACKING_REL))
    expect(() => trackerFor(projectRoot).initialize()).toThrow(/symlink/)
    expect(readFileSync(outside, "utf8")).toBe("keep")
  })
})

function trackerFor(projectRoot: string, probe = false) {
  return tracker(projectRoot, probe)
}
