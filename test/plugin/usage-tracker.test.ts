import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runCli } from "../../bin/goal-loop.mjs"
import { createUsageTracker, usageHtmlIgnoreCovered, usageIgnoreCovered, usageTrackingIgnoreCovered, USAGE_TRACKING_REL } from "../../src/plugin/usage-tracker.ts"
import { appendGitignoreRules } from "../../src/core/foundation/workflow.ts"
import type { ServerEvent } from "../../src/runtime/events.ts"

const scratch: string[] = []
const log = { info() {}, warn() {}, error() {}, debug() {} }
const htmlIgnoreRules = [
  ".goal-loop/usage/tracking.json",
  ".goal-loop/usage/tracking.json.lock",
  ".goal-loop/usage/.tracking.json.tmp-*",
  ".goal-loop/usage/report.html",
  ".goal-loop/usage/.report.html.tmp-*",
]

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

function created(id: string, at: number, directory: string, sessionID = "ses_1"): ServerEvent {
  return { id, type: "session.created", created: at, data: { sessionID, location: { directory } } }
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

  test("records a created session as needs-baseline and clears its tombstone", async () => {
    const projectRoot = root()
    const other = join(projectRoot, "other")
    mkdirSync(other)
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(moved("move", 2000, other))
    await tracker.handleEvent(created("created", 3000, projectRoot))
    await tracker.flush()
    const current = report(projectRoot)
    expect(current.tombstones).toEqual([])
    expect(current.sessions).toHaveLength(1)
    expect(current.sessions[0]).toMatchObject({ sessionID: "ses_1", status: "needs-baseline", baseline: null, events: [] })

    // The record is live: the next snapshot is the baseline, not a second session.
    await tracker.handleEvent(usage("u1", 4000, projectRoot, 2))
    await tracker.flush()
    expect(report(projectRoot).sessions).toHaveLength(1)
    expect(report(projectRoot).sessions[0].baseline.cost).toBe(2)
  })

  test("ignores a creation event for a session it already tracks", async () => {
    const projectRoot = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(usage("u1", 1000, projectRoot, 1))
    await tracker.handleEvent(created("created", 2000, projectRoot))
    await tracker.flush()
    const current = report(projectRoot)
    expect(current.sessions).toHaveLength(1)
    expect(current.sessions[0]).toMatchObject({ status: "active", lastEventId: "u1" })
  })

  test("bounds the tracked session list at its cap, dropping the oldest", async () => {
    const projectRoot = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    for (let index = 0; index < 201; index++) {
      await tracker.handleEvent(created(`created-${index}`, 1000 + index, projectRoot, `ses_${index}`))
    }
    await tracker.flush()
    const sessions = report(projectRoot).sessions
    expect(sessions).toHaveLength(200)
    expect(sessions[0].sessionID).toBe("ses_1")
    expect(sessions[199].sessionID).toBe("ses_200")
  })

  test("marks a session moved when usage arrives from another resolved root", async () => {
    const projectRoot = root()
    const other = join(projectRoot, "other")
    mkdirSync(other)
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(usage("u1", 1000, projectRoot, 1))
    await tracker.handleEvent(usage("u2", 2000, other, 2))
    await tracker.flush()
    let current = report(projectRoot)
    expect(current.sessions[0]).toMatchObject({ status: "moved", baseline: null, events: [] })
    expect(current.tombstones[0]).toMatchObject({ sessionID: "ses_1", status: "moved" })

    // Delayed usage from the old root must not revive the moved session.
    await tracker.handleEvent(usage("u0", 1500, projectRoot, 3))
    await tracker.flush()
    current = report(projectRoot)
    expect(current.sessions[0].lastEventId).toBe("u2")
    expect(current.sessions[0].events).toEqual([])
  })

  test("marks a known session deleted and drops its baseline", async () => {
    const projectRoot = root()
    const tracker = trackerFor(projectRoot)
    tracker.initialize()
    await tracker.handleEvent(usage("u1", 1000, projectRoot, 1))
    await tracker.handleEvent(deleted("delete", 2000))
    await tracker.flush()
    const current = report(projectRoot)
    expect(current.sessions[0]).toMatchObject({ status: "deleted", baseline: null, events: [], lastEventId: "delete" })
    expect(current.tombstones[0]).toMatchObject({ sessionID: "ses_1", status: "deleted" })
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

  test("reclaims a tracking lock left by a dead or aged writer", async () => {
    const projectRoot = root()
    const directory = join(projectRoot, ".goal-loop", "usage")
    mkdirSync(directory, { recursive: true })
    const lock = join(directory, "tracking.json.lock")
    const dead = spawnSync(process.execPath, ["-e", ""]).pid
    expect(typeof dead).toBe("number")

    writeFileSync(lock, `${dead}:crashed`)
    const first = trackerFor(projectRoot)
    first.initialize()
    await first.handleEvent(usage("dead-lock", 1000, projectRoot))
    await first.flush()
    expect(existsSync(lock)).toBe(false)

    writeFileSync(lock, `${process.pid}:aged`)
    const aged = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock, aged, aged)
    const second = trackerFor(projectRoot)
    second.initialize()
    await second.handleEvent(usage("aged-lock", 2000, projectRoot))
    await second.flush()
    expect(existsSync(lock)).toBe(false)
    expect(report(projectRoot).sessions[0].events.length).toBeGreaterThan(0)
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

function makeHtmlRepo(): { home: string; repo: string } {
  const home = root()
  const repo = join(home, "repo")
  mkdirSync(repo, { recursive: true })
  execFileSync("git", ["init", "-q", repo])
  writeFileSync(join(repo, ".gitignore"), `${htmlIgnoreRules.join("\n")}\n`)
  return { home, repo }
}

function trackingPath(repo: string): string {
  return join(repo, USAGE_TRACKING_REL)
}

function htmlPath(repo: string): string {
  return join(repo, ".goal-loop", "usage", "report.html")
}

function writeTracking(repo: string, tracking: unknown): void {
  mkdirSync(join(repo, ".goal-loop", "usage"), { recursive: true })
  writeFileSync(trackingPath(repo), `${JSON.stringify(tracking, null, 2)}\n`)
}

function runHtml(repo: string, home: string) {
  return runCli(["usage", "--html"], { cwd: repo, env: { HOME: home } })
}

describe("private forward usage HTML report", () => {
  test("CLI writes an escaped, self-contained, idempotent report without private fields", async () => {
    const { home, repo } = makeHtmlRepo()
    const privateDirectory = join(home, "private-absolute")
    const tracking = {
      version: 1,
      directory: repo,
      sessions: [{
        sessionID: "ses_<script>\"'&",
        status: "active\"><img>",
        directory: repo,
        location: { directory: privateDirectory },
        createdAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
        baseline: {
          cost: 1.25,
          tokens: { input: 10, output: null, reasoning: 3, cache: { read: 4, write: null } },
          recordedAt: "2026-01-01T00:00:00.000Z",
          eventId: "event-secret",
          eventAt: 1,
        },
        events: [{
          cost: 2,
          tokens: null,
          recordedAt: "2026-01-01T00:01:00.000Z",
          eventId: "forward-secret",
          eventAt: 2,
        }],
        lastEventId: "last-secret",
        title: "private-title",
        prompt: "private-prompt",
        credentials: "secret-credential",
      }],
      tombstones: [{ sessionID: "tombstone-secret", status: "deleted", eventId: "tombstone-event", eventAt: 3 }],
      updatedAt: null,
    }
    writeTracking(repo, tracking)
    const trackingBytes = readFileSync(trackingPath(repo), "utf8")

    const first = await runHtml(repo, home)
    expect(first.code).toBe(0)
    expect(first.stderr).toBe("")
    expect(JSON.parse(first.stdout).htmlPath).toBe(htmlPath(repo))
    const html = readFileSync(htmlPath(repo), "utf8")
    expect(html.startsWith("<!doctype html>")).toBe(true)
    expect(html).toContain("<html lang=\"en\">")
    expect(html).toContain("<style>")
    expect(html).toContain("</html>")
    expect(html).toContain("&lt;script&gt;")
    expect(html).toContain("&quot;")
    expect(html).toContain("&#39;")
    expect(html).toContain("&amp;")
    expect(html).toContain("cumulative")
    expect(html).toContain("not summed")
    for (const forbidden of ["<script", "<img", "src=", "http://", "https://", repo, privateDirectory, "private-title", "private-prompt", "secret-credential", "event-secret", "forward-secret", "last-secret", "tombstone-secret", "tombstone-event"]) {
      expect(html).not.toContain(forbidden)
    }
    expect(readFileSync(trackingPath(repo), "utf8")).toBe(trackingBytes)

    const second = await runHtml(repo, home)
    expect(second.code).toBe(0)
    expect(readFileSync(htmlPath(repo), "utf8")).toBe(html)
  })

  test("renders empty and null states without inventing totals", async () => {
    const { home, repo } = makeHtmlRepo()
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    expect((await runHtml(repo, home)).code).toBe(0)
    let html = readFileSync(htmlPath(repo), "utf8")
    expect(html).toContain("No sessions or usage snapshots are available.")
    expect(html).toContain("Repository token and OpenCode cost aggregates: Unavailable.")
    expect(html).toContain("cumulative")
    expect(html).toContain("not summed")

    writeTracking(repo, {
      version: 1,
      directory: repo,
      sessions: [{ sessionID: "ses_null", directory: repo, status: null, createdAt: null, updatedAt: null, baseline: null, events: [] }],
      updatedAt: null,
    })
    expect((await runHtml(repo, home)).code).toBe(0)
    html = readFileSync(htmlPath(repo), "utf8")
    expect(html).toContain("Unavailable")
    expect(html).toContain("No forward snapshots are available.")
    expect(html).not.toContain("total cost")
  })

  test("does not render foreign tracking roots or session records", async () => {
    const { home, repo } = makeHtmlRepo()
    const other = join(home, "other")
    mkdirSync(other)
    const foreignSession = {
      sessionID: "foreign-session",
      directory: other,
      status: "active",
      baseline: { cost: 987.654, tokens: { input: 987654 }, recordedAt: "2026-01-01T00:00:00.000Z" },
      events: [],
    }
    writeTracking(repo, { version: 1, directory: other, sessions: [foreignSession], updatedAt: null })
    expect((await runHtml(repo, home)).code).toBe(0)
    let html = readFileSync(htmlPath(repo), "utf8")
    expect(html).toContain("Usage tracking is Unavailable")
    expect(html).not.toContain("foreign-session")
    expect(html).not.toContain("987.654")

    writeTracking(repo, {
      version: 1,
      directory: repo,
      sessions: [{ sessionID: "local-session", directory: repo, status: "active", baseline: null, events: [] }, foreignSession],
      updatedAt: null,
    })
    expect((await runHtml(repo, home)).code).toBe(0)
    html = readFileSync(htmlPath(repo), "utf8")
    expect(html).toContain("local-session")
    expect(html).not.toContain("foreign-session")
    expect(html).not.toContain(other)
    expect(html).not.toContain("987.654")
  })

  test("refuses symlinked output and waits on the tracking lock", async () => {
    const { home, repo } = makeHtmlRepo()
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    const outside = join(home, "outside.html")
    writeFileSync(outside, "keep")
    mkdirSync(join(repo, ".goal-loop", "usage"), { recursive: true })
    symlinkSync(outside, htmlPath(repo))
    expect((await runHtml(repo, home)).code).toBe(1)
    expect(readFileSync(outside, "utf8")).toBe("keep")

    unlinkSync(htmlPath(repo))
    const lock = join(repo, ".goal-loop", "usage", "tracking.json.lock")
    writeFileSync(lock, "held-by-another-writer")
    const timer = setTimeout(() => {
      try {
        unlinkSync(lock)
      } catch {
        // The writer may already have removed its own lock.
      }
    }, 75)
    try {
      expect((await runHtml(repo, home)).code).toBe(0)
    } finally {
      clearTimeout(timer)
    }
    expect(existsSync(htmlPath(repo))).toBe(true)
    expect(existsSync(lock)).toBe(false)
  })

  test("reclaims a tracking lock left by a dead or aged writer", async () => {
    const { home, repo } = makeHtmlRepo()
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    const lock = join(repo, ".goal-loop", "usage", "tracking.json.lock")
    const dead = spawnSync(process.execPath, ["-e", ""]).pid
    expect(typeof dead).toBe("number")

    writeFileSync(lock, `${dead}:crashed`)
    expect((await runHtml(repo, home)).code).toBe(0)
    expect(existsSync(lock)).toBe(false)

    writeFileSync(lock, `${process.pid}:aged`)
    const aged = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock, aged, aged)
    expect((await runHtml(repo, home)).code).toBe(0)
    expect(existsSync(lock)).toBe(false)
  })

  test("tracker setup and updates generate HTML, while HTML failure preserves tracking", async () => {
    const { repo } = makeHtmlRepo()
    const tracker = trackerFor(repo)
    tracker.initialize()
    await tracker.flush()
    expect(existsSync(htmlPath(repo))).toBe(true)

    await tracker.handleEvent(usage("event-auto", 1000, repo, 2, { input: 5 }, "ses_auto"))
    await tracker.flush()
    const html = readFileSync(htmlPath(repo), "utf8")
    expect(html).toContain("ses_auto")
    expect(html).toContain(">2</dd>")
    expect(html).not.toContain("event-auto")

    const outside = join(repo, "outside.html")
    writeFileSync(outside, "keep")
    unlinkSync(htmlPath(repo))
    symlinkSync(outside, htmlPath(repo))
    await tracker.handleEvent(usage("event-after-html-failure", 2000, repo, 3, { input: 5 }, "ses_auto"))
    await tracker.flush()
    const persisted = JSON.parse(readFileSync(trackingPath(repo), "utf8")) as {
      sessions: Array<{ baseline: { cost: number | null } | null }>
    }
    expect(persisted.sessions[0]?.baseline?.cost).toBe(3)
    expect(readFileSync(outside, "utf8")).toBe("keep")
  })

  test("CLI rejects UUID-shaped temp rules and accepts numeric-shaped rules", async () => {
    const { home, repo } = makeHtmlRepo()
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    const rules = [...htmlIgnoreRules, ".goal-loop/usage/.report.html.tmp-check"]
    writeFileSync(join(repo, ".gitignore"), rules.map((rule) => rule === ".goal-loop/usage/.report.html.tmp-*" ? ".goal-loop/usage/.report.html.tmp-*-*-*-*" : rule).join("\n"))
    expect((await runHtml(repo, home)).code).toBe(1)

    writeFileSync(join(repo, ".gitignore"), rules.map((rule) => rule === ".goal-loop/usage/.report.html.tmp-*" ? ".goal-loop/usage/.report.html.tmp-*-*" : rule).join("\n"))
    expect((await runHtml(repo, home)).code).toBe(0)
  })

  test("preserves the protected-root gate", async () => {
    const repo = root()
    const home = join(repo, "home")
    mkdirSync(home)
    execFileSync("git", ["init", "-q", repo])
    writeFileSync(join(repo, ".gitignore"), `${htmlIgnoreRules.join("\n")}\n`)
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    expect((await runHtml(repo, home)).code).toBe(1)
    expect(existsSync(htmlPath(repo))).toBe(false)
  })

  test("does not generate HTML when the ignore gate is not covered", async () => {
    const { repo } = makeHtmlRepo()
    writeFileSync(join(repo, ".gitignore"), "")
    const tracker = trackerFor(repo)
    tracker.initialize()
    await tracker.flush()
    expect(existsSync(trackingPath(repo))).toBe(true)
    expect(existsSync(htmlPath(repo))).toBe(false)
  })
})
