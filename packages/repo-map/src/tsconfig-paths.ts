/** tsconfig `paths` aliases resolved against the repo root, used by the import graph. */
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"

/** One `compilerOptions.paths` entry: a pattern (at most one `*`) and its repo-relative targets. */
export interface TsconfigAlias {
  readonly pattern: string
  readonly targets: readonly string[]
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** tsconfig is JSONC: drop comments and trailing commas outside strings so plain JSON.parse works. */
const stripJsonComments = (text: string): string => {
  let stripped = ""
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? ""
    const next = text[index + 1] ?? ""
    if (inString) {
      stripped += char
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      stripped += char
    } else if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1
      stripped += "\n"
    } else if (char === "/" && next === "*") {
      index += 1
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1
      index += 1
    } else {
      stripped += char
    }
  }
  return stripped.replace(/,(\s*[}\]])/g, "$1")
}

const toRepoRelative = (baseUrl: string, target: string): string =>
  posix.normalize(posix.join(baseUrl.replaceAll("\\", "/"), target.replaceAll("\\", "/")))

/**
 * Aliases from the root tsconfig.json (or tsconfig.base.json), longest prefix first.
 * `extends` chains are not followed, and a missing or malformed file yields no aliases:
 * the import graph then keeps its plain root-relative fallback.
 */
export const loadTsconfigAliases = (root: string): readonly TsconfigAlias[] => {
  let parsed: unknown
  try {
    const text = readFileSync(join(root, "tsconfig.json"), "utf8")
    parsed = JSON.parse(stripJsonComments(text)) as unknown
  } catch {
    try {
      parsed = JSON.parse(stripJsonComments(readFileSync(join(root, "tsconfig.base.json"), "utf8"))) as unknown
    } catch {
      return []
    }
  }
  if (!isRecord(parsed) || !isRecord(parsed.compilerOptions)) return []
  const options = parsed.compilerOptions
  const baseUrl = typeof options.baseUrl === "string" && options.baseUrl.length > 0 ? options.baseUrl : "."
  if (!isRecord(options.paths)) return []
  const aliases: TsconfigAlias[] = []
  for (const [pattern, targets] of Object.entries(options.paths)) {
    if (!Array.isArray(targets)) continue
    const usable = targets.filter((target): target is string => typeof target === "string" && target.length > 0)
    if (usable.length > 0) aliases.push({ pattern, targets: usable.map((target) => toRepoRelative(baseUrl, target)) })
  }
  const prefixLength = (alias: TsconfigAlias): number => alias.pattern.indexOf("*")
  return aliases.sort((left, right) => {
    const leftPrefix = prefixLength(left)
    const rightPrefix = prefixLength(right)
    // Exact patterns (no star) win; among wildcard patterns the longest prefix is most specific.
    if (leftPrefix === -1 || rightPrefix === -1) return leftPrefix === rightPrefix ? 0 : leftPrefix === -1 ? -1 : 1
    return rightPrefix - leftPrefix
  })
}

/** Repo-relative candidate bases for a specifier under the aliases, most specific first. */
export const aliasCandidateBases = (specifier: string, aliases: readonly TsconfigAlias[]): string[] => {
  const bases: string[] = []
  for (const alias of aliases) {
    const starIndex = alias.pattern.indexOf("*")
    if (starIndex === -1) {
      if (specifier === alias.pattern) bases.push(...alias.targets)
      continue
    }
    const prefix = alias.pattern.slice(0, starIndex)
    const suffix = alias.pattern.slice(starIndex + 1)
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue
    if (specifier.length < prefix.length + suffix.length) continue
    const captured = specifier.slice(prefix.length, specifier.length - suffix.length)
    for (const target of alias.targets) bases.push(target.includes("*") ? target.replace("*", captured) : target)
  }
  return bases
}
