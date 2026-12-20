import { createHash, randomUUID } from "node:crypto"
import { lstatSync, readFileSync, readlinkSync } from "node:fs"
import { join } from "node:path"
import { createGitRun, resolveIntegrationBase } from "../../core/coordinator/changed-paths.ts"
import { transitionLoopState } from "./verification-contract.ts"
import type { LoopState, UnverifiedFailureDetails } from "./verification-contract.ts"

/** A null or zero exit code, or true, means the checks passed. */
export type CheckRunResult = number | null | boolean | void

export interface VerificationRunOptions {
  readonly root?: string
  /** Override diff inspection in tests. The default hashes the actual worktree. */
  readonly hashDiff?: (root: string) => string | Promise<string>
  /** Run the real gate chain, or a test double with the same exit-code contract. */
  readonly runChecks: (root: string) => CheckRunResult | Promise<CheckRunResult>
  /** Override run ID generation in tests; production uses randomUUID. */
  readonly createRunId?: () => string
}

/**
 * Hash the complete tracked diff against the integration merge-base and the
 * contents of untracked files. Git ignores whitespace-only tracked edits;
 * untracked files are hashed by content so same-path edits cannot be hidden.
 */
export function hashWorktreeDiff(root: string): string {
  const git = createGitRun(root)
  const base = resolveIntegrationBase(git)
  if (base === undefined) {
    throw new Error(`verification diff hash could not resolve an integration base in ${root}`)
  }

  const diff = git(["diff", "--ignore-all-space", "--no-ext-diff", base, "--"])
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"])
  if (diff === undefined || untracked === undefined) {
    throw new Error(`verification diff hash inspection failed in ${root}`)
  }

  const hash = createHash("sha256")
  hash.update(diff, "utf8")
  for (const path of untracked.split("\0").filter(Boolean).sort()) {
    const full = join(root, path)
    let content: Buffer
    let isSymlink = false
    try {
      const stat = lstatSync(full)
      isSymlink = stat.isSymbolicLink()
      if (isSymlink) {
        // Git stores a symlink blob as its target text; never follow it into outside bytes.
        content = Buffer.from(readlinkSync(full))
      } else if (stat.isFile()) {
        content = readFileSync(full)
      } else {
        throw new Error("unsupported untracked file type")
      }
    } catch {
      throw new Error(`verification diff hash could not read untracked file ${path}`)
    }
    hash.update("\0untracked\0", "utf8")
    hash.update(path, "utf8")
    hash.update(isSymlink ? "\0symlink\0" : "\0", "utf8")
    hash.update(content)
  }
  return `sha256:${hash.digest("hex")}`
}

function initialLoopState(goalAnchor: string): LoopState {
  return {
    status: "running",
    goalAnchor,
    protectedPaths: [],
    lastVerifiedDiffHash: null,
    lastReport: null,
    currentDiffHash: null,
    currentRunId: null,
    retryCount: 0,
    narrowingEnabled: false,
  }
}

function checksPassed(result: CheckRunResult): boolean {
  return result === null || result === 0 || result === true
}

async function assertHashUnchanged(options: VerificationRunOptions, root: string, expected: string): Promise<void> {
  const current = await (options.hashDiff ?? hashWorktreeDiff)(root)
  if (current !== expected) throw new Error("worktree diff changed during verification; rerun on a clean tree")
}

interface CheckAttempt {
  readonly passed: boolean
  readonly error: string | null
}

async function attemptChecks(
  runChecks: VerificationRunOptions["runChecks"],
  root: string,
): Promise<CheckAttempt> {
  try {
    return { passed: checksPassed(await runChecks(root)), error: null }
  } catch (error) {
    return { passed: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function failureDetails(runId: string, diffHash: string, error: string | null): UnverifiedFailureDetails {
  return {
    reason: "failed_check",
    diffHash,
    runId,
    failedChecks: ["check-chain"],
    missingEvidence: error === null ? [] : [error],
    nextAction: "fix the failed checks and rerun the verification",
  }
}

function isActiveRun(state: LoopState, runId: string, diffHash: string): boolean {
  return state.status === "running" && state.currentRunId === runId && state.currentDiffHash === diffHash
}

/**
 * Execute at most two checks for one normalized diff. A failed first attempt
 * gets one fresh run ID; a failed second attempt escalates with the reducer's
 * structured report. Any rejected transition stops the run without verifying.
 */
export async function runVerification(options: VerificationRunOptions): Promise<LoopState> {
  const root = options.root ?? process.cwd()
  if (root.trim().length === 0) throw new Error("verification root must not be empty")

  const inspectedHash = await (options.hashDiff ?? hashWorktreeDiff)(root)
  if (typeof inspectedHash !== "string" || inspectedHash.trim().length === 0) {
    throw new Error("verification diff hash inspection returned an empty hash")
  }
  const diffHash = inspectedHash.trim()
  const createRunId = options.createRunId ?? randomUUID
  const firstRunId = createRunId()
  const firstStart = transitionLoopState(initialLoopState(root), {
    type: "run-started",
    runId: firstRunId,
    diffHash,
  })
  if (!isActiveRun(firstStart, firstRunId, diffHash)) return firstStart

  const firstAttempt = await attemptChecks(options.runChecks, root)
  await assertHashUnchanged(options, root, diffHash)
  if (firstAttempt.passed) {
    const verified = transitionLoopState(firstStart, {
      type: "verification-succeeded",
      runId: firstRunId,
      diffHash,
    })
    if (verified.status !== "verified") throw new Error("verification could not be established")
    return verified
  }

  const firstFailure = transitionLoopState(firstStart, {
    type: "verification-failed",
    report: failureDetails(firstRunId, diffHash, firstAttempt.error),
  })
  const firstReport = firstFailure.lastReport
  if (
    firstFailure.status !== "unverified" ||
    firstReport === null ||
    firstReport.runId !== firstRunId ||
    firstReport.diffHash !== diffHash
  ) {
    return firstFailure
  }

  const retryRunId = createRunId()
  const retryStart = transitionLoopState(firstFailure, {
    type: "run-started",
    runId: retryRunId,
    diffHash,
  })
  if (!isActiveRun(retryStart, retryRunId, diffHash) || retryStart.retryCount !== 1) return retryStart

  const retryAttempt = await attemptChecks(options.runChecks, root)
  await assertHashUnchanged(options, root, diffHash)
  if (retryAttempt.passed) {
    const verified = transitionLoopState(retryStart, {
      type: "verification-succeeded",
      runId: retryRunId,
      diffHash,
    })
    if (verified.status !== "verified") throw new Error("verification could not be established")
    return verified
  }

  return transitionLoopState(retryStart, {
    type: "verification-failed",
    report: failureDetails(retryRunId, diffHash, retryAttempt.error),
  })
}
