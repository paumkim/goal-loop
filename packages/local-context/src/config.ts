/**
 * Optional user config at $XDG_CONFIG_HOME/local-context/config.json.
 * `watchRoots`, `redactPatterns` (regex sources), plus `ignore`-style `.local-contextignore`
 * files at each watched root. Missing/invalid config falls back to defaults; never throws.
 */
import { readFileSync } from "node:fs"
import { configPath } from "./paths.ts"
import { compileExtraPatterns } from "./redact.ts"

export interface LocalContextConfig {
  readonly watchRoots?: readonly string[]
  /** Regex sources; matches are replaced with [REDACTED]. */
  readonly redactPatterns?: readonly RegExp[]
}

/**
 * A missing config is the ordinary case (the path is probed by default) and stays silent; any
 * other read failure — or unparseable or non-object-root content — also falls back to defaults,
 * but surfaces through `onError` first. Without that trace a malformed config reads as "unset": `watchRoots` and the
 * user's `redactPatterns` silently vanish, so the daemon watches nothing and capture is stored
 * without the redaction the user asked for. A throwing `onError` hook is fenced off, mirroring
 * the store's error hook.
 */
export function loadConfig(path: string = configPath(), onError?: (error: unknown) => void): LocalContextConfig {
  const reportLoadError = (error: unknown): void => {
    try {
      onError?.(error)
    } catch {
      // A throwing error hook must not break the config read.
    }
  }
  let raw: string
  try {
    raw = readFileSync(path, "utf8")
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    if (code !== "ENOENT" && code !== "ENOTDIR") reportLoadError(error)
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      reportLoadError(new Error("local-context config has invalid shape: expected a JSON object"))
      return {}
    }
    const configRecord = parsed as Record<string, unknown>
    // A present-but-wrong-shaped field is not "unset": `watchRoots: "/tmp"` or a non-string entry
    // reads as no roots to watch, and a non-array redactPatterns drops the user's redaction, both
    // with no trace. Absent stays silent (the ordinary case); invalid entries still salvage-filter
    // so valid siblings apply, mirroring compileExtraPatterns for bad regex sources.
    const stringEntries = (field: "watchRoots" | "redactPatterns"): string[] | undefined => {
      if (!(field in configRecord)) return undefined
      const value = configRecord[field]
      if (!Array.isArray(value)) {
        reportLoadError(new Error(`local-context config has invalid shape: ${field} must be an array of strings`))
        return undefined
      }
      const kept = value.filter((v): v is string => typeof v === "string" && v !== "")
      if (kept.length !== value.length) {
        reportLoadError(new Error(`local-context config has invalid shape: ${field} has ${value.length - kept.length} invalid entr${value.length - kept.length === 1 ? "y" : "ies"} dropped`))
      }
      return kept
    }
    const watchRoots = stringEntries("watchRoots")
    const redactSources = stringEntries("redactPatterns") ?? []
    return { watchRoots, redactPatterns: compileExtraPatterns(redactSources, reportLoadError) }
  } catch (error) {
    reportLoadError(error)
    return {}
  }
}
