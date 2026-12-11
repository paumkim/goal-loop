/** Import extraction and a repo-local import graph, used to expand the selection around a change. */
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { aliasCandidateBases, loadTsconfigAliases } from "./tsconfig-paths.ts"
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

const JS_SPECIFIER_PATTERNS: readonly RegExp[] = [
  /^\s*import\s+(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/,
  /^\s*export\s+[^'"]*?\sfrom\s+["']([^"']+)["']/,
  /\brequire\(\s*["']([^"']+)["']\s*\)/,
  /\bimport\(\s*["']([^"']+)["']\s*\)/,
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

/** The module path from the root go.mod, when one is readable; Go packages resolve under it. */
const goModuleOf = (root: string): string | undefined => {
  try {
    return readFileSync(join(root, "go.mod"), "utf8").match(/^\s*module\s+(\S+)/m)?.[1]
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

export const extractImportSpecifiers = (language: LanguageId, content: string): string[] => {
  if (language === "python") return pythonSpecifiers(content)
  if (language === "go") return goSpecifiers(content)
  if (language !== "typescript") return []
  const specifiers = new Set<string>()
  for (const line of content.split("\n")) {
    for (const pattern of JS_SPECIFIER_PATTERNS) {
      const specifier = line.match(pattern)?.[1]
      if (specifier) specifiers.add(specifier)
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

/** Resolve a specifier to a repo-relative path when it points inside the repo; null for packages. */
export const resolveImport = (fromPath: string, specifier: string, known: ReadonlySet<string>): string | null => {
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
    let content: string
    try {
      content = readFileSync(join(root, file.path), "utf8")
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
