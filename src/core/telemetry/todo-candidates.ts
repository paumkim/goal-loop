/**
 * Read-only triage of TODO/FIXME/HACK/XXX/BUG/OPTIMIZE marker comments.
 *
 * Two halves, deliberately separated so tests can classify without I/O:
 *   - `classifyTodoCandidates` is pure over already-collected text files.
 *   - `collectTrackedTextFiles` is the only filesystem/git boundary, used by the audit script.
 *
 * The classifier is intentionally conservative. The repo contains many marker-shaped tokens
 * that are not debt: Roman-numeral workstream labels, `mktemp` `.XXXXXX` templates, base64
 * integrity hashes, lockfile bytes and task-definition prose. Those are counted as raw matches
 * ("before") but rejected as candidates ("after"), so the audit can show the reduction without
 * ever treating a definition of the task as an instance of it. "Before" means every raw marker
 * in every supplied file — including excluded paths — counted ahead of any filtering.
 *
 * Raw template-literal and backslash-continued quoted-string content in JS/TS files is rejected
 * the same way (`template-literal` / `quoted-string`): counted in "before", but it is string
 * content destined for other projects (scaffold output this repo seeds), not a comment in this
 * repo, so it is not debt here either. Markers in `${...}` interpolation code are still comments
 * in this repo and stay candidates.
 */

import { execFileSync } from "node:child_process"
import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative, sep } from "node:path"
import { isTemplateLiteralPath, literalLineReasons } from "./todo-literal-scanner.ts"

/** Stable slug for a dedupe/id key (lowercase, trim, collapse separators). Local copy: the retired backlog ledger owned the original. */
function normalizeDedupeKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

/** Debt marker words the triage searches for, in priority order. One list feeds both matchers. */
export const TODO_MARKERS = ["TODO", "FIXME", "HACK", "XXX", "BUG", "OPTIMIZE"] as const
type TodoMarker = (typeof TODO_MARKERS)[number]

export interface ScannedTextFile {
  readonly path: string
  readonly text: string
}

export interface TodoCandidate {
  readonly id: string
  readonly marker: TodoMarker
  readonly path: string
  readonly line: number
  readonly payload: string
}

type RejectReason = "excluded-path" | "workstream-label" | "no-payload" | "template-literal" | "quoted-string"

interface RejectedMarker {
  readonly path: string
  readonly line: number
  readonly reason: RejectReason
}

interface TodoTriageResult {
  /** Raw uppercase word-boundary marker matches before filtering. */
  readonly beforeCount: number
  /** Actionable marker comments after filtering. */
  readonly afterCount: number
  readonly candidates: readonly TodoCandidate[]
  readonly rejected: readonly RejectedMarker[]
}

/**
 * Paths that define the triage task or record append-only workstream history. The two triage
 * scripts carry marker words as prose, not debt; `glossary.md` joins `spec.md` because it is
 * scaffold-seeded by `glossaryTemplate()` and holds standing append-instructions rather than
 * debt, so whole-file exclusion is the accepted tradeoff, exactly as for the scaffold-seeded
 * spec file.
 */
const EXCLUDED_PATHS = new Set([
  "spec.md",
  "glossary.md",
  "spec-workstreams.md",
  "docs/changelog.html",
  "specs/archive/improvement-backlog.json",
  "docs/improvement-backlog.json",
  "script/diag/todo-triage-audit.ts",
  "script/diag/backlog-harvest.ts",
])

/** Path prefixes that contain definitions/runtime bookkeeping rather than source debt. */
const EXCLUDED_PREFIXES = ["docs/audits/", ".goal-loop/", ".term/", "worktree/", "node_modules/", "dist/"]

/** Lockfiles carry integrity hashes whose base64 payloads can contain marker-shaped tokens. */
const LOCKFILES = new Set(["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml"])

const MARKER = new RegExp(`\\b(${TODO_MARKERS.join("|")})\\b`, "g")
const PAYLOAD = new RegExp(`^\\s*(?://|/\\*|\\*|<!--|#)?\\s*\\b(${TODO_MARKERS.join("|")})\\b[:\\s-]+(.+)$`)
const ROMAN_LABEL = /^[IVXLCDM\s.,;:()/-]+$/i
const LONG_HASH = /^[A-Za-z0-9+/=_-]{40,}$/

function isExcludedPath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase()
  const base = normalized.slice(normalized.lastIndexOf("/") + 1)
  return (
    EXCLUDED_PATHS.has(normalized) ||
    EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix)) ||
    LOCKFILES.has(base)
  )
}

/**
 * False only when `path` resolves to a target outside `root`. A missing or unresolvable path
 * returns true so the read still reports it (a deleted tracked file is an anomaly, not a skip);
 * a tracked symlink to a host secret resolves outside and is refused.
 */
function resolvesInsideRoot(root: string, path: string): boolean {
  let target: string
  try {
    target = realpathSync(path)
  } catch {
    return true
  }
  try {
    const rel = relative(realpathSync(root), target)
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  } catch {
    return false
  }
}

/**
 * Pure classification over collected text. Counts every word-boundary marker match in every
 * supplied file as `beforeCount`, ahead of the path exclusion; only lines with a usable payload
 * in a tracked source/config/doc file become candidates. Rejected matches are returned with a
 * reason so the audit can explain the delta.
 */
export function classifyTodoCandidates(files: readonly ScannedTextFile[]): TodoTriageResult {
  const candidates: TodoCandidate[] = []
  const rejected: RejectedMarker[] = []
  let beforeCount = 0

  for (const file of files) {
    const lines = file.text.split(/\r?\n/)
    // Count raw markers before the exclusion filter: `beforeCount` describes what was collected,
    // not what survived. Counting here keeps excluded paths out of the candidate list only.
    for (const line of lines) {
      const matches = line.match(MARKER)
      if (matches) beforeCount += matches.length
    }
    if (isExcludedPath(file.path)) continue
    const literalReasons = isTemplateLiteralPath(file.path) ? literalLineReasons(file.text) : new Map<number, RejectReason>()
    lines.forEach((line, index) => {
      const match = PAYLOAD.exec(line)
      if (!match) return
      const marker = match[1] as TodoMarker
      const payload = (match[2] ?? "").trim()
      const lineNumber = index + 1
      const reject = (reason: RejectReason) => rejected.push({ path: file.path, line: lineNumber, reason })

      // Raw literal content is string data for another project, not a comment here.
      const literalReason = literalReasons.get(lineNumber)
      if (literalReason) {
        reject(literalReason)
        return
      }
      // Workstream labels are Roman numerals, often on a line that names a workstream. They
      // are history, not work to do.
      if (/\bworkstreams?\b/i.test(line) || ROMAN_LABEL.test(payload)) {
        reject("workstream-label")
        return
      }
      // A one-word label or a hash is not an actionable task.
      if (payload.length < 8 || payload.split(/\s+/).length < 2 || LONG_HASH.test(payload)) {
        reject("no-payload")
        return
      }
      candidates.push({
        id: `todo-${normalizeDedupeKey(file.path)}-${lineNumber}`,
        marker,
        path: file.path,
        line: lineNumber,
        payload,
      })
    })
  }

  return { beforeCount, afterCount: candidates.length, candidates, rejected }
}

/**
 * Collect tracked, text-shaped files from a git working tree. Binary files (NUL bytes) and
 * unreadable paths are skipped. Marker-shaped paths such as `mktemp` templates are handled by
 * the classifier, not here, so the audit keeps an honest before-count.
 *
 * A skipped unreadable tracked file surfaces through `onError` first, wrapped with its tracked
 * path (a bare fs error need not name the file): silently, an unreadable or deleted tracked file
 * reads as "no markers", so the audit and backlog harvest undercount with no trace. Unlike a
 * journal/config read, there is no silent
 * missing case here — every path came from `git ls-files`, so a missing one is a worktree anomaly
 * worth reporting. A throwing `onError` hook is fenced off, mirroring the store's error hook.
 */
export function collectTrackedTextFiles(
  root: string,
  onError?: (error: unknown) => void,
): readonly ScannedTextFile[] {
  // Outside a git checkout the listing dies with a raw fatal (inherited stderr, then
  // again inside the thrown message); name the failed step instead. stdio is piped
  // so the child's stderr cannot leak either — callers render this as one line.
  let raw: string
  try {
    raw = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch {
    throw new Error("git ls-files failed")
  }
  const files: ScannedTextFile[] = []
  for (const tracked of raw.split("\0")) {
    if (!tracked) continue
    const path = tracked.replace(/\\/g, "/").replace(/^\.\//, "")
    if (isExcludedPath(path)) continue
    const full = join(root, tracked)
    // A tracked path can be a symlink out of the repository (a host secret, /etc): its target is
    // not project source, so it is never read. In-root links still resolve and are scanned.
    if (!resolvesInsideRoot(root, full)) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(full)
    } catch (error) {
      try {
        onError?.(
          new Error(
            `failed to read tracked file ${path}: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          ),
        )
      } catch {
        // A throwing error hook must not break the collect.
      }
      continue
    }
    if (bytes.includes(0)) continue
    files.push({ path, text: bytes.toString("utf8") })
  }
  return files
}

/** Convenience for the audit script: collect then classify. */
export function triageTrackedFiles(
  root: string,
  onError?: (error: unknown) => void,
): TodoTriageResult {
  return classifyTodoCandidates(collectTrackedTextFiles(root, onError))
}
