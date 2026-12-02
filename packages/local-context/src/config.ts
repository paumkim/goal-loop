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

export function loadConfig(path: string = configPath()): LocalContextConfig {
  let raw: string
  try {
    raw = readFileSync(path, "utf8")
  } catch {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {}
    const configRecord = parsed as Record<string, unknown>
    const watchRoots = Array.isArray(configRecord["watchRoots"])
      ? configRecord["watchRoots"].filter((v): v is string => typeof v === "string" && v !== "")
      : undefined
    const redactSources = Array.isArray(configRecord["redactPatterns"])
      ? configRecord["redactPatterns"].filter((v): v is string => typeof v === "string" && v !== "")
      : []
    return { watchRoots, redactPatterns: compileExtraPatterns(redactSources) }
  } catch {
    return {}
  }
}
