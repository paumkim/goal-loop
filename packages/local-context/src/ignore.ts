/**
 * Ignore rules for the file watcher. Built-in defaults skip VCS internals, dependencies,
 * build outputs, caches, generated files, noisy internals and sensitive files.
 * `.local-contextignore` at a watched root adds gitignore-lite patterns (segment match,
 * `*.ext`, `name/`, `/prefix`, `#` comments). A `!pattern` re-includes a path an earlier
 * custom pattern excluded (last matching custom pattern wins); built-in defaults always
 * apply, so `!` can never un-ignore a sensitive file. Sensitive file names are never watched.
 */
import { readFileSync } from "node:fs"
import { basename, join, sep } from "node:path"
import { IGNORE_FILE_NAME } from "./paths.ts"

/** Path segments that are always ignored anywhere in a path. */
export const DEFAULT_IGNORE_SEGMENTS: readonly string[] = [
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "target",
  "dist",
  "build",
  "out",
  ".output",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".cache",
  "cache",
  ".turbo",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".parcel-cache",
  ".vite",
  ".gradle",
  ".dart_tool",
  ".terraform",
  ".venv",
  "venv",
  "vendor",
  ".vscode",
  ".idea",
  ".kiro",
  ".goal-loop",
  ".term",
  "worktree",
  "worktrees",
  "coverage",
  ".nyc_output",
  ".DS_Store",
  "generated",
  "__generated__",
  ".generated",
]

/** Basename globs always ignored (noise + generated + sensitive). `*` matches any run. */
export const DEFAULT_IGNORE_GLOBS: readonly string[] = [
  "*.lock",
  "*.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.tsbuildinfo",
  "*.log",
  "*.tmp",
  "*.temp",
  "*.swp",
  "*.swo",
  "*~",
  ".#*",
  "#*#",
  ".DS_Store",
  // generated markers
  "*.generated.*",
  "*.gen.ts",
  "*.gen.go",
  "*.pb.go",
  "*_pb2.py",
  "*.pb.cc",
  "*.pb.h",
  // sensitive files: never even record their existence
  ".env",
  ".env.*",
  "*.env",
  ".envrc",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".gitconfig",
  "id_rsa*",
  "id_ed25519*",
  "id_ecdsa*",
  "id_dsa*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.kdbx",
  "*.keystore",
  "*.jks",
  "*.secret",
  "secrets.*",
  ".secrets",
  "credentials",
  "credentials.json",
]

const globToRegExp = (glob: string): RegExp => {
  const source = glob.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")
  return new RegExp(`^${source}$`, "i")
}

const DEFAULT_IGNORE_RES: readonly RegExp[] = DEFAULT_IGNORE_GLOBS.map(globToRegExp)

const DEFAULT_IGNORE_SEGMENT_SET: ReadonlySet<string> = new Set(DEFAULT_IGNORE_SEGMENTS.map((s) => s.toLowerCase()))

/**
 * One pattern from `.local-contextignore`, in file order. `segment` matches any single
 * path component, `glob` matches the basename, `prefix` matches a root-relative path.
 * A negated entry (`!pattern`) re-includes what an earlier custom entry excluded.
 */
export type CustomIgnoreEntry =
  | { readonly negated: boolean; readonly kind: "segment"; readonly value: string }
  | { readonly negated: boolean; readonly kind: "glob"; readonly value: RegExp }
  | { readonly negated: boolean; readonly kind: "prefix"; readonly value: string }

export interface IgnoreRules {
  readonly segments: ReadonlySet<string>
  readonly globs: readonly RegExp[]
  readonly prefixes: readonly string[] // root-relative, `/`-separated
  /**
   * Custom entries in file order, negations included; built-ins are not listed here and
   * cannot be negated. Absent only on hand-built rules, which keep the legacy
   * segments/globs/prefixes evaluation.
   */
  readonly custom?: readonly CustomIgnoreEntry[]
}

/**
 * Load `.local-contextignore` at a watched root; missing file means defaults only.
 * A missing file is the ordinary case and stays silent; any other read failure also
 * falls back to defaults, but surfaces through `onError` first. Without that trace an
 * unreadable ignore file reads as "no custom rules": the user's exclusions silently
 * vanish and files they asked to skip are captured. A throwing `onError` hook is
 * fenced off, mirroring `loadConfig`.
 */
export function loadIgnoreRules(root: string, onError?: (error: unknown) => void): IgnoreRules {
  const reportLoadError = (error: unknown): void => {
    try {
      onError?.(error)
    } catch {
      // A throwing error hook must not break the ignore load.
    }
  }
  const segments = new Set(DEFAULT_IGNORE_SEGMENT_SET)
  const globs = [...DEFAULT_IGNORE_RES]
  const prefixes: string[] = []
  const custom: CustomIgnoreEntry[] = []
  let text = ""
  try {
    text = readFileSync(join(root, IGNORE_FILE_NAME), "utf8")
  } catch (error) {
    // No custom ignore file; built-in defaults still apply.
    const code = (error as { code?: unknown } | null)?.code
    if (code !== "ENOENT" && code !== "ENOTDIR") reportLoadError(error)
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === "" || line.startsWith("#")) continue
    // `!` re-includes a path an earlier custom pattern excluded. Negations are recorded
    // below but never folded into the positive sets, and built-in defaults are checked
    // before custom entries in `isIgnoredPath`, so `!.env` cannot un-ignore a secret.
    const negated = line.startsWith("!")
    const pattern = (negated ? line.slice(1).trimStart() : line).replace(/^\.\//, "")
    if (pattern === "") continue
    let entry: CustomIgnoreEntry
    if (pattern.endsWith("/")) {
      // A directory pattern. A bare name is a segment match anywhere; one carrying a path
      // (or a leading slash) is a root-relative prefix, exactly like the non-slash forms
      // below. Folding it into `segments` made `deep/dir/` match nothing (segments compare
      // one path component) and `/rootonly/` match at any depth (the anchor was dropped).
      const dir = pattern.replace(/\/+$/, "")
      if (dir === "") continue
      if (dir.startsWith("/")) entry = { negated, kind: "prefix", value: dir.slice(1) }
      else if (dir.includes("/")) entry = { negated, kind: "prefix", value: dir }
      else entry = { negated, kind: "segment", value: dir.toLowerCase() }
    } else if (pattern.startsWith("/")) {
      entry = { negated, kind: "prefix", value: pattern.slice(1).replace(/\/$/, "") }
    } else if (pattern.includes("/")) {
      entry = { negated, kind: "prefix", value: pattern.replace(/\/$/, "") }
    } else if (pattern.includes("*")) {
      entry = { negated, kind: "glob", value: globToRegExp(pattern) }
    } else {
      entry = { negated, kind: "segment", value: pattern.toLowerCase() }
    }
    custom.push(entry)
    if (entry.negated) continue
    if (entry.kind === "segment") segments.add(entry.value)
    else if (entry.kind === "glob") globs.push(entry.value)
    else prefixes.push(entry.value)
  }
  return { segments, globs, prefixes, custom }
}

const customEntryMatches = (entry: CustomIgnoreEntry, pathSegments: readonly string[], name: string, rel: string): boolean => {
  if (entry.kind === "segment") return pathSegments.some((segment) => segment.toLowerCase() === entry.value)
  if (entry.kind === "glob") return entry.value.test(name)
  return rel === entry.value || rel.startsWith(entry.value + "/")
}

const normalize = (path: string): string => path.split(sep).join("/")

/** True when an absolute or root-relative path must not produce events. */
export function isIgnoredPath(absPath: string, root: string, rules: IgnoreRules): boolean {
  const normalized = normalize(absPath)
  const normalizedRoot = normalize(root).replace(/\/$/, "")
  // Rules describe the watched tree, so they are matched on the path relative to the root: a
  // project that lives under ~/build, ~/cache or a worktree/ directory must not be ignored
  // whole. A path outside the root keeps the full-path fallback it always had.
  const rel =
    normalized === normalizedRoot
      ? ""
      : normalized.startsWith(normalizedRoot + "/")
        ? normalized.slice(normalizedRoot.length + 1)
        : normalized.replace(/^\//, "")
  const segments = rel.split("/")
  const name = basename(normalized)
  if (rules.custom) {
    // Built-in defaults always apply: a custom `!` can undo an earlier custom pattern,
    // never a built-in — otherwise a project's ignore file could un-ignore `.env`/keys.
    if (segments.some((segment) => DEFAULT_IGNORE_SEGMENT_SET.has(segment.toLowerCase()))) return true
    if (DEFAULT_IGNORE_RES.some((re) => re.test(name))) return true
    let ignored = false
    for (const entry of rules.custom) {
      if (customEntryMatches(entry, segments, name, rel)) ignored = !entry.negated
    }
    return ignored
  }
  for (const segment of segments) {
    if (rules.segments.has(segment.toLowerCase())) return true
  }
  if (rules.globs.some((re) => re.test(name))) return true
  if (rules.prefixes.some((prefix) => rel === prefix || rel.startsWith(prefix + "/"))) return true
  return false
}
