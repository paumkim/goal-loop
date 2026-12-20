/** Import extraction and a repo-local import graph, used to expand the selection around a change. */
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { aliasCandidateBases, loadTsconfigAliases } from "./tsconfig-paths.ts"
import { containedRealPath, containedRepoPath } from "./containment.ts"
import { isSensitivePath } from "./sensitive.ts"
import type { LanguageId, RepoFile } from "./types.ts"

/** Files above this size are usually generated or vendored; their imports rarely matter for selection. */
const MAX_IMPORT_FILE_BYTES = 512 * 1024

const RESOLVE_SUFFIXES = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs"] as const

// TypeScript ESM code writes the emitted extension ("./a.js") for a source
// file ("a.ts"); try the TypeScript counterpart when the exact file is absent.
const JS_EXTENSION_SWAPS: ReadonlyMap<string, readonly string[]> = new Map([
  [".js", [".ts", ".tsx", ".d.ts"]],
  [".jsx", [".tsx", ".d.ts"]],
  [".mjs", [".mts", ".d.mts"]],
  [".cjs", [".cts", ".d.cts"]],
])

// Matched over the whole content (not per line) so wrapped imports/exports
// (`import {\n a\n} from "./a"`) resolve like single-line ones. The between-words
// class excludes quotes, `;` and `=` so a quote-less import or an `export const`
// initializer cannot swallow a later statement's string.
const JS_SPECIFIER_PATTERNS: readonly RegExp[] = [
  /^\s*import\s+(?:[^'";=]*?\sfrom\s+)?["']([^"']+)["']/gm,
  /^\s*export\s+[^'";=]*?\sfrom\s+["']([^"']+)["']/gm,
  /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
]

const pythonSpecifiers = (content: string): string[] => {
  const specifiers = new Set<string>()
  for (const line of content.split("\n")) {
    const from = line.match(/^\s*from\s+(\.*[A-Za-z_][\w.]*|\.+)\s+import\b/)
    if (from?.[1]) {
      specifiers.add(from[1])
      continue
    }
    const plain = line.match(/^\s*import\s+(.+)$/)
    if (!plain?.[1]) continue
    for (const part of plain[1].split(",")) {
      const module = part.trim().split(/\s+as\s+/)[0]?.trim()
      if (module && /^[A-Za-z_][\w.]*$/.test(module)) specifiers.add(module)
    }
  }
  return [...specifiers]
}

// Go imports name packages, not files: a single `import [alias] "path"` line, or a grouped
// `import ( ... )` block whose lines carry the same shape (alias, `.` or `_` included).
const goSpecifiers = (content: string): string[] => {
  const specifiers = new Set<string>()
  let grouped = false
  for (const line of content.split("\n")) {
    if (grouped) {
      if (/^\s*\)/.test(line)) grouped = false
      else {
        const quoted = line.match(/["']([^"']+)["']/)
        if (quoted?.[1]) specifiers.add(quoted[1])
      }
      continue
    }
    if (/^\s*import\s*\(\s*(?:\/\/.*)?$/.test(line)) {
      grouped = true
      continue
    }
    const single = line.match(/^\s*import\s+(?:[A-Za-z_][\w.]*|\.|_)?\s*["']([^"']+)["']/)
    if (single?.[1]) specifiers.add(single[1])
  }
  return [...specifiers]
}

/**
 * The module path from the root go.mod, when one is readable inside the repository; Go packages
 * resolve under it. A tracked `go.mod` can be a symlink to a host file, so the read is contained
 * like every other repository-content read.
 */
const goModuleOf = (root: string): string | undefined => {
  const file = containedRealPath(root, join(root, "go.mod"))
  if (file === undefined) return undefined
  try {
    return readFileSync(file, "utf8").match(/^\s*module\s+(\S+)/m)?.[1]
  } catch {
    return undefined
  }
}

/**
 * The repo directory a Go specifier names: the specifier under the root module prefix, or a
 * dot-free local path as-is. External packages (stdlib, third-party domains) name no directory.
 */
const goDirectoryOf = (specifier: string, module: string | undefined): string | null => {
  if (module && (specifier === module || specifier.startsWith(`${module}/`))) return specifier.slice(module.length + 1)
  if (!specifier.includes(".")) return specifier
  return null
}

// Rust use groups can multiply exponentially; bound all work for one source file.
const MAX_RUST_BRACE_EXPANSIONS = 1_024

interface RustBraceExpansionBudget {
  remaining: number
}

/** Expand every `{a, b}` group in a Rust use path, recursing into nested groups. */
const expandRustBraces = (path: string, budget: RustBraceExpansionBudget): string[] | null => {
  if (budget.remaining <= 0) return null
  budget.remaining -= 1
  const open = path.indexOf("{")
  if (open === -1) return [path]
  let depth = 0
  let close = -1
  for (let index = open; index < path.length; index += 1) {
    if (path[index] === "{") depth += 1
    else if (path[index] === "}") {
      depth -= 1
      if (depth === 0) {
        close = index
        break
      }
    }
  }
  if (close === -1) return [path]
  const prefix = path.slice(0, open)
  const suffix = path.slice(close + 1)
  const inner = path.slice(open + 1, close)
  const alternatives: string[] = []
  let nested = 0
  let start = 0
  for (let index = 0; index <= inner.length; index += 1) {
    const char = inner[index]
    if (char === "{") nested += 1
    else if (char === "}") nested -= 1
    if (char === undefined || (char === "," && nested === 0)) {
      const alternative = inner.slice(start, index).trim()
      if (alternative) alternatives.push(alternative)
      start = index + 1
    }
  }
  const expanded: string[] = []
  for (const alternative of alternatives) {
    const nested = expandRustBraces(`${prefix}${alternative}${suffix}`, budget)
    if (nested === null) return null
    expanded.push(...nested)
  }
  return expanded
}

// Rust `use` paths name modules, not files: single, `pub` (optionally scoped), aliased
// (`... as name`), grouped (`crate::{a, b}`, possibly nested or multi-line) and glob
// (`...::*`) forms all reduce to `::` paths; the resolver maps each onto a module file.
const rustSpecifiers = (content: string): string[] => {
  const specifiers = new Set<string>()
  const budget = { remaining: MAX_RUST_BRACE_EXPANSIONS }
  for (const match of content.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([\s\S]*?);/gm)) {
    const body = match[1]
    if (!body) continue
    const expanded = expandRustBraces(body.replace(/\s+/g, " "), budget)
    if (expanded === null) return []
    for (const expandedPath of expanded) {
      // `use a::b::{self}` (aliased or not) names the module itself, not a child named
      // `self`: collapse the trailing segment so the resolver still maps it to `b`.
      const specifier = expandedPath.split(/\s+as\s+/)[0]?.replaceAll(" ", "").replace(/::self$/, "").trim()
      if (specifier && /^[A-Za-z_][\w]*(::[A-Za-z_][\w]*|::\*)+$/.test(specifier)) specifiers.add(specifier)
    }
  }
  return [...specifiers]
}

export const extractImportSpecifiers = (language: LanguageId, content: string): string[] => {
  if (language === "python") return pythonSpecifiers(content)
  if (language === "go") return goSpecifiers(content)
  if (language === "rust") return rustSpecifiers(content)
  if (language !== "typescript") return []
  const specifiers = new Set<string>()
  for (const pattern of JS_SPECIFIER_PATTERNS) {
    for (const match of content.matchAll(pattern)) {
      if (match[1]) specifiers.add(match[1])
    }
  }
  return [...specifiers]
}

/** Candidates for one resolved base path, exact file first so a real `./a.js` wins over `a.ts`. */
const resolveBase = (base: string, known: ReadonlySet<string>): string | null => {
  const candidates = [base]
  for (const [extension, swaps] of JS_EXTENSION_SWAPS) {
    if (base.endsWith(extension)) {
      const stem = base.slice(0, -extension.length)
      candidates.push(...swaps.map((swap) => `${stem}${swap}`))
      break
    }
  }
  candidates.push(
    ...RESOLVE_SUFFIXES.map((suffix) => `${base}${suffix}`),
    ...RESOLVE_SUFFIXES.map((suffix) => `${base}/index${suffix}`),
  )
  return candidates.find((candidate) => known.has(candidate)) ?? null
}

/**
 * Resolve a relative Python specifier (`.pkg`, `..pkg.sub`, `.`, `..`): each leading dot past
 * the first climbs one directory above the importing file's package directory, and the rest is
 * a dotted module path under it. A bare-dot specifier names that package's `__init__.py`.
 * JS-style `./`/`../` specifiers are not this form and fall through to the path handling below.
 */
const resolvePythonRelative = (fromPath: string, specifier: string, known: ReadonlySet<string>): string | null => {
  const level = specifier.match(/^\.+/)?.[0].length ?? 0
  const rest = specifier.slice(level).split(".").filter(Boolean)
  const segments = posix.dirname(fromPath).split("/").filter((part) => part !== "" && part !== ".")
  for (let climb = 1; climb < level; climb += 1) {
    if (segments.pop() === undefined) return null // climbed past the repo root
  }
  const base = [...segments, ...rest].join("/")
  const candidates = rest.length === 0 ? [base ? `${base}/__init__.py` : "__init__.py"] : [`${base}.py`, `${base}/__init__.py`]
  // Fall back to the generic resolver so a bare "." / ".." JS directory import still finds its index file.
  return candidates.find((candidate) => known.has(candidate)) ?? resolveBase(base, known)
}

/**
 * The directory a Rust file's own module occupies: `mod.rs`/`lib.rs`/`main.rs` share their
 * parent directory, while a named file `foo.rs` owns the `foo/` subdirectory beside it.
 */
const rustModuleDirSegments = (fromPath: string): string[] => {
  const directory = posix.dirname(fromPath)
  const stem = posix.basename(fromPath).replace(/\.rs$/, "")
  const segments = directory === "." ? [] : directory.split("/").filter((segment) => segment !== "" && segment !== ".")
  if (stem === "mod" || stem === "lib" || stem === "main") return segments
  return [...segments, stem]
}

/** `<base>.rs` or `<base>/mod.rs` when either is a known repo file, else null. */
const rustFileAt = (base: string, known: ReadonlySet<string>): string | null => {
  if (!base) return null
  const candidates = [`${base}.rs`, `${base}/mod.rs`]
  return candidates.find((candidate) => known.has(candidate)) ?? null
}

/**
 * Resolve a Rust `::` path: `crate::` roots at the importing file's `src/` ancestor (the
 * conventional Cargo layout, so a nested crate resolves inside itself; a file with no `src/`
 * ancestor tries the repo root and `src/` in turn), `self::` starts at the file's module
 * directory, and each leading `super::` climbs one module above it. Any other head names an
 * external crate. A trailing `::*` glob names the module itself.
 */
const resolveRust = (fromPath: string, specifier: string, known: ReadonlySet<string>): string | null => {
  const segments = specifier.split("::").filter(Boolean)
  if (segments.length > 0 && segments[segments.length - 1] === "*") segments.pop()
  const head = segments[0]
  if (!head) return null
  if (head === "crate") {
    const rest = segments.slice(1)
    if (rest.length === 0) return null
    const restPath = rest.join("/")
    const pathSegments = fromPath.split("/")
    const srcIndex = pathSegments.indexOf("src")
    const bases =
      srcIndex === -1 ? [restPath, `src/${restPath}`] : [`${pathSegments.slice(0, srcIndex + 1).join("/")}/${restPath}`]
    for (const base of bases) {
      const resolved = rustFileAt(base, known)
      if (resolved) return resolved
    }
    return null
  }
  if (head !== "self" && head !== "super") return null
  let climbs = 0
  let index = 0
  if (head === "self") index = 1
  else {
    while (segments[index] === "super") {
      climbs += 1
      index += 1
    }
  }
  const rest = segments.slice(index)
  if (rest.length === 0) return null
  const moduleSegments = rustModuleDirSegments(fromPath)
  if (climbs > moduleSegments.length) return null
  const base = [...moduleSegments.slice(0, moduleSegments.length - climbs), ...rest].join("/")
  return rustFileAt(base, known)
}

/** Resolve a specifier to a repo-relative path when it points inside the repo; null for packages. */
export const resolveImport = (fromPath: string, specifier: string, known: ReadonlySet<string>): string | null => {
  if (specifier.includes("::")) return resolveRust(fromPath, specifier, known)
  if (/^\.+(?:[A-Za-z_][\w.]*|)$/.test(specifier)) return resolvePythonRelative(fromPath, specifier, known)
  if (specifier.startsWith(".")) {
    const base = posix.normalize(posix.join(posix.dirname(fromPath), specifier))
    return resolveBase(base, known)
  }
  // Any remaining specifier: a bare or dotted Python module, or an unresolved alias. Try it from
  // the repo root; external packages return null because none of the candidates are repo files.
  const base = specifier.replaceAll(".", "/")
  const candidates = [`${base}.py`, `${base}/__init__.py`, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]
  return candidates.find((candidate) => known.has(candidate)) ?? null
}

const resolveAliasBase = (base: string, known: ReadonlySet<string>): string | null => resolveBase(base, known)

/** path -> sorted repo-relative dependencies. Reads only supported, non-huge files. */
export const buildImportGraph = (root: string, files: readonly RepoFile[]): Map<string, readonly string[]> => {
  const known = new Set(files.map((file) => file.path))
  const aliases = loadTsconfigAliases(root)
  const goModule = goModuleOf(root)
  const graph = new Map<string, readonly string[]>()
  for (const file of files) {
    if (!file.language || file.bytes > MAX_IMPORT_FILE_BYTES) continue
    // Read only repo-contained, non-sensitive canonical targets.
    const full = join(root, file.path)
    const contained = containedRepoPath(root, full)
    if (contained === undefined || isSensitivePath(contained)) {
      graph.set(file.path, [])
      continue
    }
    let content: string
    try {
      content = readFileSync(full, "utf8")
    } catch {
      // Unreadable, not dependency-free: keep an explicit entry so absence
      // stays reserved for the policy skips above (unsupported, oversize).
      graph.set(file.path, [])
      continue
    }
    const dependencies = new Set<string>()
    for (const specifier of extractImportSpecifiers(file.language, content)) {
      // A tsconfig alias names a repo path directly, so it wins over the root-relative fallback.
      const aliasResolved = specifier.startsWith(".")
        ? null
        : aliasCandidateBases(specifier, aliases)
            .map((base) => resolveAliasBase(base, known))
            .find((resolved) => resolved !== null) ?? null
      const resolved = aliasResolved ?? resolveImport(file.path, specifier, known)
      if (resolved && resolved !== file.path) dependencies.add(resolved)
      // A Go package is a directory: every known .go file in it is a neighbour, never one file.
      if (file.language === "go") {
        const directory = goDirectoryOf(specifier, goModule)
        if (directory !== null) {
          const wanted = directory === "" ? "." : directory
          for (const candidate of known) {
            if (candidate !== file.path && candidate.endsWith(".go") && posix.dirname(candidate) === wanted) dependencies.add(candidate)
          }
        }
      }
    }
    graph.set(file.path, [...dependencies].sort())
  }
  return graph
}
