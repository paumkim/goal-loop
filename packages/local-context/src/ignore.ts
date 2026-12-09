/**
 * Ignore rules for the file watcher. Built-in defaults skip VCS internals, dependencies,
 * build outputs, caches, generated files, noisy internals and sensitive files.
 * `.local-contextignore` at a watched root adds gitignore-lite patterns (segment match,
 * `*.ext`, `name/`, `/prefix`, `#` comments). Sensitive file names are never watched.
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

export interface IgnoreRules {
  readonly segments: ReadonlySet<string>
  readonly globs: readonly RegExp[]
  readonly prefixes: readonly string[] // root-relative, `/`-separated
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
  const segments = new Set(DEFAULT_IGNORE_SEGMENTS.map((s) => s.toLowerCase()))
  const globs = [...DEFAULT_IGNORE_RES]
  const prefixes: string[] = []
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
    const negated = line.startsWith("!")
    if (negated) continue // negation unsupported; defaults stay in force
    const pattern = line.replace(/^\.\//, "")
    if (pattern.endsWith("/")) {
      // A directory pattern. A bare name is a segment match anywhere; one carrying a path
      // (or a leading slash) is a root-relative prefix, exactly like the non-slash forms
      // below. Folding it into `segments` made `deep/dir/` match nothing (segments compare
      // one path component) and `/rootonly/` match at any depth (the anchor was dropped).
      const dir = pattern.replace(/\/+$/, "")
      if (dir === "") continue
      if (dir.startsWith("/")) prefixes.push(dir.slice(1))
      else if (dir.includes("/")) prefixes.push(dir)
      else segments.add(dir.toLowerCase())
    } else if (pattern.startsWith("/")) {
      prefixes.push(pattern.slice(1).replace(/\/$/, ""))
    } else if (pattern.includes("/")) {
      prefixes.push(pattern.replace(/\/$/, ""))
    } else if (pattern.includes("*")) {
      globs.push(globToRegExp(pattern))
    } else {
      segments.add(pattern.toLowerCase())
    }
  }
  return { segments, globs, prefixes }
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
  for (const segment of segments) {
    if (rules.segments.has(segment.toLowerCase())) return true
  }
  const name = basename(normalized)
  if (rules.globs.some((re) => re.test(name))) return true
  if (rules.prefixes.some((prefix) => rel === prefix || rel.startsWith(prefix + "/"))) return true
  return false
}
