/**
 * XDG-compliant local paths for the local-context daemon.
 * Everything lives under the user's home; nothing is synced anywhere.
 */
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

export const APP_DIR_NAME = "local-context"

const env = (name: string): string | undefined => {
  const envValue = process.env[name]
  return envValue && envValue.trim() !== "" ? envValue : undefined
}

/**
 * The XDG spec ignores relative entries (never resolves them against the CWD);
 * this mirrors `bin/goal-loop.mjs`. Explicit `LOCAL_CONTEXT_*` overrides below
 * stay verbatim — a deliberate operator choice, not an XDG entry.
 */
const xdgEnv = (name: string): string | undefined => {
  const xdgValue = env(name)
  return xdgValue && isAbsolute(xdgValue) ? xdgValue : undefined
}

export const xdgDataHome = (): string => xdgEnv("XDG_DATA_HOME") ?? join(homedir(), ".local", "share")
export const xdgConfigHome = (): string => xdgEnv("XDG_CONFIG_HOME") ?? join(homedir(), ".config")
export const xdgStateHome = (): string => xdgEnv("XDG_STATE_HOME") ?? join(homedir(), ".local", "state")
export const xdgRuntimeDir = (): string | undefined => xdgEnv("XDG_RUNTIME_DIR")

/** Application data directory; holds the SQLite database. */
export const appDataDir = (): string => env("LOCAL_CONTEXT_DATA_DIR") ?? join(xdgDataHome(), APP_DIR_NAME)
export const appConfigDir = (): string => env("LOCAL_CONTEXT_CONFIG_DIR") ?? join(xdgConfigHome(), APP_DIR_NAME)
export const appStateDir = (): string => join(xdgStateHome(), APP_DIR_NAME)

export const dbPath = (): string => env("LOCAL_CONTEXT_DB") ?? join(appDataDir(), "context.db")
export const configPath = (): string => env("LOCAL_CONTEXT_CONFIG") ?? join(appConfigDir(), "config.json")

/**
 * Socket directory. With systemd `PrivateTmp=yes` a socket under /tmp would be invisible
 * outside the service's namespace, so the socket always lives in an XDG directory that is
 * shared with the caller; $XDG_RUNTIME_DIR (mode 0700) is preferred, app data dir otherwise.
 */
export const socketDir = (): string => {
  const runtime = xdgRuntimeDir()
  return env("LOCAL_CONTEXT_SOCKET_DIR") ?? (runtime ? join(runtime, APP_DIR_NAME) : appDataDir())
}
export const socketPath = (): string => env("LOCAL_CONTEXT_SOCKET") ?? join(socketDir(), "shell.sock")

export const IGNORE_FILE_NAME = ".local-contextignore"
