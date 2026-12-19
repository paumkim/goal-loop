import { spawnSync } from "node:child_process"
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs"
import type { Stats } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

/** OpenCode's direct-file scratch root; the existing OS-temp scratch step is separate. */
export const OPENCODE_TMP_ROOT = "/tmp/opencode"
/** A file must be strictly older than this cutoff; exactly 12 hours old is kept. */
export const OPENCODE_TMP_PRUNE_MAX_AGE_MS = 12 * 60 * 60 * 1000

const LSOF_TIMEOUT_MS = 5000
const LSOF_MAX_BUFFER = 4 * 1024 * 1024

export type OpencodeTmpOpenFiles = (root: string) => ReadonlySet<string>

export interface OpencodeTmpPruneOptions {
  readonly root?: string
  readonly nowMs?: number
  readonly apply?: boolean
  /** Test seam for the open-file check; production uses the bounded lsof probe. */
  readonly openFilePaths?: OpencodeTmpOpenFiles
  /** Test seam for ownership checks; production uses process.getuid(). */
  readonly uid?: number
}

export type OpencodeTmpPruneOutcome =
  | { readonly status: "ok"; readonly reason: string }
  | { readonly status: "skipped"; readonly reason: string }
  | { readonly status: "pending"; readonly files: readonly string[] }
  | { readonly status: "fixed"; readonly files: readonly string[] }

interface Candidate {
  readonly path: string
  readonly dev: number
  readonly ino: number
  readonly mtimeMs: number
  readonly size: number
  readonly uid: number
}

interface CandidatePlan {
  readonly root: string
  readonly openPaths: ReadonlySet<string>
  readonly candidates: readonly Candidate[]
}

const currentUid = (): number | undefined => (typeof process.getuid === "function" ? process.getuid() : undefined)
const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const pathWithinRoot = (path: string, root: string): boolean => path === root || path.startsWith(root === "/" ? "/" : `${root}/`)
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** Resolve only a real, current-user directory; a symlink anywhere in the root path is unsafe. */
function checkedRoot(root: string, uid: number): string {
  if (!isAbsolute(root)) throw new Error(`unsafe root (not absolute): ${root}`)
  let stat: Stats
  try {
    stat = lstatSync(root)
  } catch (error) {
    if (provesAbsence(error)) throw new Error(`root is missing: ${root}`)
    throw new Error(`root cannot be inspected: ${errorMessage(error)}`)
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`unsafe root (not a real directory): ${root}`)
  if (stat.uid !== uid) throw new Error(`unsafe root (owned by another user): ${root}`)
  let canonical: string
  try {
    canonical = realpathSync(root)
  } catch (error) {
    throw new Error(`root cannot be resolved: ${errorMessage(error)}`)
  }
  if (canonical !== resolve(root)) throw new Error(`unsafe root (path contains a symlink): ${root}`)
  return canonical
}

/**
 * -V makes lsof's expected "not open" search misses visible. Accept status 1 only
 * with those diagnostics and no warnings; every other uncertain result fails closed.
 * lsof always selects process IDs as well as names.
 */
export function readOpencodeTmpOpenFiles(root: string): ReadonlySet<string> {
  const probe = spawnSync("lsof", ["-nP", "-F", "n", "-V", "+D", root], {
    encoding: "utf8",
    timeout: LSOF_TIMEOUT_MS,
    maxBuffer: LSOF_MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const stdout = typeof probe.stdout === "string" ? probe.stdout : ""
  const stderr = typeof probe.stderr === "string" ? probe.stderr : ""
  if (probe.error) throw new Error(`lsof failed: ${probe.error.message}`)
  if ((probe.status !== 0 && probe.status !== 1) || stderr !== "") {
    throw new Error(`lsof returned an uncertain open-file status: ${stderr.trim() || `exit ${String(probe.status)}`}`)
  }
  const lines = stdout.split("\n")
  if (lines.at(-1) === "") lines.pop()
  const expectedDiagnostic = "lsof: no file use located: "
  const diagnostics = lines.filter((line) => line.startsWith("lsof:"))
  if (diagnostics.some((line) => !line.startsWith(expectedDiagnostic)) || (probe.status === 1 && diagnostics.length === 0)) {
    throw new Error("lsof returned an uncertain open-file status")
  }
  const paths = new Set<string>()
  const rootPath = resolve(root)
  for (const line of lines) {
    if (line.startsWith(expectedDiagnostic)) {
      const path = line.slice(expectedDiagnostic.length)
      if (!isAbsolute(path) || !pathWithinRoot(resolve(path), rootPath)) throw new Error("lsof returned an invalid search diagnostic")
      continue
    }
    if (/^p\d+$/.test(line)) continue
    if (!line.startsWith("n") || line.length < 2) throw new Error("lsof returned malformed open-file output")
    const path = line.slice(1)
    if (!isAbsolute(path) || !pathWithinRoot(resolve(path), rootPath)) throw new Error("lsof returned an open-file path outside the root")
    paths.add(resolve(path))
  }
  return paths
}

function openPathsFrom(check: OpencodeTmpOpenFiles, root: string): ReadonlySet<string> {
  try {
    const paths = new Set<string>()
    for (const path of check(root)) {
      if (!isAbsolute(path) || !pathWithinRoot(resolve(path), resolve(root))) throw new Error("open-file path is outside the root")
      paths.add(resolve(path))
    }
    return paths
  } catch (error) {
    throw new Error(`open-file status unavailable: ${errorMessage(error)}`)
  }
}

function candidateOf(path: string, stat: Stats): Candidate {
  return { path, dev: stat.dev, ino: stat.ino, mtimeMs: stat.mtimeMs, size: stat.size, uid: stat.uid }
}

function sameCandidate(left: Candidate, right: Candidate): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.mtimeMs === right.mtimeMs && left.size === right.size && left.uid === right.uid
}

/** Scan only immediate entries, and require a fresh open-file result before inspecting them. */
function planCandidates(root: string, nowMs: number, check: OpencodeTmpOpenFiles, uid: number | undefined): CandidatePlan {
  if (uid === undefined) throw new Error("current user cannot be determined")
  const safeRoot = checkedRoot(root, uid)
  const openPaths = openPathsFrom(check, safeRoot)
  const cutoff = nowMs - OPENCODE_TMP_PRUNE_MAX_AGE_MS
  const candidates: Candidate[] = []
  for (const name of readdirSync(safeRoot)) {
    const path = join(safeRoot, name)
    let stat: Stats
    try {
      stat = lstatSync(path)
    } catch (error) {
      if (provesAbsence(error)) continue
      throw error
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.uid !== uid) continue
    if (stat.mtimeMs >= cutoff || openPaths.has(path)) continue
    candidates.push(candidateOf(path, stat))
  }
  // Dry-run and apply expose this order, so use code units rather than locale collation.
  candidates.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return { root: safeRoot, openPaths, candidates }
}

/**
 * Plan stale direct regular files. The open-file check is part of planning: callers cannot
 * accidentally turn an unknown lsof result into permission to delete.
 */
export function planOpencodeTmpPrune(
  root: string,
  nowMs: number,
  check: OpencodeTmpOpenFiles = readOpencodeTmpOpenFiles,
  uid: number | undefined = currentUid(),
): string[] {
  return planCandidates(root, nowMs, check, uid).candidates.map((candidate) => candidate.path)
}

/** Dry-run reports the safe plan; apply re-checks both open files and file identity before unlinking. */
export function runOpencodeTmpPrune(options: OpencodeTmpPruneOptions = {}): OpencodeTmpPruneOutcome {
  const root = options.root ?? OPENCODE_TMP_ROOT
  const nowMs = options.nowMs ?? Date.now()
  const check = options.openFilePaths ?? readOpencodeTmpOpenFiles
  const uid = options.uid ?? currentUid()
  if (uid === undefined) return { status: "skipped", reason: "current user cannot be determined" }

  let initial: CandidatePlan
  try {
    initial = planCandidates(root, nowMs, check, uid)
  } catch (error) {
    return { status: "skipped", reason: errorMessage(error) }
  }
  if (initial.candidates.length === 0) return { status: "ok", reason: "no direct regular files strictly past 12 hours" }
  if (!options.apply) return { status: "pending", files: initial.candidates.map((candidate) => candidate.path) }

  let rechecked: CandidatePlan
  try {
    rechecked = planCandidates(initial.root, nowMs, check, uid)
  } catch (error) {
    return { status: "skipped", reason: errorMessage(error) }
  }
  const currentByPath = new Map(rechecked.candidates.map((candidate) => [candidate.path, candidate] as const))
  const removed: string[] = []
  for (const candidate of initial.candidates) {
    const current = currentByPath.get(candidate.path)
    if (current === undefined || !sameCandidate(candidate, current) || rechecked.openPaths.has(candidate.path)) continue
    try {
      const stat = lstatSync(candidate.path)
      if (stat.isSymbolicLink() || !stat.isFile() || stat.uid !== uid) continue
      if (!sameCandidate(candidate, candidateOf(candidate.path, stat))) continue
      rmSync(candidate.path)
      removed.push(candidate.path)
    } catch (error) {
      if (provesAbsence(error)) continue
      throw error
    }
  }
  if (removed.length === 0) return { status: "ok", reason: "planned files changed or became open before apply" }
  return { status: "fixed", files: removed }
}
