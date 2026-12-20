import { execFileSync } from "node:child_process"

type GitRun = (args: string[]) => string | undefined

interface CollectChangedPathsOptions {
  /** How to report untracked files in porcelain. "all" lists each file individually. Default "normal" (git default). */
  readonly untrackedFiles?: "normal" | "all"
  /** Integration base refs to diff against, in preference order. */
  readonly baseRefs?: readonly string[]
  /** Explicit diff base (e.g. a CI push range); takes precedence over the integration merge-base. */
  readonly base?: string
  /**
   * Traces failures of the substantive reads (`status`, `diff`) before they fold to "no changes".
   * Merge-base probing of absent refs stays silent: a routine miss is not a failure.
   */
  readonly onError?: (error: unknown) => void
}

/** Integration refs consulted (in order) to find the merge-base for committed changes. */
const DEFAULT_INTEGRATION_BASE_REFS = ["dev", "origin/dev", "main", "origin/main"] as const

/**
 * Create a git command runner bound to `cwd`.
 * Returns stdout with the trailing newline stripped, or `undefined` on error.
 * Preserves leading whitespace (porcelain status uses significant leading space).
 * A failure surfaces through `onError` first when one is given, because folding a broken
 * git (not a repository, missing binary, dubious ownership) straight to `undefined` reads
 * downstream as "no changes". A throwing hook is fenced off, mirroring the store's hook.
 */
export function createGitRun(cwd: string, onError?: (error: unknown) => void): GitRun {
  return (args) => {
    try {
      return execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).replace(/\n$/, "")
    } catch (error) {
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break the runner.
      }
      return undefined
    }
  }
}

/**
 * Decode a git C-style quoted path (the default `core.quotePath` rendering) into a real path.
 * Unquoted paths are returned unchanged. Escapes: `\"`, `\\`, `\a\b\f\n\r\t\v`, and octal byte runs
 * (up to three digits) which are decoded as UTF-8. An unknown escape keeps its backslash.
 */
function decodeGitPath(path: string): string {
  if (path.length < 2 || path[0] !== '"' || path[path.length - 1] !== '"') return path
  const inner = path.slice(1, -1)
  const simple: Record<string, string> = {
    a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", '"': '"',
  }
  let out = ""
  let octal: number[] = []
  const flushOctal = () => {
    if (octal.length) {
      out += Buffer.from(octal).toString("utf8")
      octal = []
    }
  }
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (ch !== "\\") {
      flushOctal()
      out += ch
      continue
    }
    const next = inner[++i]
    if (next === undefined) {
      flushOctal()
      out += "\\"
      break
    }
    if (next in simple) {
      flushOctal()
      out += simple[next]!
      continue
    }
    if (/[0-7]/.test(next)) {
      let digits = next
      while (digits.length < 3 && i + 1 < inner.length && /[0-7]/.test(inner[i + 1]!)) digits += inner[++i]
      octal.push(parseInt(digits, 8))
      continue
    }
    flushOctal()
    out += `\\${next}`
  }
  flushOctal()
  return out
}

/** Rename/copy status chars in porcelain v1 (`XY`), in either the index or worktree column. */
function isRenameOrCopy(status: string): boolean {
  return status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C"
}

/** Index of the first " -> " outside a C-style quoted path, or -1. */
function renameSeparator(body: string): number {
  let quoted = false
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (ch === '"') {
      let backslashes = 0
      for (let j = i - 1; j >= 0 && body[j] === "\\"; j--) backslashes++
      // An even number of preceding backslashes means the quote is a delimiter, not an escape.
      if (backslashes % 2 === 0) quoted = !quoted
      continue
    }
    if (!quoted && body.startsWith(" -> ", i)) return i
  }
  return -1
}

/**
 * Stable, de-duplicated list of changed paths (repo-root relative, POSIX) parsed from git output lines.
 * `format` names the producer: porcelain lines carry significant "XY " status chars, while
 * `git diff --name-only` lines are bare paths and must never be read as porcelain.
 */
export function pathsOf(lines: readonly string[], format: "porcelain" | "name-only" = "porcelain"): string[] {
  const out = new Set<string>()
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "")
    if (!line.trim()) continue
    // porcelain "XY path" or "XY orig -> path" (leading status chars are significant)
    if (format === "porcelain" && /^.. /.test(line)) {
      const body = line.slice(3)
      // Only renames/copies use the "orig -> dest" rendering; split on the first separator outside
      // quotes so a quoted path that itself contains " -> " survives intact. Every other status line
      // keeps its full path.
      if (isRenameOrCopy(line.slice(0, 2))) {
        const sep = renameSeparator(body)
        if (sep !== -1) {
          out.add(decodeGitPath(body.slice(sep + 4).trim()))
          continue
        }
      }
      out.add(decodeGitPath(body.trim()))
      continue
    }
    out.add(decodeGitPath(line.trim()))
  }
  return [...out].sort()
}

/** Resolve the merge-base of HEAD with the first matching integration ref. */
export function resolveIntegrationBase(
  run: GitRun,
  refs: readonly string[] = DEFAULT_INTEGRATION_BASE_REFS,
): string | undefined {
  for (const ref of refs) {
    // A revision is data, never a git option.
    if (ref.startsWith("-")) throw new Error(`invalid integration base ref: ${ref}`)
    const mb = run(["merge-base", "HEAD", ref])
    if (mb?.trim()) return mb.trim()
  }
  return undefined
}

/**
 * Collect changed paths in a git working directory.
 * Union of working-tree/index changes (`git status --porcelain`) and commits on HEAD
 * not reachable from the merge-base with an integration ref.
 */
export function collectChangedPaths(cwd = process.cwd(), options: CollectChangedPathsOptions = {}): string[] {
  const git = createGitRun(cwd)
  // Only the substantive reads are traced: status is the working-tree/index union every
  // caller relies on, and a failed diff against a resolved base loses committed changes.
  // The merge-base probes below miss routinely for absent refs and must stay silent.
  const traced = options.onError ? createGitRun(cwd, options.onError) : git
  const paths: string[] = []
  // Keep rename sources visible: a source-to-doc rename must not hide the shipped path from the gate.
  const statusArgs = ["status", "--porcelain", "--no-renames"]
  if (options.untrackedFiles === "all") statusArgs.push("--untracked-files=all")
  const porcelain = traced(statusArgs)
  if (porcelain) paths.push(...pathsOf(porcelain.split("\n"), "porcelain"))
  const base = options.base ?? resolveIntegrationBase(git, options.baseRefs ?? DEFAULT_INTEGRATION_BASE_REFS)
  // Explicit CI bases cross the same argv boundary as integration refs.
  if (base?.startsWith("-")) throw new Error(`invalid change-set base: ${base}`)
  if (base) {
    const committed = traced(["diff", "--name-only", "--no-renames", "--diff-filter=ACMRD", `${base}..HEAD`])
    // An explicit base that git cannot resolve must not silently turn the gate into a no-op.
    if (committed === undefined && options.base) throw new Error(`invalid change-set base: ${base}`)
    if (committed?.trim()) paths.push(...pathsOf(committed.split("\n"), "name-only"))
  }
  return [...new Set(paths)].sort()
}
