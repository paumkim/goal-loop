import { afterEach, describe, expect, test } from "bun:test"
import { createServer, type Server } from "node:http"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { runCli } from "../../bin/goal-loop.mjs"

const servers: Server[] = []
const scratch: string[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  for (const directory of scratch.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function makeRepo(name = "repo"): { home: string; repo: string } {
  const home = mkdtempSync(join(tmpdir(), "goal-loop-usage-"))
  scratch.push(home)
  const repo = join(home, name)
  mkdirSync(join(repo, ".git"), { recursive: true })
  return { home, repo }
}

function rosterSession(repo: string, id = "ses_a", directory = repo): Record<string, unknown> {
  return {
    id,
    projectID: "proj_repo",
    parentID: null,
    location: { directory },
    time: { created: 1, updated: 1000, archived: null },
    title: "private-title",
    prompt: "private-prompt",
    cost: 1.25,
    tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 4, write: 5 } },
  }
}

async function fakeOpencode(repo: string, opts: {
  sessions?: Record<string, unknown>[]
  pages?: { data: Record<string, unknown>[]; cursor: { next: string | null } }[]
  sessionStatus?: number
  sessionBody?: unknown
  password?: string
} = {}) {
  const requests: { method: string; url: string; authorization?: string }[] = []
  const expected = `Basic ${Buffer.from(`opencode:${opts.password ?? "pw"}`).toString("base64")}`
  let sessionPage = 0
  const server = createServer((req, res) => {
    requests.push({ method: req.method ?? "", url: req.url ?? "", authorization: req.headers.authorization })
    if (req.headers.authorization !== expected) {
      res.writeHead(401).end("{}")
      return
    }
    const url = new URL(req.url ?? "/", "http://localhost")
    if (url.pathname === "/api/session") {
      const status = opts.sessionStatus ?? 200
      if (status !== 200) {
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ message: "unavailable" }))
        return
      }
      const page = opts.pages?.[Math.min(sessionPage, opts.pages.length - 1)]
      sessionPage++
      const body = opts.sessionBody !== undefined ? opts.sessionBody : page ?? { data: opts.sessions ?? [rosterSession(repo)], cursor: { next: null } }
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body))
      return
    }
    res.writeHead(404).end("{}")
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return { url: `http://127.0.0.1:${port}`, requests }
}

function envFor(home: string, url: string): NodeJS.ProcessEnv {
  return {
    HOME: home,
    PATH: process.env.PATH ?? "",
    XDG_STATE_HOME: join(home, "state"),
    XDG_CONFIG_HOME: join(home, "config"),
    OPENCODE_SERVER_URL: url,
    OPENCODE_PASSWORD: "pw",
  }
}

async function usage(repo: string, home: string, url: string, args: string[] = []) {
  return runCli(["usage", ...args], { env: envFor(home, url), cwd: repo })
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"))
}

const nullEntry = { opencode: { tokens: null, costUsd: null } }

describe("goal-loop usage", () => {
  test("reports per-session directory usage without writing or inventing a repo total", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo)
    const result = await usage(repo, home, fake.url)
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({
      available: true,
      aggregation: "unavailable",
      sessionCount: 1,
      tokens: null,
      cost: null,
      timeWindow: null,
      source: "opencode:session.list",
    })
    expect(report.sessions[0]).toMatchObject({
      id: "ses_a",
      projectID: "proj_repo",
      cost: { amount: 1.25, currency: "USD" },
      tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 4, write: 5 } },
    })
    expect(report.sessions[0]).not.toHaveProperty("title")
    expect(report.sessions[0]).not.toHaveProperty("prompt")
    expect(existsSync(join(repo, ".goal-loop", "usage", "report.json"))).toBe(false)
    expect(existsSync(join(repo, ".goal-loop", "usage", "report.html"))).toBe(false)
    expect(fake.requests.every((request) => request.method === "GET")).toBe(true)
    expect(fake.requests[0]?.url).toContain("directory=")
  })

  test("writes only the null-safe portfolio mapping for an explicit export", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo)
    const exportPath = join(home, "public", "usage.json")
    mkdirSync(dirname(exportPath), { recursive: true })
    writeFileSync(exportPath, JSON.stringify({ other: { opencode: { tokens: 7, costUsd: 0.5 } } }))

    const result = await usage(repo, home, fake.url, ["--export", exportPath])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).exportPath).toBe(exportPath)
    expect(readJson(exportPath)).toEqual({ other: { opencode: { tokens: 7, costUsd: 0.5 } }, repo: nullEntry })
    const serialized = JSON.stringify(readJson(exportPath))
    expect(serialized).not.toContain(repo)
    expect(serialized).not.toContain("ses_a")
    expect(serialized).not.toContain("private-title")
    expect(serialized).not.toContain("private-prompt")
    expect(serialized).not.toContain("pw")

    const defaultResult = await usage(repo, home, fake.url, ["--export"])
    expect(defaultResult.code).toBe(0)
    expect(readJson(join(repo, ".goal-loop", "usage", "report.json"))).toEqual({ repo: nullEntry })
  })

  test("emits nulls when the session roster is unavailable", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo, { sessionStatus: 404 })
    const exportPath = join(home, "usage.json")
    const result = await usage(repo, home, fake.url, ["--export", exportPath])
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report.available).toBe(false)
    expect(report.sessions).toEqual([])
    expect(report.tokens).toBeNull()
    expect(report.cost).toBeNull()
    expect(report.timeWindow).toBeNull()
    expect(report.source).toBe("unavailable")
    expect(readJson(exportPath)).toEqual({ repo: nullEntry })
  })

  test("refuses sessions outside the requested directory", async () => {
    const { home, repo } = makeRepo()
    const other = join(home, "other")
    mkdirSync(other)
    const fake = await fakeOpencode(repo, { sessions: [rosterSession(repo), rosterSession(repo, "ses_other", other)] })
    const result = await usage(repo, home, fake.url)
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).available).toBe(false)
    expect(JSON.parse(result.stdout).reason).toContain("outside")
  })

  test("does not turn moved-session history into repository totals", async () => {
    const { home, repo } = makeRepo()
    const other = join(home, "other")
    mkdirSync(other)
    const moved = { ...rosterSession(repo), previousDirectory: other }
    const fake = await fakeOpencode(repo, { sessions: [moved] })
    const exportPath = join(home, "usage.json")
    const result = await usage(repo, home, fake.url, ["--export", exportPath])
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).sessions[0].cost.amount).toBe(1.25)
    expect(readJson(exportPath)).toEqual({ repo: nullEntry })
  })

  test("preserves available per-session fields while aggregate values stay null", async () => {
    const { home, repo } = makeRepo()
    const partial = { ...rosterSession(repo), cost: 0, tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 4 } } }
    const fake = await fakeOpencode(repo, { sessions: [partial] })
    const exportPath = join(home, "usage.json")
    const result = await usage(repo, home, fake.url, ["--export", exportPath])
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report.sessions[0].tokens.cache.write).toBeNull()
    expect(report.sessions[0].cost.amount).toBe(0)
    expect(readJson(exportPath)).toEqual({ repo: nullEntry })
  })

  test("preserves an approved entry during an unavailable refresh", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo, { sessionStatus: 404 })
    const exportPath = join(home, "usage.json")
    const approved = { repo: { opencode: { tokens: 42, costUsd: 1.25 } } }
    writeFileSync(exportPath, JSON.stringify(approved))
    const result = await usage(repo, home, fake.url, ["--export", exportPath])
    expect(result.code).toBe(0)
    expect(readJson(exportPath)).toEqual(approved)
  })

  test("follows bounded session pagination", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo, {
      pages: [
        { data: [rosterSession(repo, "ses_a")], cursor: { next: "p2" } },
        { data: [rosterSession(repo, "ses_b")], cursor: { next: null } },
      ],
    })
    const result = await usage(repo, home, fake.url)
    expect(result.code).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report.sessionCount).toBe(2)
    expect(report.sessions.map((session: { id: string }) => session.id)).toEqual(["ses_a", "ses_b"])
  })

  test("serializes concurrent exports without losing entries", async () => {
    const first = makeRepo("repo-a")
    const second = makeRepo("repo-b")
    const fakeA = await fakeOpencode(first.repo)
    const fakeB = await fakeOpencode(second.repo)
    const exportPath = join(first.home, "shared.json")
    const results = await Promise.all([
      usage(first.repo, first.home, fakeA.url, ["--export", exportPath]),
      usage(second.repo, second.home, fakeB.url, ["--export", exportPath]),
    ])
    expect(results.map((result) => result.code)).toEqual([0, 0])
    expect(readJson(exportPath)).toEqual({ "repo-a": nullEntry, "repo-b": nullEntry })
  })

  test("falls back without forwarding an explicit password to another registration", async () => {
    const { home, repo } = makeRepo()
    const bad = await fakeOpencode(repo, { password: "secret", sessionBody: { data: [rosterSession(repo)], cursor: { next: 123 } } })
    const good = await fakeOpencode(repo, { password: "good" })
    const registration = join(home, "state", "opencode", "service-local.json")
    mkdirSync(dirname(registration), { recursive: true })
    writeFileSync(registration, JSON.stringify({ url: good.url, password: "good" }))
    const result = await runCli(["usage"], {
      env: { ...envFor(home, bad.url), OPENCODE_PASSWORD: "secret" },
      cwd: repo,
    })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).available).toBe(true)
    expect(good.requests.length).toBeGreaterThan(0)
  })

  test("rejects malformed cursor and session-time shapes", async () => {
    const { home, repo } = makeRepo()
    const badCursor = await fakeOpencode(repo, { sessionBody: { data: [rosterSession(repo)], cursor: [] } })
    expect(JSON.parse((await usage(repo, home, badCursor.url)).stdout).available).toBe(false)
    const badTime = await fakeOpencode(repo, { sessions: [{ ...rosterSession(repo), time: [] }] })
    expect(JSON.parse((await usage(repo, home, badTime.url)).stdout).available).toBe(false)
  })

  test("rejects an oversized roster response", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo, {
      sessionBody: { data: [rosterSession(repo)], cursor: { next: null }, padding: "x".repeat(1024 * 1024) },
    })
    const result = await usage(repo, home, fake.url)
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).available).toBe(false)
  })

  test("refuses a default export through a symlinked parent", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo)
    const outside = join(home, "outside")
    mkdirSync(outside)
    symlinkSync(outside, join(repo, ".goal-loop"), "dir")
    const result = await usage(repo, home, fake.url, ["--export"])
    expect(result.code).toBe(1)
    expect(existsSync(join(outside, "usage", "report.json"))).toBe(false)
  })

  test("refuses invalid arguments and unsafe existing exports without writing", async () => {
    const { home, repo } = makeRepo()
    const fake = await fakeOpencode(repo)
    expect((await usage(repo, home, fake.url, ["--repo"])).code).toBe(2)
    expect((await usage(repo, home, fake.url, ["--bogus"])).code).toBe(2)
    expect(existsSync(join(repo, ".goal-loop", "usage", "report.json"))).toBe(false)

    const exportPath = join(home, "usage.json")
    const unsafe = { repo: { opencode: { tokens: 1, costUsd: 2 }, private: "secret" } }
    writeFileSync(exportPath, JSON.stringify(unsafe))
    const result = await usage(repo, home, fake.url, ["--export", exportPath])
    expect(result.code).toBe(1)
    expect(readJson(exportPath)).toEqual(unsafe)
  })
})
