/**
 * Host-config reader for the config-driven foreground behavior.
 *
 * The user owns these keys in their own OpenCode config; this module never writes them and never
 * overrides a manual choice. Semantics:
 *   - unset or `true`  -> stock v2 background behavior, no wrapper
 *   - explicit `false` -> the foreground wrapper is active
 * Both the documented keys (`subagent.background`, `shell.background`) and the older
 * `experimental.subagent_background` / `experimental.shell_background` aliases are accepted.
 *
 * Config files are read from `$XDG_CONFIG_HOME/opencode/…` when `XDG_CONFIG_HOME` is absolute, else `~/.config/opencode/…` (the installer's resolution, bin/goal-loop.mjs; non-absolute XDG is ignored per spec, never resolved against the cwd). JSONC comments and trailing commas are tolerated. The first file that sets a key wins.
 */
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { provesAbsence } from "../core/foundation/presence.ts"
import { isRecord } from "../core/foundation/record.ts"
export type HostBackground = boolean | undefined
export interface HostBackgroundSettings {
  readonly subagent: HostBackground
  readonly shell: HostBackground
}
export interface ForegroundSettings {
  /** True only when the user explicitly set `subagent.background: false`. */
  readonly subagentForeground: boolean
  /** True only when the user explicitly set `shell.background: false`. */
  readonly shellForeground: boolean
}
/** Absolute default config paths, in precedence order: an absolute `XDG_CONFIG_HOME` selects `$XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`. */
export function defaultConfigPaths(home = homedir(), env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const xdg = env.XDG_CONFIG_HOME
  const dir = xdg && isAbsolute(xdg) ? join(xdg, "opencode") : join(home, ".config", "opencode")
  return ["opencode.jsonc", "opencode.json"].map((name) => join(dir, name))
}
/**
 * Minimal JSONC reader: strip comments and trailing commas, then JSON.parse. Unparseable input — or
 * parseable JSON whose root is not an object — reads as `{}`
 * — the same fold as a missing file — but surfaces through `onError` first, mirroring `readHostBackground`'s
 * read-failure reporting: a malformed user config otherwise reads as "unset", so an explicit
 * `background: false` silently never activates its wrapper and nobody learns why. A throwing `onError`
 * hook is fenced off, mirroring the store's error hook.
 */
export function parseJsonc(raw: string, onError?: (error: unknown) => void): Record<string, unknown> {
  const reportError = (error: unknown): void => {
    try {
      onError?.(error)
    } catch {
      // A throwing error hook must not break the config read.
    }
  }
  // JSONC syntax is stripped outside string literals only: the first alternative captures a
  // string and keeps it via $1, while a comment (then a trailing comma) matches the other
  // alternatives and is replaced with the empty capture. A regex that ignores strings reads
  // `"src//**"` as a line comment and `"x,}y"` as a trailing comma, rewriting values or making
  // the whole config unparseable.
  const stripped = raw
    .replace(/("(?:[^"\\]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "$1")
    .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, "$1")
  try {
    const parsed: unknown = JSON.parse(stripped)
    if (isRecord(parsed)) return parsed
    reportError(new Error("host config has invalid shape: expected a JSON object"))
    return {}
  } catch (error) {
    reportError(error)
    return {}
  }
}
const booleanAt = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined)
/**
 * One background toggle from a parsed config object. The explicit section key wins; the legacy
 * `experimental.<kind>_background` alias is the fallback. A present-but-non-boolean value (or a
 * non-object section) reads as unset but surfaces through `onError` first: `background: "false"`
 * otherwise silently never activates its wrapper, and nobody learns why. The alias still salvages
 * when the section value is invalid. Absent stays silent, like any unset key.
 */
export function readBackgroundKey(config: Record<string, unknown>, kind: "subagent" | "shell", onError?: (error: unknown) => void): HostBackground {
  const reportShapeError = (field: string, expected: string): void => {
    try {
      onError?.(new Error(`host config has invalid shape: ${field} must be ${expected}`))
    } catch {
      // A throwing error hook must not break the config read.
    }
  }
  const section = config[kind]
  if (isRecord(section)) {
    if ("background" in section) {
      const value = booleanAt(section.background)
      if (value !== undefined) return value
      reportShapeError(`${kind}.background`, "a boolean")
    }
  } else if (section !== undefined) {
    reportShapeError(kind, "an object")
  }
  const experimental = config.experimental
  if (isRecord(experimental)) {
    const key = `${kind}_background`
    if (key in experimental) {
      const value = booleanAt(experimental[key])
      if (value !== undefined) return value
      reportShapeError(`experimental.${key}`, "a boolean")
    }
  } else if (experimental !== undefined) {
    reportShapeError("experimental", "an object")
  }
  return undefined
}
/**
 * Read the host config files. A key keeps the first value found; absent keys stay `undefined`.
 *
 * A missing file contributes nothing silently — the default paths are probed, so absence is the
 * common case. Any other read failure (or unparseable content, via `parseJsonc`) also contributes
 * nothing and the next path is still tried, but surfaces through `onError` first: an unreadable
 * config otherwise reads as "unset", so an explicit `background: false` silently never activates
 * its wrapper and nobody learns why.
 * A throwing `onError` hook is fenced off, mirroring the store's error hook.
 */
export function readHostBackground(
  options: {
    readonly paths?: readonly string[]
    readonly home?: string
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly onError?: (error: unknown) => void
  } = {},
): HostBackgroundSettings {
  const paths = options.paths ?? defaultConfigPaths(options.home, options.env)
  let subagent: HostBackground
  let shell: HostBackground
  for (const path of paths) {
    let raw: string
    try {
      raw = readFileSync(path, "utf8")
    } catch (error) {
      if (!provesAbsence(error)) {
        try {
          options.onError?.(error)
        } catch {
          // A throwing error hook must not break the config read or skip the next path.
        }
      }
      continue
    }
    const config = parseJsonc(raw, options.onError)
    if (subagent === undefined) subagent = readBackgroundKey(config, "subagent", options.onError)
    if (shell === undefined) shell = readBackgroundKey(config, "shell", options.onError)
  }
  return { subagent, shell }
}
/** Default semantics: only an explicit `false` turns a wrapper on. */
export function resolveForegroundSettings(host: HostBackgroundSettings): ForegroundSettings {
  return { subagentForeground: host.subagent === false, shellForeground: host.shell === false }
}
/** End-to-end read used at plugin setup. */
export function readForegroundSettings(
  options: {
    readonly paths?: readonly string[]
    readonly home?: string
    readonly env?: Readonly<Record<string, string | undefined>>
    readonly onError?: (error: unknown) => void
  } = {},
): ForegroundSettings {
  return resolveForegroundSettings(readHostBackground(options))
}