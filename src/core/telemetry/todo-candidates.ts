/**
 * Read-only triage of TODO/FIXME/HACK/XXX marker comments.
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
 */

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

/** Stable slug for a dedupe/id key (lowercase, trim, collapse separators). Local copy: the retired backlog ledger owned the original. */
function normalizeDedupeKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

type TodoMarker = "TODO" | "FIXME" | "HACK" | "XXX"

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

type RejectReason = "excluded-path" | "workstream-label" | "no-payload"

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

/** Whole paths that define the triage task or record append-only workstream history. */
const EXCLUDED_PATHS = new Set([
  "spec.md",
  "spec-workstreams.md",
  "docs/changelog.html",
  "specs/archive/improvement-backlog.json",
  "docs/improvement-backlog.json",
])

/** Path prefixes that contain definitions/runtime bookkeeping rather than source debt. */
const EXCLUDED_PREFIXES = ["docs/audits/", "script/", ".term/", "worktree/", "node_modules/", "dist/"]

/** Lockfiles carry integrity hashes whose base64 payloads can contain marker-shaped tokens. */
const LOCKFILES = new Set(["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml"])

const MARKER = /\b(TODO|FIXME|HACK|XXX)\b/g
const PAYLOAD = /^\s*(?:\/\/|\/\*|\*|<!--|#)?\s*\b(TODO|FIXME|HACK|XXX)\b[:\s-]+(.+)$/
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
    lines.forEach((line, index) => {
      const match = PAYLOAD.exec(line)
      if (!match) return
      const marker = match[1] as TodoMarker
      const payload = (match[2] ?? "").trim()
      const lineNumber = index + 1
      const reject = (reason: RejectReason) => rejected.push({ path: file.path, line: lineNumber, reason })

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
  const raw = execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  const files: ScannedTextFile[] = []
  for (const tracked of raw.split("\0")) {
    if (!tracked) continue
    const path = tracked.replace(/\\/g, "/").replace(/^\.\//, "")
    if (isExcludedPath(path)) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(join(root, tracked))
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
