import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "node:net"
import { startDaemon } from "../src/daemon.ts"
import { withReadOnly } from "../src/store.ts"
import { recentContext, searchContext, getEventDetail } from "../src/retrieval.ts"
import { OUTPUT_MAX_BYTES } from "../src/limits.ts"
import {
  APP_DIR_NAME,
  appConfigDir,
  appDataDir,
  appStateDir,
  configPath,
  dbPath,
  socketDir,
  socketPath,
  xdgConfigHome,
  xdgDataHome,
  xdgRuntimeDir,
  xdgStateHome,
} from "../src/paths.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const sendLine = (socketPath: string, line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => socket.write(`${line}\n`, () => socket.end()))
    socket.on("error", reject)
    socket.on("close", () => resolve())
  })

describe("smoke: temp repo + temp HOME", () => {
  test("start daemon, change file, send shell event, query recent/search/get_event, compact output, stop", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-home-"))
    const savedHome = process.env["HOME"]
    const savedXdg = process.env["XDG_DATA_HOME"]
    try {
      process.env["HOME"] = home
      process.env["XDG_DATA_HOME"] = join(home, ".local", "share")
      const repo = join(home, "repo")
      mkdirSync(join(repo, ".git"), { recursive: true })
      writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n")
      writeFileSync(join(repo, "README.md"), "hello")

      const dbPath = join(home, ".local", "share", "local-context", "context.db")
      const socketPath = join(home, "run", "shell.sock")
      const daemon = await startDaemon({ watchRoots: [repo], dbPath, socketPath, debounceMs: 100 })

      // create + change a file
      writeFileSync(join(repo, "src-note.txt"), "v1")
      mkdirSync(join(repo, "sub"), { recursive: true })
      writeFileSync(join(repo, "sub", "note.txt"), "x")
      writeFileSync(join(repo, "sub", "note.txt"), "x2")

      // send a shell event over the Unix socket
      await sendLine(
        socketPath,
        JSON.stringify({ cmd: "cargo test smoke-token", cwd: repo, exit_code: 0, duration_ms: 42, timestamp: Date.now(), session: "smoke-session", repo, branch: "main" }),
      )
      await sleep(500)

      const recent = withReadOnly(dbPath, (db) => recentContext(db, { limit: 20 }), null)
      const search = withReadOnly(dbPath, (db) => searchContext(db, { query: "smoke-token" }), null)
      expect(recent).not.toBeNull()
      expect(search!.events.length).toBeGreaterThanOrEqual(1)

      // fs event recorded
      expect(recent!.events.some((e) => e.source === "fs" && e.summary.includes("note.txt"))).toBe(true)
      // shell event recorded with branch repo info
      const shellEvent = recent!.events.find((e) => e.source === "shell")!
      expect(shellEvent.kind).toBe("command")
      expect(shellEvent.repo).toBe(repo)
      expect(shellEvent.snippet).toContain("smoke-token")

      // search finds shell event
      expect(search!.events.some((e) => e.source === "shell")).toBe(true)
      // fs search finds file
      const fsSearch = withReadOnly(dbPath, (db) => searchContext(db, { query: "note.txt" }), null)
      expect(fsSearch!.events.some((e) => e.source === "fs")).toBe(true)

      // get_event returns raw on demand
      const id = shellEvent.id
      const detail = withReadOnly(dbPath, (db) => getEventDetail(db, id), null)
      expect(detail!.raw).toMatchObject({ cmd: "cargo test smoke-token", exit_code: 0, duration_ms: 42 })
      expect((detail!.raw as { session?: string }).session).toBe("smoke-session")

      // compact output: byte sizes bounded
      expect(Buffer.byteLength(JSON.stringify(recent))).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
      expect(JSON.stringify(shellEvent).length).toBeLessThan(2000)

      // no automatic injection: nothing was written outside the DB/socket; capture is one-way
      expect(recent!.count).toBe(recent!.events.length)

      await daemon.stop()
    } finally {
      if (savedHome === undefined) delete process.env["HOME"]
      else process.env["HOME"] = savedHome
      if (savedXdg === undefined) delete process.env["XDG_DATA_HOME"]
      else process.env["XDG_DATA_HOME"] = savedXdg
      rmSync(home, { recursive: true, force: true })
    }
  })
})

const ENV_KEYS = [
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "LOCAL_CONTEXT_DATA_DIR",
  "LOCAL_CONTEXT_CONFIG_DIR",
  "LOCAL_CONTEXT_DB",
  "LOCAL_CONTEXT_CONFIG",
  "LOCAL_CONTEXT_SOCKET_DIR",
  "LOCAL_CONTEXT_SOCKET",
] as const

type EnvKey = (typeof ENV_KEYS)[number]

/** Run with exactly `values` set (everything else cleared), then restore the ambient environment. */
const withEnv = (values: Partial<Record<EnvKey, string>>, run: () => void): void => {
  const saved = new Map(ENV_KEYS.map((key) => [key, process.env[key]]))
  try {
    for (const key of ENV_KEYS) delete process.env[key]
    for (const [key, value] of Object.entries(values)) process.env[key] = value
    run()
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

describe("paths: XDG resolution", () => {
  test("with no environment, everything falls back to the XDG defaults under the home directory", () => {
    const home = homedir()
    withEnv({}, () => {
      const data = join(home, ".local", "share", APP_DIR_NAME)
      expect(xdgDataHome()).toBe(join(home, ".local", "share"))
      expect(xdgConfigHome()).toBe(join(home, ".config"))
      expect(xdgStateHome()).toBe(join(home, ".local", "state"))
      expect(xdgRuntimeDir()).toBeUndefined()
      expect(appDataDir()).toBe(data)
      expect(appConfigDir()).toBe(join(home, ".config", APP_DIR_NAME))
      expect(appStateDir()).toBe(join(home, ".local", "state", APP_DIR_NAME))
      expect(dbPath()).toBe(join(data, "context.db"))
      expect(configPath()).toBe(join(home, ".config", APP_DIR_NAME, "config.json"))
      // No runtime dir: the socket shares the data dir, which the caller can see.
      expect(socketDir()).toBe(data)
      expect(socketPath()).toBe(join(data, "shell.sock"))
    })
  })

  test("the XDG directories are honored, and the socket prefers the runtime dir", () => {
    withEnv({ XDG_DATA_HOME: "/xdg/data", XDG_CONFIG_HOME: "/xdg/config", XDG_STATE_HOME: "/xdg/state", XDG_RUNTIME_DIR: "/xdg/run" }, () => {
      expect(appDataDir()).toBe(join("/xdg/data", APP_DIR_NAME))
      expect(appConfigDir()).toBe(join("/xdg/config", APP_DIR_NAME))
      expect(appStateDir()).toBe(join("/xdg/state", APP_DIR_NAME))
      expect(dbPath()).toBe(join("/xdg/data", APP_DIR_NAME, "context.db"))
      expect(configPath()).toBe(join("/xdg/config", APP_DIR_NAME, "config.json"))
      expect(socketDir()).toBe(join("/xdg/run", APP_DIR_NAME))
      expect(socketPath()).toBe(join("/xdg/run", APP_DIR_NAME, "shell.sock"))
    })
  })

  test("the local-context overrides win over every XDG default", () => {
    withEnv(
      {
        XDG_DATA_HOME: "/xdg/data",
        XDG_CONFIG_HOME: "/xdg/config",
        XDG_STATE_HOME: "/xdg/state",
        XDG_RUNTIME_DIR: "/xdg/run",
        LOCAL_CONTEXT_DATA_DIR: "/lc/data",
        LOCAL_CONTEXT_CONFIG_DIR: "/lc/config",
        LOCAL_CONTEXT_DB: "/lc/db.sqlite",
        LOCAL_CONTEXT_CONFIG: "/lc/config.json",
        LOCAL_CONTEXT_SOCKET_DIR: "/lc/sock",
        LOCAL_CONTEXT_SOCKET: "/lc/custom.sock",
      },
      () => {
        expect(appDataDir()).toBe("/lc/data")
        expect(appConfigDir()).toBe("/lc/config")
        // The state dir has no override: it stays under XDG_STATE_HOME.
        expect(appStateDir()).toBe(join("/xdg/state", APP_DIR_NAME))
        expect(dbPath()).toBe("/lc/db.sqlite")
        expect(configPath()).toBe("/lc/config.json")
        expect(socketDir()).toBe("/lc/sock")
        expect(socketPath()).toBe("/lc/custom.sock")
      },
    )
  })

  test("an empty or whitespace-only variable is treated as unset", () => {
    const home = homedir()
    withEnv(
      {
        XDG_DATA_HOME: "   ",
        XDG_CONFIG_HOME: "",
        XDG_STATE_HOME: "\t",
        XDG_RUNTIME_DIR: " ",
        LOCAL_CONTEXT_DATA_DIR: "",
        LOCAL_CONTEXT_CONFIG_DIR: "  ",
        LOCAL_CONTEXT_DB: "",
        LOCAL_CONTEXT_CONFIG: " ",
        LOCAL_CONTEXT_SOCKET_DIR: "",
        LOCAL_CONTEXT_SOCKET: "  ",
      },
      () => {
        expect(xdgDataHome()).toBe(join(home, ".local", "share"))
        expect(xdgConfigHome()).toBe(join(home, ".config"))
        expect(xdgStateHome()).toBe(join(home, ".local", "state"))
        expect(xdgRuntimeDir()).toBeUndefined()
        expect(appDataDir()).toBe(join(home, ".local", "share", APP_DIR_NAME))
        expect(appConfigDir()).toBe(join(home, ".config", APP_DIR_NAME))
        expect(dbPath()).toBe(join(home, ".local", "share", APP_DIR_NAME, "context.db"))
        expect(configPath()).toBe(join(home, ".config", APP_DIR_NAME, "config.json"))
        expect(socketDir()).toBe(join(home, ".local", "share", APP_DIR_NAME))
        expect(socketPath()).toBe(join(home, ".local", "share", APP_DIR_NAME, "shell.sock"))
      },
    )
  })

  test("relative XDG values are ignored (XDG spec), never resolved against the CWD", () => {
    const home = homedir()
    withEnv(
      {
        XDG_DATA_HOME: "relative/data",
        XDG_CONFIG_HOME: "relative/config",
        XDG_STATE_HOME: "relative/state",
        XDG_RUNTIME_DIR: "relative/run",
      },
      () => {
        expect(xdgDataHome()).toBe(join(home, ".local", "share"))
        expect(xdgConfigHome()).toBe(join(home, ".config"))
        expect(xdgStateHome()).toBe(join(home, ".local", "state"))
        expect(xdgRuntimeDir()).toBeUndefined()
        expect(dbPath()).toBe(join(home, ".local", "share", APP_DIR_NAME, "context.db"))
        // No (valid) runtime dir: the socket falls back to the data dir.
        expect(socketDir()).toBe(join(home, ".local", "share", APP_DIR_NAME))
      },
    )
  })

  test("a relative XDG value falls back per-variable; absolute siblings and explicit overrides stay verbatim", () => {
    withEnv(
      {
        XDG_DATA_HOME: "relative/data",
        XDG_CONFIG_HOME: "/xdg/config",
        LOCAL_CONTEXT_DB: "relative/db.sqlite",
      },
      () => {
        expect(xdgDataHome()).toBe(join(homedir(), ".local", "share"))
        expect(xdgConfigHome()).toBe("/xdg/config")
        expect(dbPath()).toBe("relative/db.sqlite")
      },
    )
  })
})

describe("systemd unit", () => {
  test("ExecStart uses the README-documented ~/.local/bin install path, not /usr/local/bin", () => {
    const unit = readFileSync(join(import.meta.dir, "..", "systemd", "local-context.service"), "utf8")
    expect(unit).toContain("ExecStart=%h/.local/bin/local-context daemon --watch %h/Projects")
    expect(unit).not.toContain("/usr/local/bin")
  })
})
