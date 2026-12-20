/**
 * `coordinator peers` always reports OpenCode session liveness read from the
 * already-running OpenCode server service (`GET /api/session` +
 * `GET /api/session/active`), never a second registry and never a new daemon.
 * These tests run the real bash helper against a fake OpenCode HTTP service.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createServer, type Server } from "node:http"
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const HELPER = join(import.meta.dir, "..", "bin", "opencode-sessions.sh")
const COORDINATOR = join(import.meta.dir, "..", "bin", "coordinator")

const servers: Server[] = []
let tmp = ""
afterEach(() => {
  for (const server of servers.splice(0)) server.close()
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  tmp = ""
})

function makeTmp(): string {
  tmp = mkdtempSync(join(tmpdir(), "opencode-sessions-"))
  return tmp
}

function session(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    projectID: "proj",
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 1, busy: 1 },
    title: `title ${id}`,
    location: { directory: "/repo" },
    ...extra,
  }
}

type Fake = { server: Server; url: string }

async function startFakeOpencode(opts: {
  sessions?: Record<string, unknown>[]
  active?: Record<string, unknown>
  password?: string
  failActive?: boolean
  cursor?: unknown
  /** Per-page replies for /api/session, indexed by request count (the last entry repeats). */
  pageSessions?: Record<string, unknown>[][]
  cursorSequence?: unknown[]
}): Promise<Fake> {
  const password = opts.password ?? "pw"
  const expected = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`
  let sessionPages = 0
  const server = createServer((req, res) => {
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { "content-type": "application/json" })
      res.end(JSON.stringify({ _tag: "UnauthorizedError", message: "Authentication required" }))
      return
    }
    if (req.url?.startsWith("/api/session/active")) {
      if (opts.failActive) {
        res.writeHead(500, { "content-type": "application/json" })
        res.end(JSON.stringify({ message: "active endpoint broken" }))
        return
      }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ data: opts.active ?? {} }))
      return
    }
    if (req.url?.startsWith("/api/session")) {
      const pageIndex = sessionPages++
      const sequence = opts.cursorSequence
      const cursor = sequence
        ? sequence[Math.min(pageIndex, sequence.length - 1)]
        : opts.cursor !== undefined ? opts.cursor : { previous: null, next: null }
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ data: opts.pageSessions?.[pageIndex] ?? opts.sessions ?? [], cursor }))
      return
    }
    res.writeHead(404)
    res.end("{}")
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const address = server.address()
  const port = typeof address === "object" && address ? address.port : 0
  return { server, url: `http://127.0.0.1:${port}` }
}

/** Run `opencode_session_roster` with a clean env pointed at `xdgState`. */
async function roster(xdgState: string, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: join(tmp, "home"),
    XDG_STATE_HOME: xdgState,
    ...extraEnv,
  }
  // async spawn: spawnSync would block the event loop the fake server answers on.
  const { spawn } = await import("node:child_process")
  const result = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn("bash", ["-c", `source "$1"; opencode_session_roster`, "bash", HELPER], { env })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, stdout, stderr }))
  })
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout)
}

/** Write a raw body as the service.json registration under `<xdgState>/opencode`. */
function writeRawRegistration(xdgState: string, body: string): void {
  mkdirSync(join(xdgState, "opencode"), { recursive: true })
  writeFileSync(join(xdgState, "opencode", "service.json"), body)
}

/** Write an OpenCode service registration into `<xdgState>/opencode`. */
function registerService(xdgState: string, url: string, password: string): void {
  mkdirSync(join(xdgState, "opencode"), { recursive: true })
  writeFileSync(
    join(xdgState, "opencode", "service.json"),
    JSON.stringify({ id: "svc", version: "test", url, pid: 1, password }) + "\n",
  )
}

describe("opencode_session_roster", () => {
  test("reads live/idle session counts from the running OpenCode server service", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [session("ses_a"), session("ses_b"), session("ses_c")],
      active: { ses_a: { type: "running" } },
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(true)
    expect(out.url).toBe(fake.url)
    expect(out.live).toBe(3)
    expect(out.active).toBe(1)
    expect(out.idle).toBe(2)
    const sessions = out.sessions as { id: string; state: string }[]
    expect(sessions.find((s) => s.id === "ses_a")?.state).toBe("active")
    expect(sessions.filter((s) => s.state === "idle").map((s) => s.id).sort()).toEqual(["ses_b", "ses_c"])
  })

  test("exposes per-session project and cumulative usage snapshots", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [
        session("ses_a", {
          projectID: "proj_a",
          cost: 1.25,
          tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 4, write: 5 } },
          location: { directory: "/repo/a" },
        }),
        session("ses_b", {
          projectID: "proj_b",
          cost: 2.5,
          tokens: { input: 30, output: 40, reasoning: 6, cache: { read: 7, write: 8 } },
          location: { directory: "/repo/b" },
        }),
      ],
      active: {},
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    const sessions = out.sessions as Array<Record<string, unknown>>
    expect(sessions.find((entry) => entry.id === "ses_a")).toMatchObject({
      projectID: "proj_a",
      directory: "/repo/a",
      cost: 1.25,
      tokens: { input: 10, output: 20, reasoning: 3, cache: { read: 4, write: 5 } },
    })
    expect(sessions.find((entry) => entry.id === "ses_b")).toMatchObject({
      projectID: "proj_b",
      directory: "/repo/b",
      cost: 2.5,
      tokens: { input: 30, output: 40, reasoning: 6, cache: { read: 7, write: 8 } },
    })
  })

  test("keeps unavailable usage fields null rather than inventing zeroes", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const incomplete = session("ses_incomplete")
    delete incomplete.projectID
    delete incomplete.cost
    delete incomplete.tokens
    const fake = await startFakeOpencode({ sessions: [incomplete], active: {} })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    const [entry] = out.sessions as Array<Record<string, unknown>>
    expect(entry).toMatchObject({ projectID: null, cost: null, tokens: null })
  })

  test("archived sessions are not live; a session running but not listed does not inflate counts", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [
        session("ses_live"),
        session("ses_archived", { time: { created: 1, updated: 1, busy: 1, idle: 2, archived: 3 } }),
      ],
      active: { ses_ghost: { type: "running" } },
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(true)
    expect(out.live).toBe(1)
    expect(out.active).toBe(0)
    expect(out.idle).toBe(1)
  })

  test("wrong registration password is not silently counted; unreachable service degrades to unavailable", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], password: "right" })
    registerService(xdg, fake.url, "wrong")

    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.live).toBe(0)
    expect(out.idle).toBe(0)
    expect(typeof out.reason).toBe("string")
  })

  test("a failed active read degrades to unavailable instead of reporting every session idle", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], failActive: true })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.live).toBe(0)
    expect(out.idle).toBe(0)
    expect(typeof out.reason).toBe("string")
  })

  test("a malformed pagination cursor discards the candidate instead of truncating the roster", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], cursor: "oops-string" })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.live).toBe(0)
  })

  test("a legitimately advancing cursor still paginates to exhaustion", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      pageSessions: [[session("ses_a")], [session("ses_b")]],
      cursorSequence: [{ previous: null, next: "p2" }, { previous: "p2", next: null }],
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(true)
    expect(out.live).toBe(2)
  })

  test("a repeating pagination cursor discards the candidate instead of looping forever", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [session("ses_a")],
      cursorSequence: [{ next: "again" }, { next: "again" }],
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.live).toBe(0)
  })

  test("a cycling pagination cursor discards the candidate instead of looping forever", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [session("ses_a")],
      cursorSequence: [{ next: "p2" }, { next: "p3" }, { next: "p2" }],
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.live).toBe(0)
  })

  test("an ever-advancing cursor past the page cap discards the candidate instead of paging forever", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [session("ses_a")],
      cursorSequence: Array.from({ length: 150 }, (_, i) => ({ next: `c${i}` })),
    })
    registerService(xdg, fake.url, "pw")

    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.live).toBe(0)
  })

  test("no registration and no server => available:false with a plain reason, never a failure", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.reason).toMatch(/no OpenCode server service/i)
    expect(out.live).toBe(0)
  })

  test("an unreadable registration file is named unreadable, not reported as no registration", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    writeRawRegistration(xdg, "{not json\n")
    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.reason).toMatch(/registration found but unreadable/i)
  })
  test("a non-object registration file is unreadable, not reported as no registration", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    writeRawRegistration(xdg, '"junk"\n')
    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.reason).toMatch(/registration found but unreadable/i)
  })
  test("an unreadable registration does not shadow a readable one", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], active: {} })
    writeRawRegistration(xdg, "{not json\n")
    writeFileSync(join(xdg, "opencode", "service-local.json"), JSON.stringify({ url: fake.url, password: "pw" }) + "\n")
    const out = await roster(xdg)
    expect(out.available).toBe(true)
    expect(out.live).toBe(1)
  })
  test("a registration object without a url still reads as no registration found", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    writeRawRegistration(xdg, '{"id":"svc"}\n')
    const out = await roster(xdg)
    expect(out.available).toBe(false)
    expect(out.reason).toMatch(/no OpenCode server service registration found/i)
  })

  test("OPENCODE_SERVER_URL + OPENCODE_PASSWORD override registration files", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], active: {}, password: "secret" })
    registerService(xdg, "http://127.0.0.1:1", "unused")

    const out = await roster(xdg, { OPENCODE_SERVER_URL: fake.url, OPENCODE_PASSWORD: "secret" })
    expect(out.available).toBe(true)
    expect(out.url).toBe(fake.url)
    expect(out.live).toBe(1)
    expect(out.idle).toBe(1)
  })

  for (const variable of ["OPENCODE_PASSWORD", "OPENCODE_SERVER_PASSWORD"] as const) {
    test(`${variable} is not forwarded to a different registration`, async () => {
      const dir = makeTmp()
      const xdg = join(dir, "xdg")
      const fake = await startFakeOpencode({ sessions: [session("ses_a")], active: {}, password: "registration-secret" })
      registerService(xdg, fake.url, "registration-secret")

      const out = await roster(xdg, {
        OPENCODE_SERVER_URL: "http://127.0.0.1:1",
        [variable]: "explicit-secret",
      })
      expect(out.available).toBe(true)
      expect(out.url).toBe(fake.url)
    })
  }

  test("a registration keeps its own password when its URL matches the explicit URL", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], active: {}, password: "registration-secret" })
    registerService(xdg, fake.url, "registration-secret")

    const out = await roster(xdg, {
      OPENCODE_SERVER_URL: fake.url,
      OPENCODE_PASSWORD: "explicit-secret",
    })
    expect(out.available).toBe(true)
    expect(out.url).toBe(fake.url)
  })

  test("OPENCODE_SERVER_PASSWORD authenticates the exact explicit URL", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({ sessions: [session("ses_a")], active: {}, password: "secret" })

    const out = await roster(xdg, {
      OPENCODE_SERVER_URL: fake.url,
      OPENCODE_SERVER_PASSWORD: "secret",
    })
    expect(out.available).toBe(true)
    expect(out.url).toBe(fake.url)
  })

  test("a URL that looks like a curl option is passed after the option terminator", async () => {
    const dir = makeTmp()
    const xdg = join(dir, "xdg")
    const bin = join(dir, "bin")
    const log = join(dir, "curl-argv")
    mkdirSync(bin, { recursive: true })
    const fakeCurl = join(bin, "curl")
    writeFileSync(fakeCurl, "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" >\"$CURL_ARGV_LOG\"\nexit 1\n")
    chmodSync(fakeCurl, 0o755)

    const out = await roster(xdg, {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      CURL_ARGV_LOG: log,
      TMPDIR: dir,
      OPENCODE_SERVER_URL: "--url=http://127.0.0.1:9",
      OPENCODE_PASSWORD: "redacted",
    })
    expect(out.available).toBe(false)
    const args = readFileSync(log, "utf8").trim().split("\n")
    expect(args.at(-1)).toBe("--url=http://127.0.0.1:9/api/session?limit=200")
    expect(args.at(-2)).toBe("--")
  })
})

async function runCoordinator(
  args: string[],
  cwd: string,
  env: Record<string, string>,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const { spawn } = await import("node:child_process")
  return new Promise((resolve, reject) => {
    const child = spawn(COORDINATOR, args, { cwd, env })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", reject)
    child.on("close", (status) => resolve({ status, stdout, stderr }))
  })
}

describe("coordinator peers always shows session liveness", () => {
  function gitRepo(): string {
    const dir = makeTmp()
    execFileSync("git", ["-c", "commit.gpgsign=false", "init", "-q", "-b", "dev", dir])
    execFileSync("git", ["-C", dir, "commit", "-q", "--allow-empty", "-m", "initial"], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    })
    mkdirSync(join(dir, ".goal-loop", "coordinator"), { recursive: true })
    writeFileSync(join(dir, ".goal-loop", "coordinator", "config.json"), '{"devBranch":"dev","worktreeDir":"worktree"}\n')
    writeFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), '{"version":1,"leases":{},"mergeLock":null}\n')
    return dir
  }

  function cleanEnv(xdgState: string): Record<string, string> {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value
    delete env.OPENCODE_PASSWORD
    delete env.OPENCODE_SERVER_PASSWORD
    delete env.OPENCODE_SERVER_URL
    env.XDG_STATE_HOME = xdgState
    return env
  }

  test("peers prints opencode live/idle line and idle sessions, and writes no state", async () => {
    const dir = gitRepo()
    const xdg = join(dir, "xdg")
    const fake = await startFakeOpencode({
      sessions: [session("ses_a"), session("ses_b", { title: "idle work" })],
      active: { ses_a: { type: "running" } },
    })
    registerService(xdg, fake.url, "pw")
    const before = readFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), "utf8")

    const json = await runCoordinator(["peers", "--json"], dir, cleanEnv(xdg))
    expect(json.status, json.stderr).toBe(0)
    const parsed = JSON.parse(json.stdout)
    expect(parsed.opencode).toMatchObject({ available: true, live: 2, active: 1, idle: 1 })
    expect(parsed.opencode.sessions.find((s: { id: string }) => s.id === "ses_b").state).toBe("idle")
    expect(parsed.opencode.sessions.find((s: { id: string }) => s.id === "ses_a")).toMatchObject({
      projectID: "proj",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })

    const plain = await runCoordinator(["peers"], dir, cleanEnv(xdg))
    expect(plain.status, plain.stderr).toBe(0)
    expect(plain.stdout).toContain("opencode: 2 session(s) live, 1 active, 1 idle")
    expect(plain.stdout).toContain("opencode-idle\tses_b\tidle work\t/repo")

    expect(readFileSync(join(dir, ".goal-loop", "coordinator", "state.json"), "utf8")).toBe(before)
  })

  test("peers still prints the opencode line when no server service exists", async () => {
    const dir = gitRepo()
    const plain = await runCoordinator(["peers"], dir, cleanEnv(join(dir, "xdg")))
    expect(plain.status, plain.stderr).toBe(0)
    expect(plain.stdout).toContain("opencode: session roster unavailable")
  })
})
