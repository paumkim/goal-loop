import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { runCli } from "../../bin/goal-loop.mjs"
import { createUsageTracker, USAGE_TRACKING_REL } from "../../src/plugin/usage-tracker.ts"
import type { ServerEvent } from "../../src/runtime/events.ts"

const scratch: string[] = []
const log = { info() {}, warn() {}, error() {}, debug() {} }
const ignoreRules = [
  ".goal-loop/usage/tracking.json",
  ".goal-loop/usage/tracking.json.lock",
  ".goal-loop/usage/.tracking.json.tmp-*",
  ".goal-loop/usage/report.html",
  ".goal-loop/usage/.report.html.tmp-*",
]

afterEach(() => {
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function makeRepo(): { home: string; repo: string } {
  mkdirSync("/tmp/opencode", { recursive: true })
  const home = mkdtempSync(join("/tmp/opencode", "goal-usage-html-"))
  scratch.push(home)
  const repo = join(home, "repo")
  mkdirSync(repo, { recursive: true })
  execFileSync("git", ["init", "-q", repo])
  writeFileSync(join(repo, ".gitignore"), `${ignoreRules.join("\n")}\n`)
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

function usageEvent(id: string, at: number, repo: string, cost: number): ServerEvent {
  return {
    id,
    type: "session.usage.updated",
    created: at,
    location: { directory: repo },
    data: { sessionID: "ses_auto", cost, tokens: { input: 5 } },
  }
}

describe("private forward usage HTML report", () => {
  test("CLI writes an escaped, self-contained, idempotent report without private fields", async () => {
    const { home, repo } = makeRepo()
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
    const { home, repo } = makeRepo()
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
    const { home, repo } = makeRepo()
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
    const { home, repo } = makeRepo()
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

  test("tracker setup and updates generate HTML, while HTML failure preserves tracking", async () => {
    const { repo } = makeRepo()
    const tracker = createUsageTracker({ projectRoot: repo, log, rootFor: (directory) => directory })
    tracker.initialize()
    await tracker.flush()
    expect(existsSync(htmlPath(repo))).toBe(true)

    await tracker.handleEvent(usageEvent("event-auto", 1000, repo, 2))
    await tracker.flush()
    const html = readFileSync(htmlPath(repo), "utf8")
    expect(html).toContain("ses_auto")
    expect(html).toContain(">2</dd>")
    expect(html).not.toContain("event-auto")

    const outside = join(repo, "outside.html")
    writeFileSync(outside, "keep")
    unlinkSync(htmlPath(repo))
    symlinkSync(outside, htmlPath(repo))
    await tracker.handleEvent(usageEvent("event-after-html-failure", 2000, repo, 3))
    await tracker.flush()
    const persisted = JSON.parse(readFileSync(trackingPath(repo), "utf8")) as {
      sessions: Array<{ baseline: { cost: number | null } | null }>
    }
    expect(persisted.sessions[0]?.baseline?.cost).toBe(3)
    expect(readFileSync(outside, "utf8")).toBe("keep")
  })

  test("CLI rejects UUID-shaped temp rules and accepts numeric-shaped rules", async () => {
    const { home, repo } = makeRepo()
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    const rules = [...ignoreRules, ".goal-loop/usage/.report.html.tmp-check"]
    writeFileSync(join(repo, ".gitignore"), rules.map((rule) => rule === ".goal-loop/usage/.report.html.tmp-*" ? ".goal-loop/usage/.report.html.tmp-*-*-*-*" : rule).join("\n"))
    expect((await runHtml(repo, home)).code).toBe(1)

    writeFileSync(join(repo, ".gitignore"), rules.map((rule) => rule === ".goal-loop/usage/.report.html.tmp-*" ? ".goal-loop/usage/.report.html.tmp-*-*" : rule).join("\n"))
    expect((await runHtml(repo, home)).code).toBe(0)
  })

  test("preserves the protected-root gate", async () => {
    mkdirSync("/tmp/opencode", { recursive: true })
    const repo = mkdtempSync(join("/tmp/opencode", "goal-usage-html-protected-"))
    scratch.push(repo)
    const home = join(repo, "home")
    mkdirSync(home)
    execFileSync("git", ["init", "-q", repo])
    writeFileSync(join(repo, ".gitignore"), `${ignoreRules.join("\n")}\n`)
    writeTracking(repo, { version: 1, directory: repo, sessions: [], updatedAt: null })
    expect((await runHtml(repo, home)).code).toBe(1)
    expect(existsSync(htmlPath(repo))).toBe(false)
  })

  test("does not generate HTML when the ignore gate is not covered", async () => {
    const { repo } = makeRepo()
    writeFileSync(join(repo, ".gitignore"), "")
    const tracker = createUsageTracker({ projectRoot: repo, log, rootFor: (directory) => directory })
    tracker.initialize()
    await tracker.flush()
    expect(existsSync(trackingPath(repo))).toBe(true)
    expect(existsSync(htmlPath(repo))).toBe(false)
  })
})
