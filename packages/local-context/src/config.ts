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
    const watchRoots = Array.isArray(configRecord["watchRoots"])
      ? configRecord["watchRoots"].filter((v): v is string => typeof v === "string" && v !== "")
      : undefined
    const redactSources = Array.isArray(configRecord["redactPatterns"])
      ? configRecord["redactPatterns"].filter((v): v is string => typeof v === "string" && v !== "")
      : []
    return { watchRoots, redactPatterns: compileExtraPatterns(redactSources, reportLoadError) }
  } catch (error) {
    reportLoadError(error)
    return {}
  }
}
