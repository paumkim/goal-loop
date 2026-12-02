/**
 * XDG-compliant local paths for the local-context daemon.
 * Everything lives under the user's home; nothing is synced anywhere.
 */
import { homedir } from "node:os"
import { join } from "node:path"

export const APP_DIR_NAME = "local-context"

const env = (name: string): string | undefined => {
  const envValue = process.env[name]
  return envValue && envValue.trim() !== "" ? envValue : undefined
}

export const xdgDataHome = (): string => env("XDG_DATA_HOME") ?? join(homedir(), ".local", "share")
export const xdgConfigHome = (): string => env("XDG_CONFIG_HOME") ?? join(homedir(), ".config")
export const xdgStateHome = (): string => env("XDG_STATE_HOME") ?? join(homedir(), ".local", "state")
export const xdgRuntimeDir = (): string | undefined => env("XDG_RUNTIME_DIR")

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
