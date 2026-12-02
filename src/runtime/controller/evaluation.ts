// Turn evaluation: the judge → gate → verdict pipeline, the deferral/check-in machinery, and the
// failure/abstention recovery paths. Extracted from the state machine as free functions over a host that
// exposes the maps, the persistence primitives and the terminal transitions the pipeline dispatches into.
import { MAX_BUSY_RETRIES } from "../../core/foundation/config.ts"
import { errorMessage, isUsageLimitError, retryDelayMs, type Classified } from "../../core/errors/index.ts"
import { ABSTENTION_REASON, evaluationAbstention } from "../../core/judging/evaluation-gate.ts"
import { diffUsage, formatDuration, truncate } from "../../core/ui/format.ts"
import { isAlreadySatisfiedLanding } from "../../core/judging/verdict.ts"
import * as Prompt from "../../core/prompts.ts"
import { currentHead } from "../../core/evidence/verify-matrix.ts"
import {
  boundVerdictHistory,
  type CommitPolicy,
  type GoalRecord,
  type GoalStatus,
  type NoticeKind,
  type NoticeLevel,
  type PauseCause,
  type UsageSnapshot,
  type VerdictEntry,
  type VerdictVerificationMatrix,
} from "../../core/foundation/types.ts"
import type { BackgroundWork, EvaluationResult } from "../ports.ts"
import { FAILURE_SIGNATURE_REPEAT_THRESHOLD, failureEscalationReason, persistFailureDiagnosticArtifact, recognizeNoProgress, strategyForRepeat } from "../../core/judging/failure-signature.ts"
import { resolveProjectRoot } from "../../core/coordinator/git.ts"
import { ABSTENTION_RETRY_MS, backoffMs, MAX_ABSTENTION_RETRIES, MAX_CHECKIN_BACKOFF_FACTOR, PAUSE_RETRY_MS, RETRY_BASE_MS, REEVALUATE_BASE_MS } from "./loop.ts"
import { handleUnusableVerdict } from "./evaluation-failure.ts"
import { PRODUCING_CONDITION } from "./verdict.ts"
import type { ControllerDeps, Runtime } from "./state.ts"
import { verifyMet, type VerifyHost } from "./verify.ts"
/**
 * The subset of `GoalController` the evaluation pipeline reaches back into: the maps, the persistence
 * primitives it commits/publishes through, the read helpers it folds evidence with, and the terminal
 * transitions it dispatches into. Passed explicitly so the pipeline can live as free functions.
 */
export interface EvalHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly running: Set<string>
  isDisposed(): boolean
  // records
  directoryFor(sessionID: string): string
  bestEffort<T>(read: Promise<T>, scope: string, extra?: Record<string, unknown>): Promise<T | undefined>
  contextSize(sessionID: string): Promise<number | undefined>
  contextLimit(sessionID: string): Promise<number | undefined>
  commitForSession(sessionID: string): CommitPolicy
  // persistence
  commit(record: GoalRecord): Promise<void>
  emit(record: GoalRecord): void
  notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string): void
  stale(record: GoalRecord, runtime: Runtime, epoch: number): boolean
  schedule(runtime: Runtime, ms: number, callback: () => void): void
  scheduleVerdictRecovery(runtime: Runtime, ms: number, callback: () => void): void
  startEvaluating(runtime: Runtime): object
  finishEvaluating(runtime: Runtime, owner: object): void
  clearDeferred(runtime: Runtime, record?: GoalRecord): void
  // learning
  recentLearningsForPrompt(record: GoalRecord): string | undefined
  writeLearningTurnVerdict(record: GoalRecord, entry: VerdictEntry): void
  // terminal transitions that stay on the facade
  settleTerminal(
    record: GoalRecord,
    status: Exclude<GoalStatus, "active" | "paused">,
    input: { kind: NoticeKind; level: NoticeLevel; title: string; reason?: string; iterations?: number },
  ): Promise<void>
  pause(record: GoalRecord, reason: string, cause: PauseCause): Promise<void>
  continueWith(record: GoalRecord, input: { text: string; description: string; turn: number }): Promise<void>
}

export async function evaluate(
  host: EvalHost,
  record: GoalRecord,
  runtime: Runtime,
  epoch: number,
  tools: number,
  ownerInFlight: boolean,
): Promise<void> {
  const { clock, session } = host.deps
  // A check-in armed while the turn was deferred on background work must not survive into evaluation: when it
  // fires mid-judge it sends a "still waiting" steer that wakes the parent before the verdict lands. Disarm it
  // on every evaluation path — turn end, busy-check fallback, background drain, restore — so no stale wake
  // timer outlives the deferral.
  disarmEvaluationTimer(host, runtime)
  const sessionID = record.sessionID
  // No verdict may settle a goal while its background work is still in flight. The turn-end gate can be
  // bypassed (busy-check retries exhaust, events land late, a restore resumes a pending evaluation), so
  // re-check at the acceptance boundary: a `met` waits here until every subagent/shell has drained.
  const work = await host.deps.background.busy(sessionID).catch((error): BackgroundWork | undefined => {
    host.deps.log.warn("goal busy check failed; will retry", { sessionID, error: errorMessage(error) })
    return undefined
  })
  if (host.stale(record, runtime, epoch)) {
    preserveToolsOnStaleDrop(host, record, runtime, tools, "before evaluation busy check")
    return
  }
  if (!work) {
    runtime.carriedToolCalls += tools
    ensureDeferredState(host, record, runtime)
    scheduleBusyRetry(host, record, runtime)
    return
  }
  if (work.subagents + work.shells > 0) return defer(host, record, runtime, work, tools)
  // Earliest in-repo guard. An incomplete request (empty condition, sessions still active) must not even
  // write the pending marker, let alone settle a turn: this runs before the marker below.
  const earlyAbstention = evaluationAbstention({ condition: record.condition, activeSessions: false })
  if (earlyAbstention) {
    host.deps.log.info("goal evaluation deferred", { sessionID, abstention: earlyAbstention, reason: ABSTENTION_REASON[earlyAbstention] })
    host.emit(record)
    return
  }
  const turn = record.turns + 1
  const stall = tools > 0 ? 0 : record.stall + 1
  // Persist the owed step BEFORE any await or generation: a shutdown mid-evaluation aborts the in-memory
  // controller and leaves no runtime state to resume. This additive marker survives store.flush() on dispose.
  record.pendingEvaluation = { turn, tools, condition: record.condition, phase: "evaluate", at: clock.now() }
  void host.commit(record)
  const [usage, ctxSize, ctxLimit] = await Promise.all([
    host.bestEffort(session.usage(sessionID), "usage", { sessionID }),
    host.contextSize(sessionID),
    host.contextLimit(sessionID),
  ])
  // Per-turn spend: the delta against the previous reading (the arm-time reading seeds the first turn).
  // Runtime-local — after a restore there is no previous reading, so the verdict carries no spend.
  const turnSpend = usage && runtime.turnUsage ? diffUsage(usage, runtime.turnUsage) : undefined
  if (usage) runtime.turnUsage = usage
  if (host.stale(record, runtime, epoch)) {
    delete record.pendingEvaluation
    void host.commit(record)
    logStaleDrop(host, record, runtime, epoch, "before evaluation")
    return
  }
  const spendSinceBaseline = usage ? diffUsage(usage, record.baseline) : undefined
  runtime.figures = {
    ...(spendSinceBaseline !== undefined ? { spend: spendSinceBaseline } : {}),
    ...(ctxSize !== undefined ? { contextSize: ctxSize } : {}),
    ...(ctxLimit !== undefined ? { contextLimit: ctxLimit } : {}),
  }
  const abort = new AbortController()
  runtime.abort = abort
  const evalOwner = host.startEvaluating(runtime)
  let result: EvaluationResult
  try {
    host.emit(record)
    result = await host.deps.evaluator.evaluate({
      sessionID,
      condition: record.condition,
      turn,
      elapsedMs: clock.now() - record.startedAt,
      ...(spendSinceBaseline !== undefined ? { spend: spendSinceBaseline } : {}),
      commit: host.commitForSession(sessionID),
      ownerInFlight,
      signal: abort.signal,
    })
  } catch (error) {
    if (abort.signal.aborted || host.stale(record, runtime, epoch)) {
      if (!abort.signal.aborted) {
        // Superseded by a newer execution: that turn's own evaluate() will stamp a fresh marker.
        delete record.pendingEvaluation
        void host.commit(record)
        logStaleDrop(host, record, runtime, epoch, "evaluator failed but stale")
      }
      // Aborted (shutdown / interrupt): keep the marker. dispose() flushes it and restore() resumes it.
      return
    }
    host.finishEvaluating(runtime, evalOwner)
    return evaluationFailed(host, record, runtime, tools, error)
  } finally {
    if (runtime.abort === abort) runtime.abort = undefined
    host.finishEvaluating(runtime, evalOwner)
  }
  if (host.stale(record, runtime, epoch)) {
    logStaleDrop(host, record, runtime, epoch, "after evaluation verdict")
    // An injected wake (a child report) bumps the epoch while the judge is running. The verdict is already
    // in hand: dropping it stranded the goal on `active` with its previous not_met forever. Park a guarded
    // re-land for a plumbing-only wake, but GATE it first so a zero-tool downgrade or a failed verification
    // cannot be bypassed by the wake.
    const gatedEarly = await gateCandidateVerdict(host, record, runtime, epoch, tools, turn, result)
    recoverStaleVerdict(host, record, runtime, tools, turn, stall, gatedEarly.result, turnSpend, record.directory, gatedEarly.matrix)
    return
  }

  // The gate abstained: no judge child was spawned and no verdict text exists. Drop the marker written before
  // the evaluator call so the goal's durable state is byte-for-byte unchanged, and wait for the next
  // finished-turn boundary where condition + fresh evidence are present.
  if (result.abstain) {
    delete record.pendingEvaluation
    void host.commit(record)
    host.deps.log.info("goal evaluation deferred", { sessionID, abstention: result.abstain, reason: ABSTENTION_REASON[result.abstain] })
    host.emit(record)
    // The judge was withheld because workers are still running. Arm the same deferral the busy gate uses, so
    // their drain re-runs THIS turn's evaluation; otherwise the turn is dropped and the goal waits for a new
    // parent prompt that may never arrive.
    if (result.abstain === "active-sessions") {
      const work = await host.bestEffort(host.deps.background.busy(sessionID), "busy check", { sessionID })
      if (host.stale(record, runtime, epoch)) return
      if (!work) {
        runtime.carriedToolCalls += tools
        ensureDeferredState(host, record, runtime)
        scheduleBusyRetry(host, record, runtime)
      } else if (work.subagents + work.shells > 0) {
        defer(host, record, runtime, work, tools)
      } else {
        // They drained between the gate and this check: judge the same turn now instead of waiting.
        // Same trigger as the call above — propagate its owner-in-flight signal rather than forcing one.
        await evaluate(host, record, runtime, ++runtime.epoch, tools, ownerInFlight)
      }
      return
    }
    // Evidence abstentions are timing, not a final answer: the finished turn's last reply can land after the
    // gate's short settle window. Re-read the transcript on a short bounded timer so the goal is judged
    // without a new user prompt. `empty-condition` and `nested-headless` are deliberate permanent abstentions.
    if (result.abstain === "no-fresh-evidence" || result.abstain === "parent-active-no-summary") {
      const attempt = runtime.abstentionRetries ?? 0
      if (attempt < MAX_ABSTENTION_RETRIES) {
        runtime.abstentionRetries = attempt + 1
        host.schedule(runtime, ABSTENTION_RETRY_MS, () => {
          void evaluate(host, record, runtime, ++runtime.epoch, tools, true).catch((error) =>
            host.deps.log.error("abstention re-evaluation failed", { sessionID, error: errorMessage(error) }))
        })
      }
    }
    return
  }

  const gated = await gateCandidateVerdict(host, record, runtime, epoch, tools, turn, result)
  result = gated.result
  if (gated.stale) {
    // A wake bumped the epoch while verifyMet awaited. Recover the gated verdict, not the raw candidate.
    recoverStaleVerdict(host, record, runtime, tools, turn, stall, result, turnSpend, record.directory, gated.matrix)
    return
  }

  const verdictEntry = landVerdict(host, record, tools, turn, stall, result, turnSpend, gated.matrix)

  await dispatchPostVerdict(host, record, tools, turn, stall, result, verdictEntry)
}

/**
 * Persist a computed verdict onto the record in one shot. Shared by the normal landing and the
 * stale-epoch recovery so both paths write the same fields, history entry and learning trail.
 */
export function landVerdict(
  host: EvalHost,
  record: GoalRecord,
  tools: number,
  turn: number,
  stall: number,
  result: EvaluationResult,
  turnSpend: UsageSnapshot | undefined,
  verificationMatrix: VerdictVerificationMatrix | undefined,
): VerdictEntry {
  record.turns = turn
  record.stall = stall
  record.verdict = result.verdict
  // An empty reason means no reason key, not an own property holding undefined.
  if (result.reason) record.reason = result.reason
  else delete record.reason
  // Stamp the HEAD sha the verdict lands on so the why ledger points at a commit the reader can inspect.
  const shaAtEvaluation = currentHead(host.directoryFor(record.sessionID))
  // Legacy single-check evidence remains for compatibility; matrix evidence records every required check.
  const verifyEvidence = verificationMatrix && record.lastVerify
    ? { command: record.lastVerify.command, code: record.lastVerify.code, ...(record.lastVerify.timedOut ? { timedOut: true } : {}), ...(record.lastVerify.tail ? { tail: record.lastVerify.tail } : {}) }
    : undefined
  const verdictEntry: VerdictEntry = {
    turn, verdict: result.verdict, reason: result.reason, at: host.deps.clock.now(), toolCalls: tools,
    ...(turnSpend ? { spend: turnSpend } : {}),
    ...(shaAtEvaluation ? { sha: shaAtEvaluation } : {}),
    ...(verifyEvidence ? { verify: verifyEvidence } : {}),
    ...(verificationMatrix ? { verification: verificationMatrix } : {}),
  }
  record.history.push(verdictEntry)
  // Verdict-trail retention cap: the persisted record stays bounded no matter how long the session runs.
  const historyBound = boundVerdictHistory(record.history)
  if (historyBound.dropped > 0) {
    record.history = historyBound.retained
    record.historyDropped = (record.historyDropped ?? 0) + historyBound.dropped
    host.deps.log.info("verdict trail retention cap: dropped oldest evaluated-turn records", { sessionID: record.sessionID, dropped: historyBound.dropped, retained: historyBound.retained.length, totalDropped: record.historyDropped })
  }
  host.writeLearningTurnVerdict(record, verdictEntry)
  return verdictEntry
}

/**
 * The judge can finish after an injected wake bumped the epoch. Every other stale-drop site schedules
 * recovery; this one used to discard the verdict, leaving the goal `active` with its prior not_met.
 * If the record is still ours, active and has not landed this turn already, re-land the verdict we
 * already computed under a fresh epoch and dispatch from it.
 */
export function recoverStaleVerdict(
  host: EvalHost,
  record: GoalRecord,
  runtime: Runtime,
  tools: number,
  turn: number,
  stall: number,
  result: EvaluationResult,
  turnSpend: UsageSnapshot | undefined,
  directory: string,
  verificationMatrix?: VerdictVerificationMatrix,
): void {
  if (host.isDisposed() || host.goals.get(record.sessionID) !== record || record.status !== "active") return
  // A real supersession (new user turn, directory move) must win. Defer the re-land by one retry window.
  if (record.turns >= turn || record.directory !== directory || runtime.verdictRecovery !== undefined) return
  host.scheduleVerdictRecovery(runtime, RETRY_BASE_MS, () => {
    if (host.isDisposed() || host.goals.get(record.sessionID) !== record || record.status !== "active") return
    if (record.turns >= turn || record.directory !== directory) return
    if (runtime.evaluating) return
    delete record.pendingEvaluation
    void host.commit(record)
    const verdictEntry = landVerdict(host, record, tools, turn, stall, result, turnSpend, verificationMatrix)
    host.deps.log.info("recovered stale evaluation verdict", { sessionID: record.sessionID, turn, verdict: result.verdict })
    ++runtime.epoch
    void dispatchPostVerdict(host, record, tools, turn, stall, result, verdictEntry)
      .catch((error) => host.deps.log.error("stale verdict recovery failed", { sessionID: record.sessionID, error: errorMessage(error) }))
  })
}

/** Clear a check-in timer left armed by a deferral before the verdict can land. */
export function disarmEvaluationTimer(host: EvalHost, runtime: Runtime): void {
  const { clock } = host.deps
  if (runtime.timer !== undefined) {
    clock.clearTimeout(runtime.timer)
    runtime.timer = undefined
  }
}

/** Apply the zero-tool downgrade and the verification gate to a candidate verdict. */
export async function gateCandidateVerdict(
  host: EvalHost,
  record: GoalRecord,
  runtime: Runtime,
  epoch: number,
  tools: number,
  turn: number,
  result: EvaluationResult,
): Promise<{ result: EvaluationResult; matrix?: VerdictVerificationMatrix; stale: boolean }> {
  // A met verdict on a turn with zero tool calls, where the condition names production of a thing, is not a
  // verdict — it is state inspection. Downgrade to not_met; the next turn re-attempts with tools in hand.
  // An already-satisfied landing that names a concrete `next:` gap is the sanctioned forward-pointer path
  // (core/verdict.ts · applyForwardPointerGate), not state inspection posing as work — exempt it.
  if (result.verdict === "met" && tools === 0 && turn === 1 && record.history.length === 0 && PRODUCING_CONDITION.test(record.condition) && !isAlreadySatisfiedLanding(result.reason)) {
    result = {
      verdict: "not_met" as const,
      reason: "no evidence of work toward the condition, only state inspection (zero tool calls this turn; the condition names production of a thing).",
    }
  }

  // Verifier, not transcriber: a candidate met verdict is accepted only when the applicable verification
  // matrix passes with fresh, scoped command evidence. Missing/unscoped required verification downgrades to not_met.
  let verificationMatrix: VerdictVerificationMatrix | undefined
  if (result.verdict === "met") {
    const verified = await verifyMet(verifyHost(host), record, runtime, result)
    result = verified.result
    verificationMatrix = verified.matrix
    // A wake may bump the epoch while verification awaited. Return the ALREADY GATED result with a stale flag.
    if (host.stale(record, runtime, epoch)) return { result, matrix: verificationMatrix, stale: true }
  }
  return { result, matrix: verificationMatrix, stale: false }
}

/** Settle the durable verdict and dispatch its terminal, guard or continuation step. */
export async function dispatchPostVerdict(
  host: EvalHost,
  record: GoalRecord,
  tools: number,
  turn: number,
  stall: number,
  result: EvaluationResult,
  verdictEntry: VerdictEntry,
): Promise<void> {
  const { config, clock } = host.deps
  const sessionID = record.sessionID
  const retriesBeforeVerdict = record.retries
  record.retries = 0
  if (result.verdict === "met") {
    void host.settleTerminal(record, "achieved", {
      kind: "achieved",
      level: "success",
      title: `Goal achieved in ${turn} turn${turn === 1 ? "" : "s"}`,
      reason: result.reason,
    })
    host.deps.log.info("goal achieved", { sessionID, turn, elapsedMs: clock.now() - record.startedAt })
    // Terminal: a met verdict on a plain goal ends the run. Returning here is load-bearing.
    return
  }
  if (result.verdict === "impossible") {
    void host.settleTerminal(record, "impossible", {
      kind: "impossible",
      level: "error",
      title: "Goal judged impossible",
      reason: result.reason,
    })
    host.deps.log.info("goal impossible", { sessionID, turn })
    // Terminal: same fall-through hazard as the met branch above.
    return
  }
  if (config.maxTurns > 0 && turn >= config.maxTurns) {
    return host.pause(record, `Reached the ${config.maxTurns}-turn safety limit.`, "cap")
  }
  if (stall >= config.stallTurns && config.stallTurns > 0) {
    return host.pause(record, `No progress: ${stall} turns in a row without tool use.`, "stall")
  }
  if (result.verdict === "not_met" && record.status === "active") {
    const detected = recognizeNoProgress({
      info: { ...verdictEntry, verdict: "not_met" as const },
      history: record.history.slice(0, -1),
      tools,
      retries: retriesBeforeVerdict,
      stall,
    })
    if (detected) {
      const escalation = failureEscalationReason(detected)
      const diagnostic = persistFailureDiagnosticArtifact({
        // Same anchoring rule as the learning journal: repo root for a subfolder, directory itself outside a repo.
        directory: resolveProjectRoot(host.directoryFor(sessionID)),
        detected,
        escalationReason: escalation,
        info: { ...verdictEntry, verdict: "not_met" as const },
        turn,
        sessionID,
        goalID: record.id,
        condition: record.condition,
      })
      const rotation = strategyForRepeat(detected)
      host.deps.log.warn("repeated failure signature escalated", { sessionID, turn, count: detected.count, kind: detected.kind, signature: detected.signature, strategy: rotation.strategy, ...(diagnostic ? { diagnostic } : {}) })
      // A recurring failure means the last approach did not close the gap. Keep the goal active and steer the
      // worker onto a different strategy instead of pausing — the same proactive path for every signature kind.
      if (detected.count === FAILURE_SIGNATURE_REPEAT_THRESHOLD) {
        host.notify(sessionID, "loop", "warning", "Repeated failure — rotating strategy", `${detected.summary} The goal keeps running with a different approach; see the diagnostic artifact for the evidence.`)
      }
      record.pendingEvaluation = { turn, tools, condition: record.condition, phase: "continue", at: clock.now() }
      host.commit(record)
      // A user turn already started: it gets evaluated when it ends, so don't stack a continuation on it.
      if (host.running.has(sessionID)) return
      if (record.status !== "active") return
      await host.continueWith(record, {
        text: Prompt.strategyEscalation({
          condition: record.condition,
          turn: turn + 1,
          reason: result.reason,
          count: detected.count,
          kind: detected.kind,
          summary: detected.summary,
          strategy: rotation.strategy,
          signals: detected.signals,
          ...(diagnostic ? { diagnostic } : {}),
          learnings: host.recentLearningsForPrompt(record),
        }, host.commitForSession(sessionID)),
        description: `goal · turn ${turn + 1} · rotate strategy · ${truncate(detected.summary, 70)}`,
        turn: turn + 1,
      })
      return
    }
  }
  // The verdict is durable; the post-turn steer is still owed. Flip the resume marker to "continue" in
  // the same commit so a restart between here and the synthetic dispatch re-sends the steer.
  record.pendingEvaluation = { turn, tools, condition: record.condition, phase: "continue", at: clock.now() }
  host.commit(record)
  // A user turn already started: it gets evaluated when it ends, so don't stack a continuation on it.
  if (host.running.has(sessionID)) return
  if (record.status !== "active") return
  await host.continueWith(record, {
    text: Prompt.continuation({ condition: record.condition, turn: turn + 1, reason: result.reason, learnings: host.recentLearningsForPrompt(record) }, host.commitForSession(sessionID)),
    description: `goal \u00B7 turn ${turn + 1} \u00B7 ${truncate(result.reason || "not met yet", 90)}`,
    turn: turn + 1,
  })
}

/**
 * Bind `this` to the free-function verification routines: they receive exactly the controller
 * capabilities they use, keeping `verify.ts` decoupled from the class.
 */
export function verifyHost(host: EvalHost): VerifyHost {
  return {
    deps: host.deps,
    directoryFor: (sessionID) => host.directoryFor(sessionID),
    notify: (sessionID, kind, level, title, body) => host.notify(sessionID, kind, level, title, body),
    startEvaluating: (rt) => host.startEvaluating(rt),
    finishEvaluating: (rt, owner) => host.finishEvaluating(rt, owner),
    emit: (record) => host.emit(record),
  }
}

export function evaluationFailed(host: EvalHost, record: GoalRecord, runtime: Runtime, tools: number, error: unknown): void {
  const { log } = host.deps
  log.warn("goal evaluation failed", { sessionID: record.sessionID, error: errorMessage(error) })
  // An unreadable/foreign report or a judge the user cancelled is not a `not_met` to continue from: pause with
  // the diagnostic instead of re-arming the worker against a judge that cannot be repaired.
  if (handleUnusableVerdict(host, record, error)) return
  const usageLimit = isUsageLimitError(error)
  record.retries++
  // A free-tier usage/rate limit is provider/account state, not a fault another retry from this session can
  // clear. PAUSE the goal and wait for a user message to resume.
  if (usageLimit) {
    const reason = `Free usage limit reached — the judge child hit the provider's quota. Set a separate evaluator.model or wait for the quota window to reset, then send a message to resume.`
    void host.pause(record, reason, "usage_limit")
    return
  }
  if (host.deps.config.maxRetries > 0 && record.retries >= host.deps.config.maxRetries) {
    const reason = `Goal failed after ${record.retries} consecutive evaluator failures (last: ${truncate(errorMessage(error), 120)}). Lower evaluator.timeoutMs, check provider connectivity, or raise maxRetries.`
    record.failureLabel = "evaluator retries exhausted"
    void host.settleTerminal(record, "failed", { kind: "failed", level: "error", title: "Goal failed", reason })
    return
  }
  const delay = backoffMs(REEVALUATE_BASE_MS, 3, record.retries - 1)
  host.commit(record)
  host.notify(record.sessionID, "retry", "warning", "Goal still active", `Evaluator failed (${truncate(errorMessage(error), 120)}); retrying in ${formatDuration(delay)}.`)
  host.schedule(runtime, delay, () => {
    if (host.goals.get(record.sessionID) !== record || record.status !== "active" || host.running.has(record.sessionID)) return
    void evaluate(host, record, runtime, ++runtime.epoch, tools, true).catch((e) => log.error("re-evaluation failed", { error: errorMessage(e) }))
  })
}

export function handleFailure(host: EvalHost, record: GoalRecord, runtime: Runtime, failure: Classified, providerDetail = ""): void {
  const detail = providerDetail.trim()
  if (failure.kind === "fatal") {
    const reason = `Goal failed after an unrecoverable error: ${failure.label}${detail ? ` — ${detail}` : ""}. Run /goal again to continue.`
    record.failureLabel = failure.label
    void host.settleTerminal(record, "failed", { kind: "failed", level: "error", title: "Goal failed", reason })
    return
  }
  record.retries++
  if (failure.kind !== "pause" && host.deps.config.maxRetries > 0 && record.retries >= host.deps.config.maxRetries) {
    const reason = `Goal failed after ${record.retries} consecutive execution failures (last: ${failure.label}). Check provider status or raise maxRetries.`
    record.failureLabel = "execution retries exhausted"
    void host.settleTerminal(record, "failed", { kind: "failed", level: "error", title: "Goal failed", reason })
    return
  }
  // Rate/usage-limit windows clear on their own, so a fixed long backoff beats burning evaluations;
  // transient errors use capped exponential backoff. Both retry forever.
  const fallback = failure.kind === "pause" ? PAUSE_RETRY_MS : backoffMs(RETRY_BASE_MS, 4, record.retries - 1)
  const delay = retryDelayMs(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }, fallback)
  host.commit(record)
  // The provider's own sentence rides verbatim; the label is only the short tag.
  const summary = detail ? `${failure.label}: ${detail}` : failure.label
  host.notify(record.sessionID, "retry", "warning", "Goal still active", `Turn failed (${summary}); retrying in ${formatDuration(delay)}.`)
  host.schedule(runtime, delay, () => {
    if (host.goals.get(record.sessionID) !== record || record.status !== "active" || host.running.has(record.sessionID)) return
    void host.continueWith(record, {
      text: Prompt.retry({ condition: record.condition, label: failure.label, learnings: host.recentLearningsForPrompt(record) }, host.commitForSession(record.sessionID)),
      description: `goal \u00B7 retry ${record.retries}`,
      turn: record.turns + 1,
    }).catch((e) => host.deps.log.error("retry continuation failed", { error: errorMessage(e) }))
  })
}

/** Background work is running: skip this evaluation and arm an idle check-in (30m, then x2 up to x4). */
export function defer(host: EvalHost, record: GoalRecord, runtime: Runtime, work: BackgroundWork, tools: number): void {
  const { clock } = host.deps
  runtime.carriedToolCalls += tools
  const firstDefer = runtime.deferredSince === undefined
  runtime.deferredSince ??= clock.now()
  if (firstDefer) {
    // Persist the deferral on the record so a restart/plugin reload restores the `waiting` paint.
    record.waitingSince = runtime.deferredSince
  }
  // The pill names what the parent is waiting on. Set the twin BEFORE commit/emit: both snapshot the record
  // synchronously, so assigning afterwards would persist and paint a count-less wait.
  const countChanged = record.waitingSubagents !== work.subagents
  if (countChanged) record.waitingSubagents = work.subagents
  if (firstDefer || countChanged) void host.commit(record)
  armCheckin(host, record, runtime, work)
}

/**
 * Arm the next idle check-in for a deferred turn. `defer()` uses it for the first check-in; `checkin()` re-arms
 * through it while a judge/planner is still in flight, so the check waits for completion instead of firing
 * prematurely on a long-running task. Falls back to `now` when the deferral has already been cleared.
 */
export function armCheckin(host: EvalHost, record: GoalRecord, runtime: Runtime, previous: BackgroundWork): void {
  const { config, clock } = host.deps
  if (config.checkinMinutes === 0 || record.checkins >= config.maxIdleCheckins) return
  const interval = config.checkinMinutes * 60_000 * Math.min(2 ** record.checkins, MAX_CHECKIN_BACKOFF_FACTOR)
  const due = (runtime.lastCheckinAt ?? runtime.deferredSince ?? clock.now()) + interval
  host.schedule(runtime, Math.max(0, due - clock.now()), () => void checkin(host, record, runtime, previous).catch((e) => host.deps.log.error("goal check-in failed", { error: errorMessage(e) })))
}

export async function checkin(host: EvalHost, record: GoalRecord, runtime: Runtime, previous: BackgroundWork): Promise<void> {
  const { config, clock, background } = host.deps
  if (host.goals.get(record.sessionID) !== record || record.status !== "active" || host.running.has(record.sessionID)) return
  // A deferral's check-in must not wake the parent while the turn's judge/verifier is still running.
  if (runtime.deferredSince === undefined && record.waitingSince === undefined) return
  if (runtime.evaluating) {
    armCheckin(host, record, runtime, previous)
    return
  }
  // An arm-time planner may have armed a check-in after showPlanning() cleared the previous one. Wait for it.
  if (runtime.planning === true) {
    runtime.lastCheckinAt = clock.now()
    armCheckin(host, record, runtime, previous)
    return
  }
  const epoch = runtime.epoch
  const work = await background.busy(record.sessionID).catch(() => previous)
  if (host.stale(record, runtime, epoch)) return
  // A /goal planning window can open while the busy check is in flight. Re-check before dispatching.
  if (host.runtimes.get(record.sessionID)?.planning === true) {
    runtime.lastCheckinAt = clock.now()
    armCheckin(host, record, runtime, previous)
    return
  }
  record.checkins++
  runtime.lastCheckinAt = clock.now()
  const waitedMs = clock.now() - (runtime.deferredSince ?? clock.now())
  const last = record.checkins >= config.maxIdleCheckins
  host.commit(record)
  host.notify(record.sessionID,
    "checkin",
    "info",
    "Goal check-in",
    `Background work has kept the goal waiting ${formatDuration(waitedMs)}.${last ? " Idle check-ins are paused until you send another prompt." : ""}`,
  )
  await host.continueWith(record, {
    text: Prompt.checkin({ condition: record.condition, waitedMs, ...work, learnings: host.recentLearningsForPrompt(record) }, host.commitForSession(record.sessionID)),
    description: `goal \u00B7 check-in ${record.checkins}`,
    turn: record.turns + 1,
  })
}

/** Resolve background/busy state and evaluate (or defer) the completed turn's tool work. Tools not yet added to carriedToolCalls. */
export async function resolveBackgroundAndEvaluate(host: EvalHost, record: GoalRecord, runtime: Runtime, epoch: number, tools: number): Promise<void> {
  const sessionID = record.sessionID
  const work = await host.deps.background.busy(sessionID).catch((error): BackgroundWork | undefined => {
    host.deps.log.warn("goal busy check failed; will retry", { sessionID, error: errorMessage(error) })
    return undefined
  })
  if (host.stale(record, runtime, epoch)) {
    preserveToolsOnStaleDrop(host, record, runtime, tools, "after busy check")
    return
  }
  if (!work) {
    runtime.carriedToolCalls += tools
    ensureDeferredState(host, record, runtime)
    scheduleBusyRetry(host, record, runtime)
    return
  }
  runtime.busyRetries = undefined
  if (work.subagents + work.shells > 0) return defer(host, record, runtime, work, tools)
  const carried = runtime.carriedToolCalls
  runtime.carriedToolCalls = 0
  host.clearDeferred(runtime, record)
  // Reached only from onExecutionSucceeded: a genuine turn end; parked while the arm-time planner owns the window.
  if (runtime.planning !== true) await evaluate(host, record, runtime, epoch, tools + carried, false)
}

/** Ensure deferred/waiting state is persisted and emitted when a turn must wait. */
export function ensureDeferredState(host: EvalHost, record: GoalRecord, runtime: Runtime): void {
  if (runtime.deferredSince === undefined) {
    runtime.deferredSince = host.deps.clock.now()
    record.waitingSince = runtime.deferredSince
    void host.commit(record)
  } else if (record.waitingSince === undefined) {
    record.waitingSince = runtime.deferredSince
    void host.commit(record)
  } else {
    host.emit(record)
  }
}

/** Retry background-state resolution with bounded backoff when a busy check fails. */
export function scheduleBusyRetry(host: EvalHost, record: GoalRecord, runtime: Runtime): void {
  const sessionID = record.sessionID
  const attempt = runtime.busyRetries ?? 0
  if (attempt >= MAX_BUSY_RETRIES) {
    host.deps.log.warn("busy-check retries exhausted; evaluating with carried tools", { sessionID })
    runtime.busyRetries = undefined
    // Fall through to evaluate with whatever tools we have — better than hanging forever.
    const carried = runtime.carriedToolCalls
    runtime.carriedToolCalls = 0
    host.clearDeferred(runtime, record)
    void evaluate(host, record, runtime, ++runtime.epoch, carried, true).catch((e) => host.deps.log.error("fallback evaluation failed", { error: errorMessage(e) }))
    return
  }
  const delay = backoffMs(RETRY_BASE_MS, 4, attempt)
  runtime.busyRetries = attempt + 1
  host.notify(sessionID, "retry", "warning", "Goal still active", `Could not check background work state; retrying in ${formatDuration(delay)}.`)
  host.schedule(runtime, delay, () => {
    void retryDeferredBackgroundCheck(host, record, runtime).catch((error) => {
      host.deps.log.error("busy-check retry failed", { sessionID, error: errorMessage(error) })
    })
  })
}

/** Re-attempt busy/background resolution for a deferred turn (busy-check failure or drain retry). */
export async function retryDeferredBackgroundCheck(host: EvalHost, record: GoalRecord, runtime: Runtime): Promise<void> {
  const sessionID = record.sessionID
  if (host.isDisposed()) return
  if (host.goals.get(sessionID) !== record || record.status !== "active") return
  if (runtime.evaluating || host.running.has(sessionID)) return
  const epoch = ++runtime.epoch
  const work = await host.deps.background.busy(sessionID).catch((error): BackgroundWork | undefined => {
    host.deps.log.warn("goal busy check failed; will retry", { sessionID, error: errorMessage(error) })
    return undefined
  })
  if (host.stale(record, runtime, epoch)) {
    logStaleDrop(host, record, runtime, epoch, "busy-check retry")
    return
  }
  if (!work) {
    ensureDeferredState(host, record, runtime)
    scheduleBusyRetry(host, record, runtime)
    return
  }
  runtime.busyRetries = undefined
  if (work.subagents + work.shells > 0) {
    // Still busy: keep deferred state and arm a normal check-in schedule.
    ensureDeferredState(host, record, runtime)
    defer(host, record, runtime, work, 0)
    return
  }
  const carried = runtime.carriedToolCalls
  runtime.carriedToolCalls = 0
  host.clearDeferred(runtime, record)
  await evaluate(host, record, runtime, epoch, carried, true)
}

/** Preserve turn tool work when an async evaluation step becomes stale, so the turn is not silently lost. */
export function preserveToolsOnStaleDrop(host: EvalHost, record: GoalRecord, runtime: Runtime, tools: number, phase: string): void {
  const sessionID = record.sessionID
  if (tools > 0) runtime.carriedToolCalls += tools
  const stillOurs = host.goals.get(sessionID) === record && record.status === "active"
  host.deps.log.warn("goal evaluation step dropped as stale", { sessionID, phase, tools, stillOurs, epoch: runtime.epoch })
  if (!stillOurs || host.isDisposed()) return
  // The record is still active but this attempt's epoch is stale (superseded by another event).
  // Preserve carried work and schedule a recovery pass so the turn is not permanently skipped.
  ensureDeferredState(host, record, runtime)
  const delay = RETRY_BASE_MS
  host.schedule(runtime, delay, () => {
    void retryDeferredBackgroundCheck(host, record, runtime).catch((error) => {
      host.deps.log.error("stale-drop recovery failed", { sessionID, error: errorMessage(error) })
    })
  })
}

export function logStaleDrop(host: EvalHost, record: GoalRecord, runtime: Runtime, epoch: number, phase: string): void {
  host.deps.log.warn("goal evaluation step dropped as stale", {
    sessionID: record.sessionID,
    phase,
    epoch,
    runtimeEpoch: runtime.epoch,
    active: host.goals.get(record.sessionID) === record && record.status === "active",
  })
}
