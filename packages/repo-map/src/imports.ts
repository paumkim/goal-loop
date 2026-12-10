/** Import extraction and a repo-local import graph, used to expand the selection around a change. */
import { readFileSync } from "node:fs"
import { join, posix } from "node:path"
import { aliasCandidateBases, loadTsconfigAliases } from "./tsconfig-paths.ts"
import type { LanguageId, RepoFile } from "./types.ts"

/** Files above this size are usually generated or vendored; their imports rarely matter for selection. */
const MAX_IMPORT_FILE_BYTES = 512 * 1024

const RESOLVE_SUFFIXES = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs"] as const

const JS_SPECIFIER_PATTERNS: readonly RegExp[] = [
  /^\s*import\s+(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/,
  /^\s*export\s+[^'"]*?\sfrom\s+["']([^"']+)["']/,
  /\brequire\(\s*["']([^"']+)["']\s*\)/,
  /\bimport\(\s*["']([^"']+)["']\s*\)/,
]

const pythonSpecifiers = (content: string): string[] => {
  const specifiers = new Set<string>()
  for (const line of content.split("\n")) {
    const from = line.match(/^\s*from\s+([A-Za-z_][\w.]*)\s+import\b/)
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

export const extractImportSpecifiers = (language: LanguageId, content: string): string[] => {
  if (language === "python") return pythonSpecifiers(content)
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

/** Resolve a specifier to a repo-relative path when it points inside the repo; null for packages. */
export const resolveImport = (fromPath: string, specifier: string, known: ReadonlySet<string>): string | null => {
  if (specifier.startsWith(".")) {
    const base = posix.normalize(posix.join(posix.dirname(fromPath), specifier))
    const candidates = [
      base,
      ...RESOLVE_SUFFIXES.map((suffix) => `${base}${suffix}`),
      ...RESOLVE_SUFFIXES.map((suffix) => `${base}/index${suffix}`),
    ]
    return candidates.find((candidate) => known.has(candidate)) ?? null
  }
  if (!specifier.includes("/") && !specifier.includes(".")) return null
  // Path-like or dotted specifier (a Python module, or an unresolved alias): try it from the repo root.
  const base = specifier.replaceAll(".", "/")
  const candidates = [`${base}.py`, `${base}/__init__.py`, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`]
  return candidates.find((candidate) => known.has(candidate)) ?? null
}

const resolveAliasBase = (base: string, known: ReadonlySet<string>): string | null => {
  const candidates = [
    base,
    ...RESOLVE_SUFFIXES.map((suffix) => `${base}${suffix}`),
    ...RESOLVE_SUFFIXES.map((suffix) => `${base}/index${suffix}`),
  ]
  return candidates.find((candidate) => known.has(candidate)) ?? null
}

/** path -> sorted repo-relative dependencies. Reads only supported, non-huge files. */
export const buildImportGraph = (root: string, files: readonly RepoFile[]): Map<string, readonly string[]> => {
  const known = new Set(files.map((file) => file.path))
  const aliases = loadTsconfigAliases(root)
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
    }
    graph.set(file.path, [...dependencies].sort())
  }
  return graph
}
