import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { normalizeConditionText } from "../ui/format.ts"
import { isWindowsDrivePathOnPosix } from "../coordinator/wire.ts"
import { protectedRootBlocked } from "../foundation/protected-root.ts"
import { safeCutIndex } from "../foundation/text-boundary.ts"
import type { Verdict, VerdictEntry, VerdictVerificationMatrix, VerifyCheckEvidence } from "../foundation/types.ts"

/**
 * Repeated failure-signature detection for goal evaluations.
 *
 * "Same failure signature" means the same failing gate/check pattern, or the same normalized
 * not_met reason/gap when no structured verification failure dominates. A recurring pattern
 * (consecutive same-signature not_met verdicts at/above the threshold) must escalate instead of
 * re-arming the same approach.
 */

export const FAILURE_SIGNATURE_REPEAT_THRESHOLD = 3

interface FailureSignatureInfo {
  readonly verdict: Verdict
  readonly reason: string
  readonly verification?: VerdictVerificationMatrix
  readonly verify?: VerdictEntry["verify"]
}

interface RepeatedFailureSignature {
  readonly signature: string
  readonly count: number
  readonly kind: "verification" | "reason"
  readonly summary: string
}

/** `normalize` is just an alias for `normalizeConditionText`; its bounded memo lives in format.ts. */
const normalize = normalizeConditionText

function clamp(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, safeCutIndex(text, max))
}

function verificationSignature(v: VerdictVerificationMatrix): string | undefined {
  const failed = v.checks.filter((c) => isFailingMatrixCheck(c, v))
  const relevant = failed.length ? failed : (!v.pass || v.missing.length ? v.checks.filter((c) => c.required) : [])
  if (!relevant.length && v.pass && !v.missing.length && !(v.coverageReasons?.length)) return undefined
  const checks = relevant
    .map((c) => `${c.id}|${c.type}|${c.code ?? "n"}|${c.timedOut ? "t" : "f"}|${c.required ? "r" : "o"}|${c.scoped ? "s" : "u"}|${c.pass ? "p" : "x"}`)
    .sort()
    .join(",")
  const missing = [...v.missing].map(normalize).sort().join(",")
  const coverage = (v.coverageReasons ?? []).map(normalize).sort().join("|")
  return `verify:${checks}#missing:${missing}#coverage:${clamp(coverage, 240)}`
}

function legacyVerifySignature(verify: NonNullable<VerdictEntry["verify"]>): string {
  return `legacy:${normalize(verify.command)}:${verify.code ?? "n"}:${verify.timedOut ? "t" : "f"}`
}

export function failureSignatureOf(info: FailureSignatureInfo): { key: string; kind: "verification" | "reason" } | undefined {
  if (info.verdict !== "not_met") return undefined
  if (info.verification && (!info.verification.pass || info.verification.missing.length > 0)) {
    const key = verificationSignature(info.verification)
    if (key) return { key, kind: "verification" }
  }
  if (info.verify && info.verify.code !== 0) {
    return { key: legacyVerifySignature(info.verify), kind: "verification" }
  }
  const reason = normalize(info.reason)
  return { key: `reason:${clamp(reason || "empty", 500)}`, kind: "reason" }
}

export function detectRepeatedFailureSignature(
  history: readonly Pick<VerdictEntry, "verdict" | "reason" | "verification" | "verify">[],
  current: FailureSignatureInfo & { verdict: "not_met" },
  threshold = FAILURE_SIGNATURE_REPEAT_THRESHOLD,
): RepeatedFailureSignature | undefined {
  if (threshold <= 1) return undefined
  const sig = failureSignatureOf(current)
  if (!sig) return undefined
  let count = 1
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!
    if (entry.verdict !== "not_met") break
    const prev = failureSignatureOf(entry)
    if (!prev || prev.key !== sig.key) break
    count++
  }
  if (count < threshold) return undefined
  const summary = summarizeFailureSignature(current, sig.kind)
  return { signature: sig.key, count, kind: sig.kind, summary }
}

export function summarizeFailureSignature(info: FailureSignatureInfo, kind: "verification" | "reason"): string {
  if (kind === "verification") {
    if (info.verification) {
      const failed = info.verification.checks
        .filter((c) => !c.pass || info.verification!.missing.includes(c.id) || info.verification!.missing.includes(c.type))
        .map((c) => c.label || c.id || c.type)
      const parts = [...new Set(failed)].filter(Boolean)
      if (parts.length) return `repeated failing verification: ${parts.slice(0, 4).join(", ")}`
      if (info.verification.missing.length) return `repeated missing/unscoped verification: ${info.verification.missing.slice(0, 4).join(", ")}`
      return "repeated verification failure"
    }
    if (info.verify) return `repeated verification command failure (${info.verify.code ?? "no-exit"}${info.verify.timedOut ? ", timeout" : ""})`
  }
  const reason = normalize(info.reason)
  return reason ? `repeated not_met gap: ${clamp(reason, 160)}` : "repeated not_met with empty reason"
}

export function failureEscalationReason(detected: RepeatedFailureSignature): string {
  return [
    `Repeated failure signature detected (${detected.count} consecutive not_met evaluations, same ${detected.kind} pattern): ${detected.summary}.`,
    `Escalation required instead of re-arming the same approach: rotate strategy (narrow scope, change approach), produce a diagnostic artifact with concrete evidence of the blocker, or mark blocked with the blocking cause.`,
    `The goal stays active: the next turn rotates to a different strategy automatically, no user message needed. The diagnostic artifact records the evidence behind this escalation.`,
  ].join(" ")
}

/**
 * Universal strategy rotation for a recurring failure. A repeated signature means the previous approach
 * did not close the gap, so every escalation must try a different angle. The rotation index is derived from
 * the streak length (count - threshold) instead of persisted state: it survives restarts, applies to every
 * goal, and works for every signature kind (verification, legacy-verify, or plain reason). The diagnostic
 * artifact keeps the concrete evidence; this keeps the *response* fresh instead of re-arming the same steer.
 */
export const STRATEGY_ROTATION = [
  `Narrow the scope: pick the single most critical clause behind this failure and close only that gap with fresh, scoped evidence.`,
  `Change the approach: use a different tool, command, or technique than the last attempt. If a gate keeps failing, gather its evidence from a different source instead of repeating it.`,
  `Produce a diagnostic artifact: record the concrete blocker with command output, exit codes, and file paths, then plan the next step around that evidence.`,
  `Re-examine the condition: identify the exact clause this failure blocks and either close it with a new line of attack or name the specific blocker preventing progress.`,
] as const

export function strategyForRepeat(detected: RepeatedFailureSignature, threshold = FAILURE_SIGNATURE_REPEAT_THRESHOLD): { readonly index: number; readonly strategy: string } {
  const base = threshold > 1 ? threshold : FAILURE_SIGNATURE_REPEAT_THRESHOLD
  const index = Math.max(0, detected.count - base) % STRATEGY_ROTATION.length
  return { index, strategy: STRATEGY_ROTATION[index]! }
}

/**
 * Universal no-progress recognition. A stuck goal is not only the same signature three times: alternating
 * failures, zero-tool reporting turns, retry streaks and stalls all mean the
 * current approach is not moving. One recognizer reads every signal so the goal escalates proactively for
 * every stuck shape, not one particular signature. The `diverse_failure` signal is the key generalization:
 * three not_met turns with *different* signatures are still stuck and still get a strategy rotation.
 */
const NO_PROGRESS_ZERO_TOOL_THRESHOLD = 2

type NoProgressSignal = "repeated_signature" | "diverse_failure" | "zero_tool_turn" | "retry_streak" | "stall"

interface NoProgressRecognition extends RepeatedFailureSignature {
  readonly signals: readonly NoProgressSignal[]
}

export function recognizeNoProgress(input: {
  readonly info: FailureSignatureInfo
  readonly history: readonly Pick<VerdictEntry, "verdict" | "reason" | "verification" | "verify" | "toolCalls">[]
  readonly tools: number
  readonly retries: number
  readonly stall: number
}): NoProgressRecognition | undefined {
  if (input.info.verdict !== "not_met") return undefined
  const sig = failureSignatureOf(input.info)
  const kind = sig?.kind ?? "reason"
  const baseSummary = summarizeFailureSignature(input.info, kind)

  // Walk the trailing not_met run once, accumulating both the identical-signature run and the all-failures run.
  let notMetRun = 1
  let sameSigRun = 1
  let zeroToolRun = input.tools === 0 ? 1 : 0
  let zeroBroken = input.tools !== 0
  for (let i = input.history.length - 1; i >= 0; i--) {
    const entry = input.history[i]!
    if (entry.verdict !== "not_met") break
    notMetRun++
    if (sig && failureSignatureOf(entry)?.key === sig.key) sameSigRun++
    if (!zeroBroken) {
      if (entry.toolCalls === 0) zeroToolRun++
      else zeroBroken = true
    }
  }

  const signals: NoProgressSignal[] = []
  if (sameSigRun >= FAILURE_SIGNATURE_REPEAT_THRESHOLD) signals.push("repeated_signature")
  if (notMetRun >= FAILURE_SIGNATURE_REPEAT_THRESHOLD) signals.push("diverse_failure")
  if (zeroToolRun >= NO_PROGRESS_ZERO_TOOL_THRESHOLD) signals.push("zero_tool_turn")
  if (input.retries >= FAILURE_SIGNATURE_REPEAT_THRESHOLD) signals.push("retry_streak")
  if (input.stall >= FAILURE_SIGNATURE_REPEAT_THRESHOLD) signals.push("stall")
  if (!signals.length) return undefined

  const streak = Math.max(sameSigRun, notMetRun, zeroToolRun, input.retries, input.stall)
  return {
    signature: sig?.key ?? `reason:${normalize(input.info.reason) || "empty"}`,
    count: streak,
    kind,
    summary: `${baseSummary} · stuck across ${notMetRun} not_met turn${notMetRun === 1 ? "" : "s"} (${signals.join(" + ")})`,
    signals,
  }
}

interface FailingCheckDiagnostic {
  readonly id?: string
  readonly type?: string
  readonly label?: string
  readonly command?: string
  readonly code?: number | null
  readonly timedOut?: boolean
  readonly tail?: string
  readonly pass?: boolean
  readonly required?: boolean
  readonly scoped?: boolean
  readonly source?: string
  readonly evidenceMode?: string
  readonly runState?: string
  readonly missing?: boolean
  readonly unscoped?: boolean
}

interface RepeatedFailureDiagnosticArtifact {
  readonly signature: string
  readonly count: number
  readonly reason: string
  readonly failingChecks: readonly FailingCheckDiagnostic[]
  readonly kind: "verification" | "reason"
  readonly summary: string
  readonly verdictReason: string
  readonly at: string
  readonly turn?: number
  readonly sessionID?: string
  readonly goalID?: string
  readonly condition?: string
  readonly directory?: string
  readonly verificationMissing?: readonly string[]
  readonly verificationCoverageReasons?: readonly string[]
}

function isFailingMatrixCheck(check: VerifyCheckEvidence, v: VerdictVerificationMatrix): boolean {
  if (!check.pass) return true
  if (v.missing.includes(check.id)) return true
  if (v.missing.includes(check.type)) return true
  return !!check.required && !check.scoped
}

export function failingChecksOf(info: FailureSignatureInfo): FailingCheckDiagnostic[] {
  if (info.verification) {
    const v = info.verification
    const failed = v.checks.filter((c) => isFailingMatrixCheck(c, v))
    const relevant = failed.length ? failed : (!v.pass || v.missing.length ? v.checks.filter((c) => c.required || !c.pass) : [])
    return relevant.map((c) => ({
      id: c.id,
      type: c.type,
      ...(c.label ? { label: c.label } : {}),
      command: c.command,
      ...(c.code !== undefined ? { code: c.code } : {}),
      ...(c.timedOut ? { timedOut: true } : {}),
      ...(c.tail ? { tail: c.tail } : {}),
      pass: c.pass,
      required: c.required,
      scoped: c.scoped,
      source: c.source,
      evidenceMode: c.evidenceMode,
      runState: c.runState,
      ...(v.missing.includes(c.id) || v.missing.includes(c.type) ? { missing: true } : {}),
      ...(c.required && !c.scoped ? { unscoped: true } : {}),
    }))
  }
  if (info.verify && info.verify.code !== 0) {
    return [{
      id: "verify-command",
      type: "legacy",
      command: info.verify.command,
      code: info.verify.code,
      ...(info.verify.timedOut ? { timedOut: true } : {}),
      ...(info.verify.tail ? { tail: info.verify.tail } : {}),
      pass: false,
      required: true,
      scoped: true,
      source: "legacy",
      evidenceMode: "command",
      runState: "executed",
    }]
  }
  return []
}

export function buildRepeatedFailureDiagnosticArtifact(input: {
  detected: RepeatedFailureSignature
  escalationReason: string
  info: FailureSignatureInfo
  atMs?: number
  turn?: number
  sessionID?: string
  goalID?: string
  condition?: string
  directory?: string
}): RepeatedFailureDiagnosticArtifact {
  const at = new Date(input.atMs ?? Date.now()).toISOString()
  return {
    signature: input.detected.signature,
    count: input.detected.count,
    reason: input.escalationReason,
    failingChecks: failingChecksOf(input.info),
    kind: input.detected.kind,
    summary: input.detected.summary,
    verdictReason: input.info.reason ?? "",
    at,
    ...(typeof input.turn === "number" && Number.isFinite(input.turn) ? { turn: input.turn } : {}),
    ...(input.sessionID ? { sessionID: input.sessionID } : {}),
    ...(input.goalID ? { goalID: input.goalID } : {}),
    ...(input.condition ? { condition: input.condition } : {}),
    ...(input.directory ? { directory: input.directory } : {}),
    ...(input.info.verification?.missing?.length ? { verificationMissing: [...input.info.verification.missing] } : {}),
    ...(input.info.verification?.coverageReasons?.length ? { verificationCoverageReasons: [...input.info.verification.coverageReasons] } : {}),
  }
}

function safeToken(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "x"
}

const ensuredDiagnosticsDirs = new Set<string>()

function writeFailureDiagnosticArtifact(dir: string, artifact: RepeatedFailureDiagnosticArtifact): string {
  const diagnosticsDir = join(dir, ".goal-loop", "diagnostics")
  // A proactive goal escalates on every not_met turn, so a timestamped name wrote one file per turn —
  // 433 files accumulated for a single repeated signature. Key the name by (session, signature) instead:
  // a digest of the full signature keeps distinct failures distinct while capping the set at one file
  // per signature per session. Each escalation overwrites that file with the latest count/turn/at.
  // Pre-existing timestamped artifacts are left in place; nothing is deleted.
  const session = safeToken(artifact.sessionID ?? "session")
  const fingerprint = createHash("sha256").update(artifact.signature).digest("hex").slice(0, 12)
  const name = `${session}-${fingerprint}-repeated-failure.json`
  const file = join(diagnosticsDir, name)
  const body = JSON.stringify(artifact, null, 2) + "\n"
  try {
    if (!ensuredDiagnosticsDirs.has(diagnosticsDir)) {
      mkdirSync(diagnosticsDir, { recursive: true })
      ensuredDiagnosticsDirs.add(diagnosticsDir)
    }
    writeFileSync(file, body, "utf8")
  } catch (error) {
    if (ensuredDiagnosticsDirs.has(diagnosticsDir) && (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      ensuredDiagnosticsDirs.delete(diagnosticsDir)
      mkdirSync(diagnosticsDir, { recursive: true })
      ensuredDiagnosticsDirs.add(diagnosticsDir)
      writeFileSync(file, body, "utf8")
    } else {
      throw error
    }
  }
  return file
}

export function persistFailureDiagnosticArtifact(input: {
  directory: string
  detected: RepeatedFailureSignature
  escalationReason: string
  info: FailureSignatureInfo
  atMs?: number
  turn?: number
  sessionID?: string
  goalID?: string
  condition?: string
  onError?: (error: unknown) => void
}): string | undefined {
  // Avoid creating literal "C:" directories on POSIX when tests pass Windows-style fixture paths.
  if (isWindowsDrivePathOnPosix(input.directory)) return undefined
  // A protected root (filesystem root, home, home's ancestors) is not a project: no diagnostics
  // directory there. The escalation still runs; only the on-disk evidence is skipped.
  if (protectedRootBlocked(input.directory)) return undefined
  try {
    const artifact = buildRepeatedFailureDiagnosticArtifact({ ...input, directory: input.directory })
    return writeFailureDiagnosticArtifact(input.directory, artifact)
  } catch (error) {
    // A failed write still folds to undefined, but surfaces through `onError` first: silently, the
    // escalation evidence is lost on exactly the turns it exists for, and the caller still points
    // the user at a diagnostic artifact that was never written. A throwing hook is fenced off.
    try {
      input.onError?.(error)
    } catch {
      // A throwing error hook must not break the escalation path.
    }
    return undefined
  }
}
