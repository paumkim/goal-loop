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
 * Config files are read from `~/.config/opencode/opencode.jsonc` then `opencode.json`, in that
 * order. JSONC comments and trailing commas are tolerated. The first file that sets a key wins.
 */
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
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
/** Absolute default config paths, in precedence order. */
export function defaultConfigPaths(home = homedir()): string[] {
  return ["opencode.jsonc", "opencode.json"].map((name) => join(home, ".config", "opencode", name))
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
  const stripped = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1")
    .replace(/,\s*([}\]])/g, "$1")
  try {
    const parsed: unknown = JSON.parse(stripped)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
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
 * `experimental.<kind>_background` alias is the fallback. Anything but a boolean reads as unset.
 */
export function readBackgroundKey(config: Record<string, unknown>, kind: "subagent" | "shell"): HostBackground {
  const section = config[kind]
  if (section && typeof section === "object") {
    const value = booleanAt((section as Record<string, unknown>).background)
    if (value !== undefined) return value
  }
  const experimental = config.experimental
  if (experimental && typeof experimental === "object") {
    const value = booleanAt((experimental as Record<string, unknown>)[`${kind}_background`])
    if (value !== undefined) return value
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
    readonly onError?: (error: unknown) => void
  } = {},
): HostBackgroundSettings {
  const paths = options.paths ?? defaultConfigPaths(options.home)
  let subagent: HostBackground
  let shell: HostBackground
  for (const path of paths) {
    let raw: string
    try {
      raw = readFileSync(path, "utf8")
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        try {
          options.onError?.(error)
        } catch {
          // A throwing error hook must not break the config read or skip the next path.
        }
      }
      continue
    }
    const config = parseJsonc(raw, options.onError)
    if (subagent === undefined) subagent = readBackgroundKey(config, "subagent")
    if (shell === undefined) shell = readBackgroundKey(config, "shell")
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
    readonly onError?: (error: unknown) => void
  } = {},
): ForegroundSettings {
  return resolveForegroundSettings(readHostBackground(options))
}