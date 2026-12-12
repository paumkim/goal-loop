/**
 * Repository inspection for the commit rule.
 *
 * The goal loop tells the agent to commit finished work before the goal counts as met, so the work survives
 * outside the working tree. The rule only means something inside a git repository, and the plugin cannot run git
 * commands, so it reads the repository's own files: `.git` for the repository, `HEAD` for the checked out branch,
 * `refs/heads` and `packed-refs` for the branches that exist.
 *
 * Everything here is best effort. A file whose contents cannot be read is treated as absent, because a repository the
 * plugin cannot inspect is a repository it must not make promises about. Presence is different: a path that cannot
 * be statted (ELOOP, EACCES) is unknown, never proved absent — `existsSync` conflates the two — so an unknown
 * `.git`, marker, or ref counts as present rather than anchoring in a parent repository, downgrading coordinator
 * mode to direct commits, or re-creating a branch that may already exist.
 */
import { readFileSync, statSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import type { CommitPolicy, CommitRequest } from "../foundation/types.ts"
import { isWindowsDrivePathOnPosix } from "./wire.ts"

/** Only ENOENT/ENOTDIR prove a path absent; ELOOP/EACCES/EMFILE leave its presence unknown. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

/** Detection probe: true when present or presence-unknown; false only when absence is proved. */
const presentOrUnknown = (path: string): boolean => {
  try {
    statSync(path)
    return true
  } catch (error) {
    return !provesAbsence(error)
  }
}

export interface Repository {
  /** The directory that holds the repository. */
  readonly root: string
  /** The directory that holds the git metadata. */
  readonly gitDir: string
}

/** Walks up from `start` until it finds the directory that owns a repository. */
export function findRepository(start: string): Repository | undefined {
  let dir = resolve(start)
  for (;;) {
    const found = repositoryAt(dir)
    if (found) return found
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * The checkout that owns coordinator state, matching the coordinator CLI's `find_main_root`.
 *
 * A linked worktree's `.git` pointer resolves to `<main>/.git/worktrees/<name>`, and that directory's
 * `commondir` points back to `<main>/.git`. The CLI reads and writes `.goal-loop/coordinator/state.json`
 * at the main checkout; the worktree's own copy is only a committed snapshot. A plugin that anchors at
 * `findRepository(...).root` while a session sits in a worktree reads a state file that never sees
 * submitted leases, so a parked worker is never woken for its merge turn. Best effort: a repository
 * without a `commondir` is an ordinary checkout and already resolves to the right root.
 */
export function coordinatorRoot(repository: Repository): string {
  // Read commondir directly rather than existsSync-gating it: ENOENT is the ordinary
  // checkout, while a presence-unknown commondir must not be mistaken for one that
  // proved there is no main checkout to resolve to (see `commonDir`).
  const common = commonDir(repository.gitDir)
  if (common) {
    const root = dirname(common)
    if (presentOrUnknown(join(root, ".git"))) return root
  }
  return repository.root
}

/** The common dir the linked-worktree layout proves (`<main>/.git/worktrees/<name>` → `<main>/.git`), when `gitDir` has that shape. */
function derivedCommonDir(gitDir: string): string | undefined {
  return basename(dirname(gitDir)) === "worktrees" ? resolve(gitDir, "../..") : undefined
}

/**
 * The shared git directory named by `gitDir`'s `commondir` file, or undefined when the
 * file proves absent (ordinary checkout). A commondir that cannot be read (ELOOP/EACCES)
 * or reads empty is unknown, never proved absent: in the linked-worktree layout git
 * always writes `../..` into `<main>/.git/worktrees/<name>/commondir`, so the common
 * dir is derivable from the shape alone and refs/state still resolve to the main
 * checkout. Any other shape invents nothing and reports no common dir, as before.
 */
function commonDir(gitDir: string): string | undefined {
  try {
    const common = readFileSync(join(gitDir, "commondir"), "utf8").trim()
    if (!common) return derivedCommonDir(gitDir)
    return isAbsolute(common) ? common : resolve(gitDir, common)
  } catch (error) {
    if (provesAbsence(error)) return undefined
    return derivedCommonDir(gitDir)
  }
}

/**
 * Resolve the directory that owns repo-scoped artifacts (`.goal-loop/...`) for a working directory.
 *
 * When `directory` is a subfolder of a git repository, this returns the repository root — never the
 * subfolder. Outside a repository it returns the resolved directory itself. Keeping this in one place
 * is what makes the plugin distinguish "launched from the repo root" from "launched from a subfolder":
 * every `.goal-loop` writer (bootstrap scaffold, learning log, failure diagnostics) anchors here, so a
 * first run started under `docs/` still creates `.goal-loop` at the project root and never scatters copies
 * into nested folders.
 */
export function resolveProjectRoot(directory: string): string {
  // A Windows drive path on a POSIX host is a foreign/test-fixture path, not a directory we can inspect.
  // Resolving it relative to cwd walks into this checkout's .git, so every repo-scoped writer that anchors
  // here (failure diagnostics, learning journal, scaffold) lands in the host repository instead. Return the
  // path untouched: the downstream fixture guards reject it, and no .goal-loop artifact leaks into the host repo.
  if (isWindowsDrivePathOnPosix(directory)) return directory
  return findRepository(directory)?.root ?? resolve(directory)
}

function repositoryAt(dir: string): Repository | undefined {
  const marker = join(dir, ".git")
  if (!presentOrUnknown(marker)) return undefined
  try {
    if (statSync(marker).isDirectory()) return { root: dir, gitDir: marker }
    // A worktree or a submodule: `.git` is a file that points at the real git directory.
    const pointer = readFileSync(marker, "utf8")
    const match = /^gitdir:\s*(.+)$/m.exec(pointer)
    const target = match?.[1]?.trim()
    // Readable contents with no gitdir pointer (empty/garbage) prove no target: anchor here
    // rather than walking into the parent repository, exactly as the catch below does.
    if (!target) return { root: dir, gitDir: marker }
    const gitDir = isAbsolute(target) ? target : resolve(dir, target)
    return presentOrUnknown(gitDir) ? { root: dir, gitDir } : undefined
  } catch {
    // The marker is present or presence-unknown but its contents cannot be read (ELOOP):
    // anchor here anyway. Walking up would silently re-anchor every repo-scoped writer in
    // the parent repository — or switch the commit rule off when there is no parent.
    return { root: dir, gitDir: marker }
  }
}

const isSha = (text: string): boolean => /^[0-9a-f]{40}$/i.test(text) || /^[0-9a-f]{64}$/i.test(text)

/**
 * What HEAD says, tri-state-plus: attached to a branch, detached (contents prove it), missing
 * (ENOENT/ENOTDIR proves it), or unreadable for any other reason (ELOOP/EACCES — presence or
 * contents unknown — or readable contents proving neither shape). Callers that must choose a
 * target branch need the distinction: a detached HEAD is a proved state with a known fallback,
 * an unreadable one proves nothing.
 */
type HeadState = { kind: "branch"; branch: string } | { kind: "detached" | "missing" | "unreadable" }

function headState(gitDir: string): HeadState {
  let head: string
  try {
    head = readFileSync(join(gitDir, "HEAD"), "utf8")
  } catch (error) {
    return { kind: provesAbsence(error) ? "missing" : "unreadable" }
  }
  const match = /^ref:\s*refs\/heads\/(.+)$/m.exec(head.trim())
  const branch = match?.[1]?.trim()
  if (branch) return { kind: "branch", branch }
  // Only a proved sha is detached; readable contents proving neither shape (empty/garbage
  // HEAD) are unreadable, never proved detachment.
  return isSha(head.trim()) ? { kind: "detached" } : { kind: "unreadable" }
}

/** The branch HEAD points at, or undefined when HEAD is detached or unreadable. */
export function currentBranch(gitDir: string): string | undefined {
  const state = headState(gitDir)
  return state.kind === "branch" ? state.branch : undefined
}

/** Whether the branch exists, either as a loose ref or inside `packed-refs`. */
export function branchExists(gitDir: string, branch: string): boolean {
  const ref = `refs/heads/${branch}`
  for (const dir of refDirs(gitDir)) {
    // A branch with slashes is stored as nested directories (refs/heads/a/b). existsSync on
    // refs/heads/a would see that directory and falsely report branch `a` exists, so require a file.
    const loose = join(dir, "refs", "heads", branch)
    try {
      if (statSync(loose).isFile()) return true
    } catch (error) {
      // Absence-proven falls through to packed-refs. Unknown presence (ELOOP/EACCES) may be
      // the branch itself: reporting it present stops callers re-creating the branch — the
      // scaffold's `wx` write would throw EEXIST and abort the rest of its pass.
      if (!provesAbsence(error)) return true
    }
    const packedPath = join(dir, "packed-refs")
    const packed = read(packedPath)
    if (packed === undefined) {
      // Same unknown-presence rule: an unstatable packed-refs might be holding this branch.
      // A readable-but-empty packed-refs is proved contents, not unknown presence: it holds
      // no branch, so it falls through the line loop below and answers false.
      if (presentOrUnknown(packedPath)) return true
      continue
    }
    for (const line of packed.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("^")) continue
      const parts = trimmed.split(/\s+/)
      if (parts[1] === ref) return true
    }
  }
  return false
}

/**
 * The directories that hold `refs/heads`.
 *
 * A worktree keeps its own `HEAD` but shares the branches with the main repository, so a worktree's git
 * directory points at a `commondir` that holds the real refs. Both are checked.
 */
function refDirs(gitDir: string): string[] {
  const dirs = [gitDir]
  const common = commonDir(gitDir)
  if (common) dirs.push(common)
  return dirs
}

/**
 * What HEAD resolves to, tri-state: a proved sha, proved none (HEAD absent, or an attached ref
 * proved absent in every refs dir — an unborn branch with no commits), or unknown (the repository
 * is there but HEAD or a ref could not be read for a reason other than absence, or its contents
 * prove neither a sha nor a ref). Callers that must scope evidence to HEAD need the distinction:
 * "none" is a proved empty answer, "unknown" proves nothing and must never read as none.
 */
export type HeadShaState = { kind: "sha"; sha: string } | { kind: "none" } | { kind: "unknown" }

/** One file read with its failure classified: proved contents, proved absence, or unknown. */
function readState(path: string): { kind: "ok"; text: string } | { kind: "absent" } | { kind: "unknown" } {
  try {
    return { kind: "ok", text: readFileSync(path, "utf8") }
  } catch (error) {
    return { kind: provesAbsence(error) ? "absent" : "unknown" }
  }
}

export function headShaState(gitDir: string): HeadShaState {
  try {
    const headRead = readState(join(gitDir, "HEAD"))
    if (headRead.kind === "absent") return { kind: "none" }
    if (headRead.kind === "unknown") return { kind: "unknown" }
    const head = headRead.text.trim()
    if (isSha(head)) return { kind: "sha", sha: head.toLowerCase() }
    const ref = /^ref:\s*(\S+)$/.exec(head)?.[1]
    // Readable contents that are neither a sha nor a ref prove no sha (corrupt/torn HEAD).
    if (!ref) return { kind: "unknown" }
    let sawUnknown = false
    for (const dir of refDirs(gitDir)) {
      const loose = readState(join(dir, ref))
      if (loose.kind === "ok") {
        const text = loose.text.trim()
        if (isSha(text)) return { kind: "sha", sha: text.toLowerCase() }
      } else if (loose.kind === "unknown") {
        sawUnknown = true
      }
      const packed = readState(join(dir, "packed-refs"))
      if (packed.kind === "unknown") {
        sawUnknown = true
      } else if (packed.kind === "ok") {
        for (const line of packed.text.split("\n")) {
          const parts = line.trim().split(/\s+/)
          const packedSha = parts[0] ?? ""
          // SHA-1 repos pack 40-hex shas; SHA-256 repos pack 64-hex shas.
          if (parts.length === 2 && parts[1] === ref && isSha(packedSha)) return { kind: "sha", sha: packedSha.toLowerCase() }
        }
      }
    }
    return sawUnknown ? { kind: "unknown" } : { kind: "none" }
  } catch {
    return { kind: "unknown" }
  }
}

/**
 * The sha HEAD resolves to right now, or undefined when it cannot be read.
 *
 * Contract: never throws. Detached HEAD answers the recorded sha; an attached HEAD resolves
 * through the loose ref first and `packed-refs` second (a worktree shares refs with its main
 * repository, so the same `commondir` fallback used for branches applies here too). Callers that
 * must tell a proved-empty repository from an unreadable one use `headShaState` instead.
 */
export function headSha(gitDir: string): string | undefined {
  const state = headShaState(gitDir)
  return state.kind === "sha" ? state.sha : undefined
}

/**
 * Turns the user's request into the rule that applies to one session.
 *
 * The rule needs a repository to be meaningful, so it is switched off outside one. Inside a repository the
 * requested branch is used when it exists, and the checked out branch is used when it does not: telling the agent
 * to commit to a branch the repository has never had would make it create one, which is a change to the
 * repository the goal never asked for. When the requested branch is absent and HEAD cannot be read at all
 * (ELOOP/EACCES, not merely detached or missing), neither branch is proved, so the rule stays off with a
 * reason that says why instead of naming a branch this repository may not have.
 */
export function resolveCommitPolicy(request: CommitRequest, directory: string, coordinatorBin?: string, onError?: (error: unknown) => void): CommitPolicy {
  if (!request.enabled) return { required: false, branch: request.branch, mode: "direct", reason: "disabled by configuration" }
  const repository = findRepository(directory)
  if (!repository) return { required: false, branch: request.branch, mode: "direct", reason: "not a git repository" }
  const coordinatorOn = request.coordinator === undefined || request.coordinator === "auto" || request.coordinator === true
  if (coordinatorOn) {
    // Coordinator state lives at the main checkout, not in a linked worktree's committed snapshot.
    const detected = detectCoordinator(coordinatorRoot(repository), coordinatorBin, onError)
    // A lease branches from HEAD. On an unborn branch there is nothing to branch from and `claim`
    // fails, so a scaffolded-but-empty repository stays in solo direct mode until its first commit.
    // A missing/unreadable HEAD is not this case and keeps the guards below.
    const head = headState(repository.gitDir)
    if ((detected || request.coordinator === true) && head.kind === "branch" && headShaState(repository.gitDir).kind === "none") {
      return {
        required: true,
        branch: head.branch,
        mode: "direct",
        reason: "no commits yet; coordinator flow starts after the first commit",
      }
    }
    if (detected) {
      const requested = branchExists(repository.gitDir, request.branch) ? request.branch : undefined
      const target = detected.devBranch ?? requested ?? currentBranch(repository.gitDir)
      // No proved target and an unreadable HEAD: naming the requested (proved-absent) branch
      // would direct merges at a branch this repository may not have. Same guard as direct mode.
      if (!target && headState(repository.gitDir).kind === "unreadable") {
        return {
          required: false,
          branch: request.branch,
          mode: "coordinator",
          reason: "HEAD could not be read; checked-out branch unknown",
          ...(detected.coordinatorBin ? { coordinatorBin: detected.coordinatorBin } : {}),
          worktreeDir: detected.worktreeDir,
        }
      }
      return {
        required: true,
        branch: target ?? request.branch,
        mode: "coordinator",
        reason: "coordinator repository detected; wt/<slug> + submit flow",
        ...(detected.coordinatorBin ? { coordinatorBin: detected.coordinatorBin } : {}),
        worktreeDir: detected.worktreeDir,
      }
    }
    if (request.coordinator === true) {
      const requested = branchExists(repository.gitDir, request.branch) ? request.branch : undefined
      const target = requested ?? currentBranch(repository.gitDir)
      if (!target && headState(repository.gitDir).kind === "unreadable") {
        return {
          required: false,
          branch: request.branch,
          mode: "coordinator",
          reason: "HEAD could not be read; checked-out branch unknown",
          ...(coordinatorBin ? { coordinatorBin } : {}),
          worktreeDir: "worktree",
        }
      }
      return {
        required: true,
        branch: target ?? request.branch,
        mode: "coordinator",
        reason: "coordinator mode forced by configuration",
        ...(coordinatorBin ? { coordinatorBin } : {}),
        worktreeDir: "worktree",
      }
    }
  }
  if (branchExists(repository.gitDir, request.branch))
    return { required: true, branch: request.branch, mode: "direct", reason: "repository found" }
  const head = headState(repository.gitDir)
  if (head.kind === "branch")
    return { required: true, branch: head.branch, mode: "direct", reason: `branch ${request.branch} does not exist; using ${head.branch}` }
  // An unreadable HEAD proves neither the checked-out branch nor detachment: choosing the
  // requested (proved-absent) branch would create it, the outcome the docstring above forbids.
  // The commit rule stays off for a repository we cannot inspect, with the reason saying so.
  if (head.kind === "unreadable")
    return { required: false, branch: request.branch, mode: "direct", reason: "HEAD could not be read; checked-out branch unknown" }
  return { required: true, branch: request.branch, mode: "direct", reason: "repository found" }
}

interface CoordinatorDetection {
  /** Absolute path to the coordinator wrapper; omitted when no binary can be located (never repo-relative). */
  readonly coordinatorBin?: string
  readonly worktreeDir: string
  readonly devBranch?: string
}

export function detectCoordinator(root: string, pluginBin?: string, onError?: (error: unknown) => void): CoordinatorDetection | undefined {
  const configPath = join(root, ".goal-loop", "coordinator", "config.json")
  const statePath = join(root, ".goal-loop", "coordinator", "state.json")
  const projectBin = join(root, "packages", "coordinator", "bin", "coordinator")
  // Unknown presence counts as present: a looped/unreadable marker is still a marker, and
  // reading all of them as absent silently downgraded a coordinator repo to direct-commit mode.
  const hasConfig = presentOrUnknown(configPath)
  const hasState = presentOrUnknown(statePath)
  const hasProjectBin = presentOrUnknown(projectBin)
  const binExists = hasProjectBin || (pluginBin ? presentOrUnknown(pluginBin) : false)
  const detected = (hasConfig && hasState) || (binExists && (hasConfig || hasState))
  if (!detected) return undefined
  let devBranch: string | undefined
  let worktreeDir = "worktree"
  try {
    const raw = readFileSync(configPath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    // A non-object root (array/scalar/null) has no devBranch/worktreeDir to read: failing the
    // shape here routes it through the same traced fallback below instead of silently defaulting
    // (only null previously threw into the catch by accident).
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("coordinator config has invalid shape: expected a JSON object")
    }
    const config = parsed as Record<string, unknown>
    // A present-but-wrong-shaped field is not "unset": `devBranch: 42` or a blank worktreeDir
    // silently fell back to the defaults, retargeting merges at the wrong branch/dir with no
    // trace. Absent stays silent; each invalid field keeps its default while a valid sibling
    // still applies.
    const invalidFields: string[] = []
    if ("devBranch" in config) {
      if (typeof config.devBranch === "string" && config.devBranch.trim() !== "") devBranch = config.devBranch.trim()
      else invalidFields.push("devBranch")
    }
    if ("worktreeDir" in config) {
      if (typeof config.worktreeDir === "string" && config.worktreeDir.trim() !== "") worktreeDir = config.worktreeDir.trim()
      else invalidFields.push("worktreeDir")
    }
    if (invalidFields.length > 0) {
      try {
        onError?.(new Error(`coordinator config has invalid shape: ${invalidFields.join(", ")} must be a non-empty string`))
      } catch {
        // A throwing error hook must not break detection.
      }
    }
  } catch (error) {
    // Config unreadable, malformed, or wrong-shaped: detection still holds on markers alone, but the
    // fallback defaults (`dev` branch / `worktree` dir) must not pass silently — a custom
    // devBranch or worktreeDir in that config would be lost with no trace. A missing config
    // (ENOENT/ENOTDIR, detection came from state plus a bin) is the ordinary marker-only
    // case and stays silent. A throwing `onError` hook is fenced off, mirroring the store's error hook.
    const code = (error as { code?: unknown } | null)?.code
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break detection.
      }
    }
  }
  let coordinatorBin: string | undefined
  if (hasProjectBin) coordinatorBin = projectBin
  else if (pluginBin && presentOrUnknown(pluginBin)) coordinatorBin = pluginBin
  // No absolute bin anywhere: detection still holds on the json markers, but the policy carries no bin path.
  return { ...(coordinatorBin ? { coordinatorBin } : {}), worktreeDir, ...(devBranch ? { devBranch } : {}) }
}


function read(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}
