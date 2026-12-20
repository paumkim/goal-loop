/** tsconfig `paths` aliases resolved against the repo root, used by the import graph. */
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { containedRealPath } from "./containment.ts"

/** One `compilerOptions.paths` entry: a pattern (at most one `*`) and its repo-relative targets. */
interface TsconfigAlias {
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
  // Trailing commas are dropped outside strings only: the capture keeps a string literal
  // whole, so a target like "src,}/x" is not rewritten into "src}/x".
  return stripped.replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, "$1")
}

/**
 * Parse one config file, but only when it still resolves inside the repository root: `extends`
 * accepts absolute and `../` paths, so an untrusted repo could otherwise pull host files in.
 */
const readConfig = (root: string, file: string): Readonly<Record<string, unknown>> | null => {
  const contained = containedRealPath(root, file)
  if (contained === undefined) return null
  try {
    const parsed = JSON.parse(stripJsonComments(readFileSync(contained, "utf8"))) as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

const withJsonExtension = (path: string): readonly string[] =>
  path.endsWith(".json") ? [path] : [path, `${path}.json`]

const firstExisting = (candidates: readonly string[]): string | null =>
  candidates.find((candidate) => existsSync(candidate)) ?? null

/**
 * Resolve one `extends` entry against its declaring file: a relative/absolute path, or a
 * package under the nearest node_modules walking up from the declaring directory.
 */
const resolveExtends = (spec: string, fromDir: string): string | null => {
  if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("\\")) {
    return firstExisting(withJsonExtension(resolve(fromDir, spec)))
  }
  const segments = spec.split("/")
  const scoped = spec.startsWith("@")
  const pkg = (scoped ? segments.slice(0, 2) : segments.slice(0, 1)).join("/")
  if (pkg.length === 0 || pkg.endsWith("/")) return null
  const subpath = segments.slice(scoped ? 2 : 1).join("/")
  const tail = subpath.length > 0 ? subpath : "tsconfig.json"
  let dir = fromDir
  let found: string | null = null
  while (found === null) {
    found = firstExisting(withJsonExtension(join(dir, "node_modules", pkg, tail)))
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return found
}

interface EffectiveOptions {
  baseUrl?: { readonly value: string; readonly dir: string }
  paths?: { readonly value: Readonly<Record<string, unknown>>; readonly dir: string }
}

/**
 * Effective compilerOptions for a config file, following `extends` chains (string or array,
 * later entries win, the declaring file wins over all its bases). `baseUrl` and `paths`
 * keep the directory of the file that declared them, so inherited options resolve against
 * that file, as tsc does. A cycle closes the branch it revisits; a missing or malformed
 * base is skipped. Returns null when the file itself is unreadable or malformed.
 */
const loadEffective = (root: string, file: string, visited: ReadonlySet<string>): EffectiveOptions | null => {
  if (visited.has(file)) return {}
  const parsed = readConfig(root, file)
  if (parsed === null) return null
  const chain = new Set(visited).add(file)
  const effective: EffectiveOptions = {}
  const specs = typeof parsed.extends === "string" ? [parsed.extends] : Array.isArray(parsed.extends) ? parsed.extends : []
  for (const spec of specs) {
    if (typeof spec !== "string" || spec.length === 0) continue
    const target = resolveExtends(spec, dirname(file))
    if (target === null) continue
    const base = loadEffective(root, target, chain)
    if (base?.baseUrl !== undefined) effective.baseUrl = base.baseUrl
    if (base?.paths !== undefined) effective.paths = base.paths
  }
  if (isRecord(parsed.compilerOptions)) {
    const options = parsed.compilerOptions
    if (typeof options.baseUrl === "string" && options.baseUrl.length > 0) {
      effective.baseUrl = { value: options.baseUrl, dir: dirname(file) }
    }
    if (isRecord(options.paths)) effective.paths = { value: options.paths, dir: dirname(file) }
  }
  return effective
}

/**
 * Aliases from the root tsconfig.json (or tsconfig.base.json), following `extends`
 * chains, longest prefix first. Targets resolve against the effective baseUrl (or the
 * declaring file's directory when no baseUrl is declared), as repo-relative paths.
 * A missing or malformed root config yields no aliases: the import graph then keeps
 * its plain root-relative fallback.
 */
export const loadTsconfigAliases = (root: string): readonly TsconfigAlias[] => {
  const effective =
    loadEffective(root, join(root, "tsconfig.json"), new Set()) ?? loadEffective(root, join(root, "tsconfig.base.json"), new Set())
  if (effective?.paths === undefined) return []
  const declared = effective.paths
  const baseDir = effective.baseUrl !== undefined ? resolve(effective.baseUrl.dir, effective.baseUrl.value) : declared.dir
  const aliases: TsconfigAlias[] = []
  for (const [pattern, targets] of Object.entries(declared.value)) {
    if (!Array.isArray(targets)) continue
    const usable = targets.filter((target): target is string => typeof target === "string" && target.length > 0)
    if (usable.length > 0) {
      aliases.push({ pattern, targets: usable.map((target) => relative(root, resolve(baseDir, target)).replaceAll("\\", "/")) })
    }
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
