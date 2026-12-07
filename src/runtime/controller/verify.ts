import { errorMessage } from "../../core/errors/index.ts"
import { artifactEvidenceSatisfied, checkReuseKey, computeScopePolicy, currentHeadState, evaluateCoveragePolicy, resolveVerifyChecks } from "../../core/evidence/verify-matrix.ts"
import { renderTranscript } from "../../core/judging/transcript.ts"
import { formatDuration, stripControls, truncate } from "../../core/ui/format.ts"
import {
  type GoalRecord,
  type NoticeKind,
  type NoticeLevel,
  type VerdictVerificationMatrix,
  type VerifyCheckEvidence,
} from "../../core/foundation/types.ts"
import type { EvaluationResult } from "../ports.ts"
import { clampedVerifyConcurrency } from "./loop.ts"
import type { ApplicableVerifyCheck, ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the verification helpers reach back into. Passed explicitly so the
 * four verification routines can live as free functions instead of methods on the god class.
 */
export interface VerifyHost {
  readonly deps: ControllerDeps
  directoryFor(sessionID: string): string
  notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string): void
  startEvaluating(runtime: Runtime): object
  finishEvaluating(runtime: Runtime, owner: object): void
  emit(record: GoalRecord): void
}

/**
 * Runs the applicable verification matrix for a candidate met verdict and returns the (possibly downgraded) verdict
 * plus matrix evidence. Legacy `verifyCommand` is represented as a synthesized matrix check. Missing verifier or
 * required checks/evidence for the active profile (including broad-goal scoping) fail closed to not_met.
 */
export async function verifyMet(
  host: VerifyHost,
  record: GoalRecord,
  runtime: Runtime,
  result: EvaluationResult,
): Promise<{ result: EvaluationResult; matrix?: VerdictVerificationMatrix }> {
  const { config, log } = host.deps
  const sessionID = record.sessionID

  const { checks: resolvedChecks, malformed } = resolveVerifyChecks({
    configured: config.evaluator.verifyChecks ?? [],
    condition: record.condition,
  })
  if (resolvedChecks.length === 0) {
    // Malformed goal-declared directives alone create no matrix: there are no checks to gate.
    return { result }
  }

  const headProbe = currentHeadState(host.directoryFor(sessionID))
  const head = headProbe.kind === "sha" ? headProbe.sha : undefined
  const turn = record.turns
  if (!runtime.verifyCache || runtime.verifyCache.turn !== turn || runtime.verifyCache.head !== head) {
    runtime.verifyCache = { head, turn, results: new Map() }
  }

  // One scope policy per gate: the coverage precheck below shares this object instead of recomputing it.
  const policyOpts = { condition: record.condition, profile: config.evaluator.verifyProfile || "default", checks: resolvedChecks }
  const policy = computeScopePolicy(policyOpts)
  const broadGoal = policy.broadGoal
  const profile = policy.profile
  const legacySingle = resolvedChecks.length === 1 && resolvedChecks[0]?.id === "verify-command" && resolvedChecks[0]?.source === "legacy"

  // Fresh transcript/artifact corpus for evidence-mode checks (best-effort, scoped to current evaluation context).
  let transcriptText = ""
  const needsTranscript = resolvedChecks.some((c) => c.evidence === "artifact" || c.evidence === "either")
  if (needsTranscript && host.deps.context) {
    try {
      const messages = await host.deps.context(sessionID)
      transcriptText = renderTranscript(messages as readonly any[], { maxChars: config.evaluator.maxTranscriptChars })
    } catch (error) {
      log.warn("goal verification transcript read failed; artifact evidence unavailable", { sessionID, error: errorMessage(error) })
      transcriptText = ""
    }
  }

  const applicable = resolvedChecks.map((def) => {
    const requiredNow = def.required && (def.when === "broad" ? broadGoal : true)
    const inScope = def.when === "broad" ? broadGoal : true
    return { def, requiredNow, inScope }
  })
  const requiredNow = applicable.filter((x) => x.requiredNow)

  const fail = (reason: string, matrix: VerdictVerificationMatrix): { result: EvaluationResult; matrix: VerdictVerificationMatrix } => {
    log.warn("goal verification gate downgraded met verdict", { sessionID, reason, profile, broadGoal })
    host.notify(sessionID, "retry", "warning", legacySingle ? "Verification failed" : "Verification matrix did not pass", truncate(reason, 180))
    record.lastVerification = { ...matrix, at: host.deps.clock.now() }
    return { result: { verdict: "not_met", reason }, matrix }
  }

  // Deterministic coverage precheck (independent of evaluator rubric): broad goals require scoped typed coverage.
  const coverage = evaluateCoveragePolicy(policyOpts, policy)
  if (!coverage.ok) {
    const evidence: VerifyCheckEvidence[] = requiredNow.map((x) => ({
      id: x.def.id,
      type: x.def.type,
      ...(x.def.label ? { label: x.def.label } : {}),
      command: x.def.command,
      source: x.def.source,
      evidenceMode: x.def.evidence,
      runState: "skipped" as const,
      executionMode: "skipped" as const,
      required: true,
      scoped: false,
      scopeDecision: "unscoped by deterministic coverage policy",
      pass: false,
      code: null,
      skipped: true,
      durationMs: 0,
      ...(x.def.artifactPatterns.length ? { artifactPatterns: [...x.def.artifactPatterns] } : {}),
      reason: coverage.reasons.join("; ") || "missing/unscoped required coverage",
      nextAction: `Configure scoped required verification checks/profile (typecheck, targeted tests, lint/build as applicable, goal-declared) so each required type has fresh scoped evidence.`,
    }))
    // if no required checks, still report malformed/policy issue
    const checksEvidence = evidence.length ? evidence : applicable.map((x) => ({
      id: x.def.id,
      type: x.def.type,
      ...(x.def.label ? { label: x.def.label } : {}),
      command: x.def.command,
      source: x.def.source,
      evidenceMode: x.def.evidence,
      runState: "skipped" as const,
      executionMode: "skipped" as const,
      required: x.requiredNow,
      scoped: false,
      scopeDecision: "coverage policy not satisfied",
      pass: false,
      code: null,
      skipped: true,
      durationMs: 0,
      ...(x.def.artifactPatterns.length ? { artifactPatterns: [...x.def.artifactPatterns] } : {}),
      reason: coverage.reasons.join("; "),
    }))
    const missingIds = checksEvidence.filter((e) => e.required).map((e) => e.id)
    const matrix: VerdictVerificationMatrix = {
      profile,
      broadGoal,
      pass: false,
      checks: checksEvidence,
      missing: missingIds,
      coverageReasons: coverage.reasons,
      timing: { totalMs: 0, concurrency: clampedVerifyConcurrency(config.evaluator.verifyConcurrency), parallel: false, reused: 0, executed: 0, skipped: checksEvidence.length },
      ...(malformed.length ? { malformedGoalChecks: malformed.map((m) => ({ raw: m.raw, reason: m.reason })) } : {}),
    }
    const primary = checksEvidence.find((e) => e.required) ?? checksEvidence[0]
    if (primary) record.lastVerify = { command: primary.command, code: primary.code, at: host.deps.clock.now() }
    const next = [
      "  1. [high/risk] Satisfy deterministic required verification coverage for this goal/profile — evidence gap/finding: " + (coverage.reasons.join("; ") || "required scoped coverage missing") + " — required proof: fresh scoped executed command or allowed artifact evidence for each required check type (typecheck, targeted tests, lint/build as applicable, goal-declared).",
    ]
    if (malformed.length) next.push("  2. [medium] Fix malformed goal-declared verify directives (ignored, never executed): " + malformed.map((m) => `${m.raw} (${m.reason})`).join("; ") + " — required proof: valid `verify: type=... cmd=\"...\" ...` directives.")
    return fail(`Verification matrix coverage not satisfied for ${broadGoal ? "broad" : "scoped"} goal (profile ${profile}): ${coverage.reasons.join("; ") || "missing/unscoped required coverage"}.\nnext:\n${next.join("\n")}`, matrix)
  }

  if (requiredNow.length === 0) {
    // nothing required now; still record applicability/malformed for observability
    const checksEvidence: VerifyCheckEvidence[] = applicable.map((x) => ({
      id: x.def.id,
      type: x.def.type,
      ...(x.def.label ? { label: x.def.label } : {}),
      command: x.def.command,
      source: x.def.source,
      evidenceMode: x.def.evidence,
      runState: "skipped" as const,
      executionMode: "skipped" as const,
      required: false,
      scoped: x.inScope,
      scopeDecision: x.inScope ? "not required (applicable)" : "not applicable for this scope",
      pass: true,
      code: null,
      skipped: true,
      durationMs: 0,
      ...(x.def.artifactPatterns.length ? { artifactPatterns: [...x.def.artifactPatterns] } : {}),
      reason: x.inScope ? "not required" : "not applicable",
    }))
    const matrix: VerdictVerificationMatrix = {
      profile, broadGoal, pass: true, checks: checksEvidence, missing: [], coverageReasons: [],
      timing: { totalMs: 0, concurrency: clampedVerifyConcurrency(config.evaluator.verifyConcurrency), parallel: false, reused: 0, executed: 0, skipped: checksEvidence.length },
      ...(malformed.length ? { malformedGoalChecks: malformed.map((m) => ({ raw: m.raw, reason: m.reason })) } : {}),
    }
    return { result, matrix }
  }

  if (headProbe.kind === "unknown") {
    // A repository whose HEAD cannot be read proves no scoping basis: required command evidence
    // would be recorded "scoped to current checkout/HEAD" for a HEAD nobody read, and the reuse
    // cache would key it `head:none` across actual HEADs. Fail closed like the no-verifier arm.
    // A proved-none HEAD (outside a repository, unborn branch, HEAD absent) keeps the old path.
    const checksEvidence: VerifyCheckEvidence[] = applicable.map((x) => ({
      id: x.def.id,
      type: x.def.type,
      ...(x.def.label ? { label: x.def.label } : {}),
      command: x.def.command,
      source: x.def.source,
      evidenceMode: x.def.evidence,
      runState: "skipped" as const,
      executionMode: "skipped" as const,
      required: x.requiredNow,
      scoped: false,
      scopeDecision: "HEAD unknown in this repository (fail closed)",
      pass: false,
      code: null,
      skipped: true,
      durationMs: 0,
      ...(x.def.artifactPatterns.length ? { artifactPatterns: [...x.def.artifactPatterns] } : {}),
      reason: "repository HEAD could not be read (unknown, not none); required evidence cannot be proved scoped to the current HEAD",
      nextAction: `Restore a readable HEAD in this repository, then produce fresh scoped evidence for check ${x.def.id} (${x.def.type}).`,
    }))
    const missingIds = checksEvidence.filter((e) => e.required).map((e) => e.id)
    const matrix: VerdictVerificationMatrix = {
      profile,
      broadGoal,
      pass: false,
      checks: checksEvidence,
      missing: missingIds,
      coverageReasons: [],
      timing: { totalMs: 0, concurrency: clampedVerifyConcurrency(config.evaluator.verifyConcurrency), parallel: false, reused: 0, executed: 0, skipped: checksEvidence.length },
      ...(malformed.length ? { malformedGoalChecks: malformed.map((m) => ({ raw: m.raw, reason: m.reason })) } : {}),
    }
    const primary = checksEvidence.find((e) => e.required) ?? checksEvidence[0]
    if (primary) record.lastVerify = { command: primary.command, code: primary.code, at: host.deps.clock.now() }
    return fail(`Verification matrix not satisfied for ${broadGoal ? "broad" : "scoped"} goal (profile ${profile}): repository HEAD is unknown (could not be read), so required checks cannot be proved scoped to the current HEAD (fail closed).`, matrix)
  }

  const { evidence, startedAt } = await gatherVerifyEvidence(host, { record, runtime, applicable, head, transcriptText })

  const { matrix, missing } = recordVerificationOutcome(host, { record, evidence, startedAt, coverageReasons: coverage.reasons, profile, broadGoal, malformed })
  if (missing.length === 0) return { result, matrix }

  const reason = verificationDowngradeReason(host, { evidence, missing, broadGoal, profile, malformed })
  return fail(reason, matrix)
}

/**
 * Gather fresh evidence for every applicable check: skip non-required checks, resolve artifact
 * evidence and reuse cache/in-flight results, then execute the remaining commands with a capped
 * fan-out under one abort owner. Returns the indexed evidence (including internal fallbacks).
 */
async function gatherVerifyEvidence(host: VerifyHost, args: {
  record: GoalRecord
  runtime: Runtime
  applicable: readonly ApplicableVerifyCheck[]
  head: string | undefined
  transcriptText: string
}): Promise<{ evidence: VerifyCheckEvidence[]; startedAt: number }> {
  const { record, runtime, applicable, head, transcriptText } = args
  const { config } = host.deps
  const sessionID = record.sessionID
  const cache = runtime.verifyCache!.results
  const startedAt = host.deps.clock.now()
  const verifier = host.deps.verifier
  const evidenceByIndex = new Array<VerifyCheckEvidence | undefined>(applicable.length)

  // One abort controller owns the whole matrix pass: invalidate() must kill every concurrent slot, not just
  // the last one that happened to write runtime.abort. Each slot derives its signal from this controller.
  const matrixAbort = new AbortController()
  runtime.abort = matrixAbort
  const verifyOwner = host.startEvaluating(runtime)
  try {
    host.emit(record)
    // First pass: resolve non-required and artifact/either satisfaction without command execution where possible.
    const commandTasks: Array<{ idx: number; item: (typeof applicable)[number]; key: string }> = []
    const pendingByKey = new Map<string, Promise<VerifyCheckEvidence>>()
    const pendingWaiters: Array<{ idx: number; item: (typeof applicable)[number]; key: string }> = []
    for (let idx = 0; idx < applicable.length; idx++) {
      const item = applicable[idx]!
      const base = {
        id: item.def.id,
        type: item.def.type,
        ...(item.def.label ? { label: item.def.label } : {}),
        command: item.def.command,
        source: item.def.source,
        evidenceMode: item.def.evidence,
        required: item.requiredNow,
        scoped: item.inScope,
        ...(item.def.artifactPatterns.length ? { artifactPatterns: [...item.def.artifactPatterns] } : {}),
      }

      if (!item.requiredNow) {
        evidenceByIndex[idx] = {
          ...base,
          runState: "skipped",
          executionMode: "skipped",
          scopeDecision: item.inScope ? "not required for this scope" : "not applicable (when/profile)",
          pass: true,
          code: null,
          skipped: true,
          durationMs: 0,
          reason: item.inScope ? "not required" : "not applicable",
        }
        continue
      }

      // Artifact satisfaction (fresh scoped transcript/artifact evidence) when allowed.
      if (item.def.evidence === "artifact" || item.def.evidence === "either") {
        const t0 = host.deps.clock.now()
        const art = artifactEvidenceSatisfied(transcriptText, item.def.artifactPatterns)
        const artOk = art.ok
        if (artOk) {
          evidenceByIndex[idx] = {
            ...base,
            runState: "artifact",
            executionMode: "artifact",
            scopeDecision: "satisfied by fresh scoped transcript/artifact evidence",
            pass: true,
            code: null,
            durationMs: Math.max(0, host.deps.clock.now() - t0),
            parallel: false,
            artifactMatched: art.matched,
            artifactMissing: art.missing,
            tail: truncate(art.matched.join(" || "), 400),
            reason: "fresh scoped transcript/artifact evidence matched required patterns",
          }
          continue
        }
        if (item.def.evidence === "artifact") {
          evidenceByIndex[idx] = {
            ...base,
            runState: "artifact",
            executionMode: "artifact",
            scopeDecision: item.inScope ? "artifact evidence required but not satisfied/scoped" : "not applicable",
            pass: false,
            code: null,
            durationMs: Math.max(0, host.deps.clock.now() - t0),
            parallel: false,
            artifactMatched: art.matched,
            artifactMissing: art.missing,
            reason: art.missing.length ? `missing required artifact patterns in fresh scoped transcript evidence: ${art.missing.join(", ")}` : "artifact evidence not satisfied",
            nextAction: `Provide fresh scoped transcript/artifact evidence containing required patterns (${item.def.artifactPatterns.join(" || ")}) for check ${item.def.id}.`,
          }
          continue
        }
        // evidence=either: fall through to command execution if verifier available
      }

      // Command execution path (required command checks default; either-mode fallback)
      const key = checkReuseKey(item.def) + "|head:" + (head ?? "none")
      const cached = cache.get(key)
      if (cached) {
        const reused: VerifyCheckEvidence = {
          ...cached,
          id: item.def.id,
          type: item.def.type,
          ...(item.def.label ? { label: item.def.label } : {}),
          command: item.def.command,
          source: item.def.source,
          evidenceMode: item.def.evidence,
          required: item.requiredNow,
          ...(item.def.artifactPatterns.length ? { artifactPatterns: [...item.def.artifactPatterns] } : {}),
          runState: "reused",
          executionMode: cached.executionMode === "artifact" ? "reused-artifact" : "reused-command",
          reused: true,
          reusedFrom: `${cached.id}@turn${runtime.verifyCache!.turn}`,
          durationMs: 0,
          parallel: false,
        }
        evidenceByIndex[idx] = reused
        continue
      }
      if (pendingByKey.has(key)) {
        pendingWaiters.push({ idx, item, key })
        continue
      }

      if (!verifier) {
        const noVerifier: VerifyCheckEvidence = {
          ...base,
          runState: "skipped",
          executionMode: "skipped",
          scopeDecision: "no verifier available (fail closed)",
          pass: false,
          code: null,
          skipped: true,
          durationMs: 0,
          reason: "no verifier port is wired for this plugin instance (fail closed)",
          nextAction: `Run ${JSON.stringify(item.def.command)} and provide fresh scoped exit-0 evidence for check ${item.def.id} (verifier unavailable).`,
        }
        evidenceByIndex[idx] = noVerifier
        continue
      }

      // mark as pending now so identical checks later in this matrix reuse the in-flight result
      pendingByKey.set(key, Promise.resolve(undefined as unknown as VerifyCheckEvidence))
      commandTasks.push({ idx, item, key })
    }

    // Execute command checks concurrently with a cap; coalesce identical keys within this run.
    const cap = clampedVerifyConcurrency(config.evaluator.verifyConcurrency)
    let cursor = 0
    const runOne = async (slot: number) => {
      while (cursor < commandTasks.length) {
        const my = cursor++
        const task = commandTasks[my]!
        const item = task.item
        const def = item.def
        const key = task.key
        const timeoutMs = def.timeoutMs ?? config.evaluator.verifyTimeoutMs
        const started = host.deps.clock.now()
        let resolvePending!: (v: VerifyCheckEvidence) => void
        const pending = new Promise<VerifyCheckEvidence>((r) => { resolvePending = r })
        pendingByKey.set(key, pending)
        let ev: VerifyCheckEvidence
        try {
          // No wall-clock signal here: like a native agent session, the run ends on exit or caller abort
          // (matrixAbort = invalidate/user interrupt). `timeoutMs` is handed to the verifier as its
          // silence window — output keeps resetting it, so a long progressing command is never cut off.
          const run = await verifier!.verify({ command: def.command, cwd: host.directoryFor(sessionID), timeoutMs, signal: matrixAbort.signal })
          const cleaned = run.output ? stripControls(run.output).trim() : ""
          const tail = cleaned ? cleaned.split("\n").slice(-12).join("\n").slice(-1200) : undefined
          const pass = run.code === 0 && !run.timedOut
          ev = {
            id: def.id,
            type: def.type,
            ...(def.label ? { label: def.label } : {}),
            command: def.command,
            source: def.source,
            evidenceMode: def.evidence,
            runState: "executed",
            executionMode: "command",
            required: true,
            scoped: item.inScope,
            scopeDecision: pass && item.inScope ? "fresh executed command evidence scoped to current checkout/HEAD" : item.inScope ? "executed but not satisfied" : "unscoped for this goal/profile",
            pass: pass && item.inScope,
            code: run.code ?? null,
            ...(run.timedOut ? { timedOut: true } : {}),
            ...(tail ? { tail } : {}),
            durationMs: Math.max(0, host.deps.clock.now() - started),
            parallel: cap > 1 && commandTasks.length > 1,
            concurrency: slot,
            ...(def.artifactPatterns.length ? { artifactPatterns: [...def.artifactPatterns] } : {}),
            ...(pass && item.inScope ? {} : {
              reason: !item.inScope
                ? "unscoped for this goal/profile"
                : run.timedOut
                  ? `no output for ${formatDuration(timeoutMs)} (inactivity timeout)`
                  : `exit ${run.code ?? "unknown"}`,
              nextAction: `Satisfy required verification check ${def.id} (${def.type}) with a fresh scoped command: run ${JSON.stringify(def.command)} at current HEAD and fix failures until exit 0.`,
            }),
          }
        } catch (error) {
          if (matrixAbort.signal.aborted) throw error
          ev = {
            id: def.id,
            type: def.type,
            ...(def.label ? { label: def.label } : {}),
            command: def.command,
            source: def.source,
            evidenceMode: def.evidence,
            runState: "executed",
            executionMode: "command",
            required: true,
            scoped: item.inScope,
            scopeDecision: "command execution failed (fail closed)",
            pass: false,
            code: null,
            durationMs: Math.max(0, host.deps.clock.now() - started),
            parallel: cap > 1 && commandTasks.length > 1,
            concurrency: slot,
            ...(def.artifactPatterns.length ? { artifactPatterns: [...def.artifactPatterns] } : {}),
            reason: `verification failed to run: ${errorMessage(error)}`,
            nextAction: `Run ${JSON.stringify(def.command)} successfully at current HEAD and provide fresh scoped exit-0 evidence for check ${def.id}.`,
          }
        }
        cache.set(key, ev)
        evidenceByIndex[task.idx] = ev
        resolvePending!(ev)
      }
    }
    if (commandTasks.length > 0) {
      const workers = Array.from({ length: Math.min(cap, commandTasks.length) }, (_, slot) => runOne(slot + 1))
      await Promise.all(workers)
    }
    if (pendingWaiters.length > 0) {
      for (const waiter of pendingWaiters) {
        const baseEv = await (pendingByKey.get(waiter.key) ?? Promise.resolve(cache.get(waiter.key)!))
        const reused: VerifyCheckEvidence = {
          ...baseEv,
          id: waiter.item.def.id,
          type: waiter.item.def.type,
          ...(waiter.item.def.label ? { label: waiter.item.def.label } : {}),
          command: waiter.item.def.command,
          source: waiter.item.def.source,
          evidenceMode: waiter.item.def.evidence,
          required: waiter.item.requiredNow,
          ...(waiter.item.def.artifactPatterns.length ? { artifactPatterns: [...waiter.item.def.artifactPatterns] } : {}),
          runState: "reused",
          executionMode: baseEv.executionMode === "artifact" ? "reused-artifact" : "reused-command",
          reused: true,
          reusedFrom: `${baseEv.id}@turn${runtime.verifyCache!.turn}`,
          durationMs: 0,
          parallel: false,
        }
        evidenceByIndex[waiter.idx] = reused
      }
    }
  } finally {
    if (runtime.abort === matrixAbort) runtime.abort = undefined
    host.finishEvaluating(runtime, verifyOwner)
  }

  const evidence = evidenceByIndex.map((e, i) => e ?? ({
    id: applicable[i]!.def.id,
    type: applicable[i]!.def.type,
    command: applicable[i]!.def.command,
    source: applicable[i]!.def.source,
    evidenceMode: applicable[i]!.def.evidence,
    runState: "skipped" as const,
    executionMode: "skipped" as const,
    required: applicable[i]!.requiredNow,
    scoped: false,
    scopeDecision: "missing evaluation result",
    pass: false,
    code: null,
    skipped: true,
    durationMs: 0,
    reason: "internal: no evidence produced",
    nextAction: `Re-run required verification for check ${applicable[i]!.def.id}.`,
  }))

  return { evidence, startedAt }
}

/** Build the verdict trail: missing ids, timing summary, matrix and the record's last-verify stamps. */
function recordVerificationOutcome(host: VerifyHost, args: {
  record: GoalRecord
  evidence: readonly VerifyCheckEvidence[]
  startedAt: number
  coverageReasons: readonly string[]
  profile: string
  broadGoal: boolean
  malformed: readonly { raw: string; reason: string }[]
}): { matrix: VerdictVerificationMatrix; missing: string[] } {
  const { record, evidence, startedAt, coverageReasons, profile, broadGoal, malformed } = args
  const { config } = host.deps
  // Recompute from the final evidence so skipped/reused/executed counts stay accurate after fallbacks.
  const reusedCount = evidence.filter((e) => e.reused).length
  const executedCount = evidence.filter((e) => e.runState === "executed" || e.runState === "artifact").length
  const skippedCount = evidence.filter((e) => e.runState === "skipped").length
  const missing = evidence.filter((e) => e.required && (!e.pass || !e.scoped)).map((e) => e.id)
  const totalMs = Math.max(0, host.deps.clock.now() - startedAt)
  const timing = {
    totalMs,
    concurrency: clampedVerifyConcurrency(config.evaluator.verifyConcurrency),
    parallel: evidence.some((e) => e.parallel),
    reused: reusedCount,
    executed: executedCount,
    skipped: skippedCount,
  }
  const matrix: VerdictVerificationMatrix = {
    profile,
    broadGoal,
    pass: missing.length === 0,
    checks: evidence,
    missing,
    coverageReasons,
    timing,
    ...(malformed.length ? { malformedGoalChecks: malformed.map((m) => ({ raw: m.raw, reason: m.reason })) } : {}),
  }

  const primary = evidence.find((e) => e.required) ?? evidence[0]
  if (primary) {
    record.lastVerify = {
      command: primary.command,
      code: primary.code,
      ...(primary.timedOut ? { timedOut: true } : {}),
      ...(primary.tail ? { tail: primary.tail } : {}),
      at: host.deps.clock.now(),
    }
  }
  record.lastVerification = { ...matrix, at: host.deps.clock.now() }
  return { matrix, missing }
}

/** Assemble the downgrade reason from failed/unscoped evidence for the evaluator's next turn. */
function verificationDowngradeReason(_host: VerifyHost, args: {
  evidence: readonly VerifyCheckEvidence[]
  missing: readonly string[]
  broadGoal: boolean
  profile: string
  malformed: readonly { raw: string; reason: string }[]
}): string {
  const { evidence, missing, broadGoal, profile, malformed } = args
  const problems = evidence.filter((e) => e.required && (!e.pass || !e.scoped))
  const lines = problems.map((e, i) => {
    const detail = e.reason ?? (e.pass ? "scoping insufficient" : "not satisfied")
    const mode = e.executionMode ?? e.runState
    const src = e.source ?? "configured"
    const timingInfo = e.durationMs !== undefined ? `, ${e.durationMs}ms` : ""
    const reuseInfo = e.reused ? " reused" : e.parallel ? " parallel" : ""
    const out = e.tail ? `; output/evidence: ${truncate(e.tail, 160)}` : ""
    const action = e.nextAction ?? `Provide fresh scoped ${e.evidenceMode === "artifact" ? "transcript/artifact" : "command"} evidence for check ${e.id}.`
    return `  ${i + 1}. [high/risk] ${e.id} (${e.type}, source=${src}, mode=${mode}${reuseInfo}${timingInfo}) — evidence gap/finding: ${detail}${e.scoped ? "" : ", unscoped"}; scope: ${e.scopeDecision ?? "n/a"}; command ${JSON.stringify(e.command)}${out} — required proof: ${e.evidenceMode === "artifact" ? "fresh scoped transcript/artifact evidence matching required patterns" : "fresh executed command with exit 0 and scoped output at current HEAD"}; next action: ${action}`
  })
  if (malformed.length) {
    lines.push(`  ${lines.length + 1}. [medium] malformed goal-declared verify directives ignored (never executed): ${malformed.map((m) => `${m.raw} (${m.reason})`).join("; ")} — next action: fix directive syntax so checks can be merged deterministically.`)
  }
  const reason = `Verification matrix did not pass for ${broadGoal ? "broad" : "scoped"} goal (profile ${profile}); missing/unscoped/failed required checks: ${missing.join(", ")}. Deterministic coverage enforced (rubric-independent).\nnext:\n${lines.join("\n")}`
  return reason
}
