import { describe, expect, test } from "bun:test"
import { homedir } from "node:os"
import { join } from "node:path"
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

const home = homedir()

describe("local-context paths", () => {
  test("with no environment, everything falls back to the XDG defaults under the home directory", () => {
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
})
