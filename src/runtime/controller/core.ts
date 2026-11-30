import { classifyChangeRisk, collectChangeSetPaths, formatStrictGateNotice, STRICT_GATE_NOTICE_TITLE } from "../../core/coordinator/change-risk.ts"
import { errorMessage, isNotFoundError, type Classified } from "../../core/errors/index.ts"
import { diffUsage, formatDuration, formatStatus, outcomeStory, statusLabel, truncate } from "../../core/ui/format.ts"
import { parseGoalCommand } from "../../core/parse.ts"
import * as Prompt from "../../core/prompts.ts"
import {
  EMPTY_USAGE, MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES,
  isLive,
  type CommitPolicy,
  type FailureInfo,
  type GoalRecord,
  type GoalSnapshot,
  type GoalStatus,
  planningSnapshotId,
  type Notice,
  type NoticeKind,
  type NoticeLevel, type PauseCause, // may not become its own line: docs cite controller.ts:68 for the epoch field
  type UsageSnapshot,
  type VerdictEntry,
  type VerdictVerificationMatrix,
} from "../../core/foundation/types.ts"
import type { BackgroundWork, Delivery, EvaluationResult, PromptAttachments } from "../ports.ts"
import { readLoggedTerminalGoalIDs } from "../../core/telemetry/learning-log.ts"
import { sameDirectory } from "../store.ts"
import { CONTINUE_RETRY_MS } from "./loop.ts"
import type { ControllerDeps, InterruptReason, Runtime } from "./state.ts"
import type { VerifyHost } from "./verify.ts"
import type { ControllerHost } from "./host.ts"
import * as Records from "./records.ts"
import * as Persistence from "./persistence.ts"
import * as Learning from "./learning.ts"
import * as Evaluation from "./evaluation.ts"
import * as Events from "./events.ts"

/**
 * The /goal state machine. Event-driven, one record per session:
 *
 *   set -> active --turn ends--> evaluate --not_met--> continue (synthetic turn) --> ...
 *                                         --met/impossible--> terminal
 *   active --interrupt | explicit opt-in cap (maxTurns/stallTurns)--> paused --user prompt--> active
 *   active --fatal provider error--> failed       any --clear--> cleared
 *   retryable failures are retried forever with capped backoff.
 *
 * Async work is guarded by an epoch per session: whenever the world moves on (a new execution starts, the user
 * prompts, the goal is cleared or replaced), stale evaluations and timers drop their results instead of racing.
 *
 * This class is the facade. Cohesive method groups live in sibling modules (records/events/evaluation/
 * persistence/learning) as free functions over narrow host interfaces; each surviving method below delegates
 * to one of them, so the prototype keeps every entry point while the state machine stays readable.
 */
export class GoalController {
  private readonly goals = new Map<string, GoalRecord>()
  private readonly runtimes = new Map<string, Runtime>()
  private readonly running = new Set<string>()
  /**
   * sessionID -> the directory the host last reported for that session. A goal follows its session, so this
   * per-session view (not the fixed `deps.directory`) is the directory every session-scoped operation uses.
   */
  private readonly directories = new Map<string, string>()
  private readonly commitPolicies = new Map<string, CommitPolicy>()
  /** Last applied host sequence per session; a late event carrying an older directory cannot undo a move. */
  private readonly directorySeq = new Map<string, number>()
  /** Sessions that reported an explicit `session.moved`; a seq-less generic event cannot override that move. */
  private readonly explicitMoves = new Set<string>()
  private readonly newId: () => string
  /** sessionID -> serialized record as of the last store write; lets commit() skip no-op saves and emissions. */
  private readonly lastCommit = new Map<string, string>()
  private disposed = false
  /** True only while dispose() drains its own awaited writes; a hot-reloaded instance may finish those, but nothing else. */
  private draining = false

  constructor(private readonly deps: ControllerDeps) {
    this.newId = deps.newId ?? (() => crypto.randomUUID())
    // The facade keeps every extracted method name as a live delegator on the prototype. The ones below are
    // internal to their module now (never reached through the host), so touch them here to keep them genuine
    // members rather than dead declarations the compiler would prune under noUnusedLocals.
    void [
      this.snapshotRecord, this.appendLearning, this.landVerdict, this.recoverStaleVerdict,
      this.disarmEvaluationTimer, this.gateCandidateVerdict, this.dispatchPostVerdict, this.verifyHost,
      this.evaluationFailed, this.checkin, this.ensureDeferredState, this.retryDeferredBackgroundCheck,
      this.preserveToolsOnStaleDrop, this.syncWaitingPaint,
    ]
  }

  // ---------------------------------------------------------------- extracted modules (thin delegators)

  /** The composition-root host: one object that satisfies every module's narrow interface. */
  private host(): ControllerHost {
    return {
      deps: this.deps,
      goals: this.goals,
      runtimes: this.runtimes,
      running: this.running,
      directories: this.directories,
      commitPolicies: this.commitPolicies,
      directorySeq: this.directorySeq,
      explicitMoves: this.explicitMoves,
      lastCommit: this.lastCommit,
      pendingFinalReports: this.pendingFinalReports,
      isDisposed: () => this.disposed,
      isDraining: () => this.draining,
      directoryFor: (sessionID) => this.directoryFor(sessionID),
      commitForSession: (sessionID) => this.commitForSession(sessionID),
      live: (sessionID) => this.live(sessionID),
      snapshot: (sessionID, spend, contextSize, contextLimit) => this.snapshot(sessionID, spend, contextSize, contextLimit),
      bestEffort: (read, scope, extra) => this.bestEffort(read, scope, extra),
      contextSize: (sessionID) => this.contextSize(sessionID),
      contextLimit: (sessionID) => this.contextLimit(sessionID),
      runtime: (sessionID) => this.runtime(sessionID),
      invalidate: (runtime, keepPending) => this.invalidate(runtime, keepPending),
      clearDeferred: (runtime, record) => this.clearDeferred(runtime, record),
      commit: (record) => this.commit(record),
      emit: (record) => this.emit(record),
      notify: (sessionID, kind, level, title, body) => this.notify(sessionID, kind, level, title, body),
      stale: (record, runtime, epoch) => this.stale(record, runtime, epoch),
      schedule: (runtime, ms, callback) => this.schedule(runtime, ms, callback),
      scheduleVerdictRecovery: (runtime, ms, callback) => this.scheduleVerdictRecovery(runtime, ms, callback),
      startEvaluating: (runtime) => this.startEvaluating(runtime),
      finishEvaluating: (runtime, owner) => this.finishEvaluating(runtime, owner),
      recentLearningsForPrompt: (record) => this.recentLearningsForPrompt(record),
      writeLearningTurnVerdict: (record, entry) => this.writeLearningTurnVerdict(record, entry),
      settleTerminal: (record, status, input) => this.settleTerminal(record, status, input),
      pause: (record, reason, cause) => this.pause(record, reason, cause),
      continueWith: (record, input) => this.continueWith(record, input),
      evaluate: (record, runtime, epoch, tools, ownerInFlight) => this.evaluate(record, runtime, epoch, tools, ownerInFlight),
      defer: (record, runtime, work, tools) => this.defer(record, runtime, work, tools),
      resolveBackgroundAndEvaluate: (record, runtime, epoch, tools) => this.resolveBackgroundAndEvaluate(record, runtime, epoch, tools),
      handleFailure: (record, runtime, failure, providerDetail) => this.handleFailure(record, runtime, failure, providerDetail),
    }
  }

  // Records (read/snapshot side).

  private directoryFor(sessionID: string): string {
    return Records.directoryFor(this.host(), sessionID)
  }

  /** The commit rule currently in force for a session — re-resolved when the session moves checkout. */
  commitForSession(sessionID: string): CommitPolicy {
    return Records.commitForSession(this.host(), sessionID)
  }

  get(sessionID: string): GoalRecord | undefined {
    return Records.get(this.host(), sessionID)
  }

  /** The active or paused goal, if any. */
  live(sessionID: string): GoalRecord | undefined {
    return Records.live(this.host(), sessionID)
  }

  async hasRecord(sessionID: string): Promise<boolean> {
    return Records.hasRecord(this.host(), sessionID)
  }

  hasTerminalRecord(sessionID: string): boolean {
    return Records.hasTerminalRecord(this.host(), sessionID)
  }

  activeCondition(sessionID: string): string | undefined {
    return Records.activeCondition(this.host(), sessionID)
  }

  private snapshotRecord(record: GoalRecord, runtime: Runtime | undefined, spend?: UsageSnapshot, contextSize?: number, contextLimit?: number): GoalSnapshot {
    return Records.snapshotRecord(this.host(), record, runtime, spend, contextSize, contextLimit)
  }

  private async bestEffort<T>(read: Promise<T>, scope: string, extra: Record<string, unknown> = {}): Promise<T | undefined> {
    return Records.bestEffort(this.host(), read, scope, extra)
  }

  snapshot(sessionID: string, spend?: UsageSnapshot, contextSize?: number, contextLimit?: number): GoalSnapshot | null {
    return Records.snapshot(this.host(), sessionID, spend, contextSize, contextLimit)
  }

  async peekSnapshot(sessionID: string, spend?: UsageSnapshot, contextSize?: number, contextLimit?: number): Promise<GoalSnapshot | null> {
    return Records.peekSnapshot(this.host(), sessionID, spend, contextSize, contextLimit)
  }

  async peekList(): Promise<GoalSnapshot[]> {
    return Records.peekList(this.host())
  }

  list(): GoalSnapshot[] {
    return Records.list(this.host())
  }

  /** True while a turn is executing for the session. Used to defer mid-work compaction. */
  isExecuting(sessionID: string): boolean {
    return Records.isExecuting(this.host(), sessionID)
  }

  async isActive(sessionID: string): Promise<boolean> {
    return Records.isActive(this.host(), sessionID)
  }

  ownerActive(sessionID: string): boolean {
    return Records.ownerActive(this.host(), sessionID)
  }

  /** Take the one-shot final-report directive for a session whose goal just ended. */
  consumeFinalReport(sessionID: string): { status: string; reason: string; iterations?: number } | undefined {
    return Records.consumeFinalReport(this.host(), sessionID)
  }

  async spend(sessionID: string): Promise<UsageSnapshot | undefined> {
    return Records.spend(this.host(), sessionID)
  }

  async contextSize(sessionID: string): Promise<number | undefined> {
    return Records.contextSize(this.host(), sessionID)
  }

  async contextLimit(sessionID: string): Promise<number | undefined> {
    return Records.contextLimit(this.host(), sessionID)
  }

  /** Live records this instance owns: its setup directory plus sessions the host has since moved. */
  private async liveRecordsVisibleHere(): Promise<GoalRecord[]> {
    return Records.liveRecordsVisibleHere(this.host())
  }

  // Persistence (runtime bookkeeping, epochs, timers, durable write/publish).

  private runtime(sessionID: string): Runtime {
    return Persistence.runtime(this.host(), sessionID)
  }

  private reset(sessionID: string) {
    Persistence.reset(this.host(), sessionID)
  }

  private clearDeferred(runtime: Runtime, record?: GoalRecord) {
    Persistence.clearDeferred(this.host(), runtime, record)
  }

  private startEvaluating(runtime: Runtime): object {
    return Persistence.startEvaluating(runtime)
  }

  private finishEvaluating(runtime: Runtime, owner: object): void {
    Persistence.finishEvaluating(runtime, owner)
  }

  private invalidate(runtime: Runtime, keepPending = false) {
    Persistence.invalidate(this.host(), runtime, keepPending)
  }

  private schedule(runtime: Runtime, ms: number, callback: () => void) {
    Persistence.schedule(this.host(), runtime, ms, callback)
  }

  private scheduleVerdictRecovery(runtime: Runtime, ms: number, callback: () => void) {
    Persistence.scheduleVerdictRecovery(this.host(), runtime, ms, callback)
  }

  private stale(record: GoalRecord, runtime: Runtime, epoch: number) {
    return Persistence.stale(this.host(), record, runtime, epoch)
  }

  /** One disposal rule for every publish path: a disposed instance is silent unless it is draining its own final writes. */
  private canPublish() {
    return !this.disposed || this.draining
  }

  /**
   * Resolves once the write has been attempted; a rejecting durable write is normalized to "did not land"
   * (and logged), so the promise never rejects and fire-and-forget call sites are safe by construction.
   * Most callers ignore the result; critical paths await it so a restart cannot restore pre-write state.
   * A failed write drops the record from the no-op cache so the next identical commit retries the durable write instead of assuming it landed.
   */
  private commit(record: GoalRecord): Promise<void> {
    if (!this.canPublish()) return Promise.resolve()
    let serialized: string
    try {
      serialized = JSON.stringify(record)
    } catch {
      serialized = "" // Unserializable record: never skip the save.
    }
    if (serialized && this.lastCommit.get(record.sessionID) === serialized) return Promise.resolve()
    this.lastCommit.set(record.sessionID, serialized)
    const saved = this.deps.store.save(record).catch((error: unknown) => {
      // The store's own contract is "resolves with whether it landed", but a save() that itself rejects
      // (storage fault at the port boundary) would otherwise propagate: every un-awaited this.commit call site
      // in the state machine would become an unhandled rejection, and the no-op marker would keep claiming
      // the write landed. Treat it as unwritten: drop the marker (below), retry on the next identical commit.
      this.deps.log.warn("goal record save failed; treated as unwritten", { sessionID: record.sessionID, error: errorMessage(error) })
      return false
    })
    this.emit(record)
    return saved.then((ok) => {
      // Keep the marker only when the write landed; otherwise the next identical commit retries.
      if (serialized && !ok) this.lastCommit.delete(record.sessionID)
    })
  }

  private emit(record: GoalRecord) {
    if (!this.canPublish()) return
    if (this.goals.get(record.sessionID) !== record) return
    const runtime = this.runtimes.get(record.sessionID)
    const figures = runtime?.figures
    const snapshot = this.snapshot(record.sessionID, figures?.spend, figures?.contextSize, figures?.contextLimit)
    if (runtime && snapshot) runtime.waitingPaint = snapshot.waiting
    this.deps.emitter.changed(record.sessionID, snapshot)
  }

  private notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string) {
    this.deps.log.info(`${title}: ${truncate(body, 200)}`, { sessionID, kind })
    if (!this.canPublish()) return
    const notice: Notice = { sessionID, kind, level, title, message: body }
    this.deps.emitter.notice(notice)
  }

  // Learning journal.

  private learningLogFile(directory: string | undefined): string | undefined {
    return Learning.learningLogFile(this.host(), directory)
  }

  private appendLearning(record: GoalRecord, label: string, context: { iteration?: number; turn?: number }, build: (now: number) => import("../../core/telemetry/learning-log.ts").LearningEntry[]): void {
    Learning.appendLearning(this.host(), record, label, context, build)
  }

  private writeLearningGoalTerminal(record: GoalRecord): void {
    Learning.writeLearningGoalTerminal(this.host(), record)
  }

  private writeLearningTurnVerdict(record: GoalRecord, entry: VerdictEntry): void {
    Learning.writeLearningTurnVerdict(this.host(), record, entry)
  }

  private recentLearningsForPrompt(record: GoalRecord): string | undefined {
    return Learning.recentLearningsForPrompt(this.host(), record)
  }

  private writeLearningGoalArmed(record: GoalRecord): void {
    Learning.writeLearningGoalArmed(this.host(), record)
  }

  // Evaluation pipeline.

  private async evaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number, ownerInFlight: boolean): Promise<void> {
    return Evaluation.evaluate(this.host(), record, runtime, epoch, tools, ownerInFlight)
  }

  private landVerdict(
    record: GoalRecord,
    tools: number,
    turn: number,
    stall: number,
    result: EvaluationResult,
    turnSpend: UsageSnapshot | undefined,
    verificationMatrix: VerdictVerificationMatrix | undefined,
  ): VerdictEntry {
    return Evaluation.landVerdict(this.host(), record, tools, turn, stall, result, turnSpend, verificationMatrix)
  }

  private recoverStaleVerdict(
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
    Evaluation.recoverStaleVerdict(this.host(), record, runtime, tools, turn, stall, result, turnSpend, directory, verificationMatrix)
  }

  private disarmEvaluationTimer(runtime: Runtime): void {
    Evaluation.disarmEvaluationTimer(this.host(), runtime)
  }

  private async gateCandidateVerdict(
    record: GoalRecord,
    runtime: Runtime,
    epoch: number,
    tools: number,
    turn: number,
    result: EvaluationResult,
  ): Promise<{ result: EvaluationResult; matrix?: VerdictVerificationMatrix; stale: boolean }> {
    return Evaluation.gateCandidateVerdict(this.host(), record, runtime, epoch, tools, turn, result)
  }

  private async dispatchPostVerdict(
    record: GoalRecord,
    tools: number,
    turn: number,
    stall: number,
    result: EvaluationResult,
    verdictEntry: VerdictEntry,
  ): Promise<void> {
    return Evaluation.dispatchPostVerdict(this.host(), record, tools, turn, stall, result, verdictEntry)
  }

  /** Bind the free-function verification routines to exactly the controller capabilities they use. */
  private verifyHost(): VerifyHost {
    return Evaluation.verifyHost(this.host())
  }

  private evaluationFailed(record: GoalRecord, runtime: Runtime, tools: number, error: unknown) {
    Evaluation.evaluationFailed(this.host(), record, runtime, tools, error)
  }

  private handleFailure(record: GoalRecord, runtime: Runtime, failure: Classified, providerDetail = ""): void {
    Evaluation.handleFailure(this.host(), record, runtime, failure, providerDetail)
  }

  private defer(record: GoalRecord, runtime: Runtime, work: BackgroundWork, tools: number) {
    Evaluation.defer(this.host(), record, runtime, work, tools)
  }

  private armCheckin(record: GoalRecord, runtime: Runtime, previous: BackgroundWork) {
    Evaluation.armCheckin(this.host(), record, runtime, previous)
  }

  private async checkin(record: GoalRecord, runtime: Runtime, previous: BackgroundWork) {
    return Evaluation.checkin(this.host(), record, runtime, previous)
  }

  private async resolveBackgroundAndEvaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number): Promise<void> {
    return Evaluation.resolveBackgroundAndEvaluate(this.host(), record, runtime, epoch, tools)
  }

  private ensureDeferredState(record: GoalRecord, runtime: Runtime): void {
    Evaluation.ensureDeferredState(this.host(), record, runtime)
  }

  private scheduleBusyRetry(record: GoalRecord, runtime: Runtime): void {
    Evaluation.scheduleBusyRetry(this.host(), record, runtime)
  }

  private async retryDeferredBackgroundCheck(record: GoalRecord, runtime: Runtime): Promise<void> {
    return Evaluation.retryDeferredBackgroundCheck(this.host(), record, runtime)
  }

  private preserveToolsOnStaleDrop(record: GoalRecord, runtime: Runtime, tools: number, phase: string): void {
    Evaluation.preserveToolsOnStaleDrop(this.host(), record, runtime, tools, phase)
  }

  private logStaleDrop(record: GoalRecord, runtime: Runtime, epoch: number, phase: string): void {
    Evaluation.logStaleDrop(this.host(), record, runtime, epoch, phase)
  }

  // Events.

  onExecutionStarted(sessionID: string) {
    Events.onExecutionStarted(this.host(), sessionID)
  }

  onToolCalled(sessionID: string) {
    Events.onToolCalled(this.host(), sessionID)
  }

  /** A user prompt was admitted (not synthetic). Resumes a paused goal and re-arms idle check-ins. */
  async onUserPrompt(sessionID: string): Promise<void> {
    return Events.onUserPrompt(this.host(), sessionID)
  }

  async onExecutionSucceeded(sessionID: string): Promise<void> {
    return Events.onExecutionSucceeded(this.host(), sessionID)
  }

  onExecutionFailed(sessionID: string, error: FailureInfo | undefined) {
    Events.onExecutionFailed(this.host(), sessionID, error)
  }

  onExecutionInterrupted(sessionID: string, reason: InterruptReason): void | Promise<void> {
    return Events.onExecutionInterrupted(this.host(), sessionID, reason)
  }

  onSessionDeleted(sessionID: string) {
    Events.onSessionDeleted(this.host(), sessionID)
  }

  private syncWaitingPaint(sessionID: string): void {
    Events.syncWaitingPaint(this.host(), sessionID)
  }

  // ---------------------------------------------------------------- session location

  /**
   * Reconcile a session's directory from a host event. Idempotent: an event reporting the directory we already
   * have changes nothing — no write, no snapshot, no log. On a real change the goal (live or terminal) travels
   * with the session: the persisted record's `directory` is updated, the verify cache is dropped (a new
   * checkout has a new HEAD), and one `changed` snapshot carries the new location.
   */
  noteSessionDirectory(sessionID: string, directory: string, reason: "event" | "move" = "event", seq?: number): void {
    if (!directory) return
    const lastSeq = this.directorySeq.get(sessionID)
    // Stale by host ordering: a replay or a late event must not drag the goal back to the old checkout.
    if (seq !== undefined && lastSeq !== undefined && seq <= lastSeq) return
    // Without a sequence to compare, an explicit move is authoritative over later generic reports.
    if (seq === undefined && reason === "event" && this.explicitMoves.has(sessionID)) return
    const from = this.directoryFor(sessionID)
    if (sameDirectory(from, directory)) {
      if (seq !== undefined) this.directorySeq.set(sessionID, seq)
      if (reason === "move") this.explicitMoves.add(sessionID)
      return
    }
    if (seq !== undefined) this.directorySeq.set(sessionID, seq)
    if (reason === "move") this.explicitMoves.add(sessionID)
    this.directories.set(sessionID, directory)
    if (this.deps.commitFor) this.commitPolicies.set(sessionID, this.deps.commitFor(directory))
    const runtime = this.runtimes.get(sessionID)
    if (runtime) {
      // Drop cached verification results and invalidate any evaluation in flight: its HEAD/commit-rule evidence
      // belongs to the old checkout and must not land after the move. Abort it and publish the off state now;
      // the persisted pendingEvaluation stays for restart recovery.
      runtime.verifyCache = undefined
      if (runtime.evaluating) {
        runtime.abort?.abort()
        runtime.abort = undefined
        runtime.evaluating = false
        runtime.evaluatingOwner = undefined
        const live = this.goals.get(sessionID)
        if (live) this.emit(live)
      }
      runtime.epoch++
    }
    const record = this.goals.get(sessionID)
    if (record) {
      record.directory = directory
      void this.commit(record).catch((error) => this.deps.log.warn("goal move record write failed", { sessionID, error: errorMessage(error) }))
    }
    this.deps.log.info(
      reason === "move" ? "goal followed session to a new directory" : "goal directory reconciled from session event",
      { sessionID, from, to: directory, ...(seq !== undefined ? { seq } : {}), ...(record ? { status: record.status } : {}) },
    )
  }

  /** The explicit `session.moved` path; the generic event reconciliation covers hosts that report moves otherwise. */
  onSessionMoved(sessionID: string, directory: string, seq?: number): void {
    this.noteSessionDirectory(sessionID, directory, "move", seq)
  }

  // ---------------------------------------------------------------- commands

  /** Entry point for `/goal <args>`. */
  async command(input: { sessionID: string; text: string; delivery: Delivery; planned?: boolean; condition?: string; provenance?: string } & PromptAttachments): Promise<void> {
    const parsed = parseGoalCommand(input.text, this.deps.config.maxConditionChars)
    switch (parsed.type) {
      case "status":
        return this.status(input.sessionID)
      case "clear":
        this.clear(input.sessionID)
        return
      case "invalid":
        this.notify(input.sessionID, "error", "error", "Goal not set", parsed.message)
        return
      case "set":
        return this.set({ ...input, condition: input.condition ?? parsed.condition, ...(input.planned ? { planned: true } : {}) })
    }
  }

  /**
   * Create, persist and announce a goal record. Shared only by the command path (`set()`), which then asks the
   * host to admit a synthetic directive message. Returns the record.
   */
  private async arm(input: { sessionID: string; condition: string }): Promise<GoalRecord> {
    const { sessionID, condition } = input
    // A new /goal supersedes any final-report directive left by a previous terminal verdict.
    this.pendingFinalReports.delete(sessionID)
    const previous = this.live(sessionID)
    if (previous) this.finish(previous, "cleared", "Replaced by a new goal.")
    const now = this.deps.clock.now()
    const measured = await this.bestEffort(this.deps.session.usage(sessionID), "usage", { sessionID })
    const baseline = measured ?? EMPTY_USAGE
    const record: GoalRecord = {
      version: 1,
      id: this.newId(),
      sessionID,
      directory: this.directoryFor(sessionID),
      condition,
      status: "active",
      setAt: now,
      startedAt: now,
      turns: 0,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline,
      history: [],
    }
    this.goals.set(sessionID, record)
    this.reset(sessionID)
    const armRuntime = this.runtimes.get(sessionID)
    if (armRuntime && measured) armRuntime.turnUsage = measured
    // Await the initial write: a crash between arm() returning and the record landing would silently un-set the goal.
    await this.commit(record)
    if (record.status === "active") this.writeLearningGoalArmed(record)
    this.surfaceChangeRiskStrictGate(sessionID, this.directoryFor(sessionID))
    this.notify(sessionID, "set", "info", previous ? "Goal replaced" : "Goal set", condition)
    return record
  }

  async set(input: { sessionID: string; condition: string; delivery: Delivery; planned?: boolean; provenance?: string } & PromptAttachments): Promise<void> {
    const { sessionID, condition } = input
    const record = await this.arm({ sessionID, condition })
    try {
      await this.deps.session.prompt({
        sessionID,
        // One text for both channels: the directive carries the armed condition, and the requester's own words
        // ride only as a leading provenance line. No synthetic raw-body kickoff can compete with the condition.
        text: [
          input.provenance,
          Prompt.directive(condition, this.commitForSession(sessionID), input.planned === true),
        ].filter(Boolean).join("\n"),
        delivery: input.delivery,
        ...(input.files?.length ? { files: input.files } : {}),
        ...(input.agents?.length ? { agents: input.agents } : {}),
        ...(input.skills?.length ? { skills: input.skills } : {}),
      })
    } catch (error) {
      if (this.goals.get(sessionID) === record) this.finish(record, "failed", `Could not start the goal: ${errorMessage(error)}`)
      throw error
    }
  }

  /**
   * Paint a transient goal bar while the arm-time planner distils the raw `/goal` body. The controller has no
   * record yet (arming happens after planning), so this snapshot is emitted straight to the ports and never
   * stored: the real `arm()` commit immediately replaces it with the authoritative condition.
   */
  showPlanning(sessionID: string, condition: string): void {
    const now = this.deps.clock.now()
    // A /goal arm runs this planner before arm() creates the new record. If the session already has a
    // waiting goal, its idle check-in is still armed: clear it so it cannot fire into the parent while
    // the planner is working. endPlanning() restores it if no replacement was armed.
    const runtime = this.runtimes.get(sessionID)
    if (runtime) {
      runtime.planning = true
      if (runtime.timer !== undefined) {
        this.deps.clock.clearTimeout(runtime.timer)
        runtime.timer = undefined
      }
    }
    const snapshot: GoalSnapshot = {
      version: 1,
      id: planningSnapshotId(sessionID),
      sessionID,
      directory: this.directoryFor(sessionID),
      condition,
      status: "active",
      setAt: now,
      startedAt: now,
      turns: 0,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline: EMPTY_USAGE,
      history: [],
      elapsedMs: 0,
      evaluating: false,
      waiting: false,
      queued: true,
    }
    this.deps.emitter.changed(sessionID, snapshot)
  }

  /**
   * The arm-time planner finished, failed or was aborted: lift the check-in suppression set by showPlanning().
   * A successful arm resets the runtime, so this only restores a wait that was left live by a failed plan.
   */
  endPlanning(sessionID: string): void {
    const runtime = this.runtimes.get(sessionID)
    if (!runtime || runtime.planning !== true) return
    runtime.planning = false
    const record = this.goals.get(sessionID)
    if (!record || record.status !== "active") return
    if (runtime.deferredSince === undefined && record.waitingSince === undefined) return
    runtime.lastCheckinAt = this.deps.clock.now()
    this.armCheckin(record, runtime, { subagents: 0, shells: 0 })
  }

  /** User-visible notice for a present-but-invalid loop count suffix. Stated, never guessed; the default applies. */
  noteInvalidLoopCount(sessionID: string, invalidCount: string): void {
    // Printable ASCII only, capped with an ellipsis, before echoing the suffix into a notice.
    let shown = ""
    for (const ch of invalidCount) {
      const code = ch.charCodeAt(0)
      if (shown.length >= 32) { shown += "..."; break }
      shown += code >= 32 && code <= 126 ? ch : "?"
    }
    const reason =
      shown === "" ? "nothing was provided after `/loop-` or `/loop=`" : `"${shown}" is not a valid loop count (an integer from 1 to 1000)`
    this.notify(sessionID, "set", "warning", "Loop count ignored", `${reason}; using the default limit of ${this.deps.config.maxLoops}.`)
  }

  /** Report an objective that exceeds the configured condition limit. Called before the directive is rewritten; nothing is armed and the prompt is left untouched. */
  noteConditionTooLong(sessionID: string, length: number, limit: number): void {
    this.notify(sessionID, "error", "error", "Loop not set", `Goal condition is ${length} characters; the limit is ${limit}.`)
  }

  clear(sessionID: string): boolean {
    // A one-shot final-report directive can still be armed after a terminal verdict, when
    // `live()` is already empty. Drop it before the early return so /goal clear cannot leave it
    // to fire on the next model turn about a finished goal.
    this.pendingFinalReports.delete(sessionID)
    const record = this.live(sessionID)
    if (!record) {
      this.notify(sessionID, "cleared", "info", "No goal set", "There is no active goal in this session.")
      return false
    }
    this.finish(record, "cleared")
    this.notify(sessionID, "cleared", "info", "Goal cleared", record.condition)
    return true
  }

  async status(sessionID: string): Promise<void> {
    const record = this.goals.get(sessionID)
    if (!record) {
      this.notify(sessionID, "status", "info", "No goal set", "Set one with /goal <condition>.")
      return
    }
    const spend = await this.spend(sessionID)
    const text = formatStatus(record, this.deps.clock.now(), spend)
    const title = isLive(record.status) ? `Goal ${statusLabel(record.status)}` : record.status === "achieved" ? "No goal set \u00B7 last goal achieved" : "No goal set"
    this.notify(sessionID, "status", "info", title, text)
  }

  /**
   * Best-effort change-risk classification for the session's working directory. When the change set
   * touches high-risk sensitive surfaces (deps, auth, migrations, CI/release, data paths), surface a
   * strict-gate notice so stricter gates/review are explicit before landing.
   */
  private surfaceChangeRiskStrictGate(sessionID: string, directory: string): void {
    try {
      const paths = collectChangeSetPaths(directory)
      if (paths.length === 0) return
      const assessment = classifyChangeRisk(paths)
      if (!assessment.highRisk) return
      this.notify(sessionID, "set", "warning", STRICT_GATE_NOTICE_TITLE, formatStrictGateNotice(assessment))
      this.deps.log.info("change-risk strict gate surfaced", {
        sessionID,
        tier: assessment.tier,
        surfaces: [...assessment.surfaces],
        files: paths.length,
      })
    } catch (error) {
      this.deps.log.warn("change-risk classification failed", { sessionID, error: errorMessage(error) })
    }
  }

  // ---------------------------------------------------------------- lifecycle

  /**
   * Adopts one live record from storage into memory, resetting turn count and spend baseline. The record's
   * `startedAt` is kept: it is the goal's original arm stamp and the TUI pill's time-tracking anchor.
   * Returns true when the record was adopted. Used by the bulk restore only.
   */
  private async adoptRestored(record: GoalRecord): Promise<boolean> {
    if (this.goals.has(record.sessionID)) return true
    let usage: UsageSnapshot | undefined
    let notFound = false
    try {
      usage = await this.deps.session.usage(record.sessionID)
    } catch (error) {
      if (isNotFoundError(error)) notFound = true
      else this.deps.log.warn("restore kept goal after transient usage failure", { sessionID: record.sessionID, error: errorMessage(error) })
    }
    if (notFound) {
      // Definitive not-found only: the session no longer exists, drop the stale goal.
      void this.deps.store.remove(record.sessionID)
      return false
    }
    // A legacy record missing `history` would throw on the first `record.history.push(...)` in evaluate().
    // Normalize on adoption instead.
    if (!Array.isArray(record.history)) record.history = []
    // A live goal that has already been evaluated owns its turn counter. Preserve the counter whenever an
    // active goal has verdict history; only a genuinely fresh goal keeps the Claude-Code-parity reset.
    const evaluated = Array.isArray(record.history) && record.history.length > 0
    const resuming = record.status === "active" && (record.pendingEvaluation !== undefined || evaluated)
    Object.assign(record, {
      ...(resuming ? {} : { turns: 0, stall: 0, retries: 0, checkins: 0 }),
      baseline: usage ?? record.baseline ?? EMPTY_USAGE,
    })
    this.goals.set(record.sessionID, record)
    // Create the runtime up front so tool events that arrive before the first execution-end are counted.
    const runtime = this.runtime(record.sessionID)
    // Revive the persisted deferral so a restart/plugin reload mid-wait paints `waiting` again.
    if (record.waitingSince !== undefined) {
      runtime.deferredSince = record.waitingSince
      // Seed the dedupe cache so the first post-reload heartbeat pushes the flip to `active` immediately.
      runtime.waitingPaint = true
    }
    // Adoption normalizes in memory only; no commit here. Writing the stored record on a read/adopt path is
    // what zeroed turns/baseline for other processes sharing the storage.
    return true
  }

  /**
   * Restores live goals after a restart, resetting turn count and spend baseline (Claude Code parity). The
   * goal's original `startedAt` is kept so the elapsed timer tracks from first arm across restores.
   * Adopt-only by design: a restore never asks the host to compact.
   */
  async restore(options: { readonly resume?: boolean } = {}): Promise<number> {
    // Restore-time hygiene: prune terminal records past the explicit age/count cap before adopting live ones,
    // and delete any terminal record whose outcome is confirmed in the learning journal.
    const journals = new Map<string, ReadonlySet<string>>()
    const loggedTerminalIDsFor = (directory: string): ReadonlySet<string> | undefined => {
      const file = this.learningLogFile(directory)
      if (!file) return undefined
      let ids = journals.get(file)
      if (!ids) {
        ids = readLoggedTerminalGoalIDs(file)
        journals.set(file, ids)
      }
      return ids
    }
    const prune = await this.deps.store.pruneAllDirectories(this.deps.clock.now(), loggedTerminalIDsFor).catch((error) => {
      this.deps.log.warn("terminal goal record prune failed", { error: errorMessage(error) })
      return undefined
    })
    if (prune && prune.scanned > 0)
      this.deps.log.info("terminal goal records at plugin storage", {
        scanned: prune.scanned,
        pruned: prune.pruned,
        kept: prune.scanned - prune.pruned,
        droppedAged: prune.droppedAged,
        droppedBeyondCap: prune.droppedBeyondCap,
        droppedLogged: prune.droppedLogged,
        unstampedKept: prune.unstampedKept,
        ...(prune.readOnly ? { readOnly: true } : {}),
        directories: prune.directories,
      })
    const records = await this.liveRecordsVisibleHere()
    await Promise.all(records.map((record) => this.adoptRestored(record)))
    if (this.goals.size) this.deps.log.info("restored goals", { count: this.goals.size })
    // Probe servers adopt live records read-only; they must never start real evaluations from a marker.
    if (options.resume !== false) this.resumePendingEvaluations()
    return this.goals.size
  }

  /**
   * Re-dispatch the exactly one post-turn step a restored marker owes. The marker is deleted before any
   * dispatch so a second restore (or a concurrent adopt) cannot double-fire; every guard is read-only and
   * fails closed to "clear and do nothing" when a newer execution or a changed goal owns the turn now.
   */
  private resumePendingEvaluations(): void {
    for (const record of this.goals.values()) {
      const pending = record.pendingEvaluation
      if (!pending) continue
      delete record.pendingEvaluation // single-dispatch guard
      const sessionID = record.sessionID
      const stale =
        record.status !== "active" ||
        this.running.has(sessionID) ||
        record.condition !== pending.condition ||
        (pending.phase === "evaluate" && record.turns >= pending.turn)
      if (stale) {
        void this.commit(record)
        continue
      }
      void this.commit(record)
      const runtime = this.runtime(sessionID)
      if (runtime.evaluating) continue
      this.deps.log.info("resuming interrupted goal step after restart", { sessionID, phase: pending.phase, turn: pending.turn })
      this.notify(sessionID, "resumed", "info", "Goal resumed after restart", pending.phase === "evaluate" ? "Re-checking the interrupted turn from fresh evidence." : "Re-sending the continuation for the judged turn.")
      if (pending.phase === "continue") {
        const turn = record.turns + 1
        void this.continueWith(record, {
          text: Prompt.continuation({ condition: record.condition, turn, reason: record.reason ?? "evaluation was interrupted by a restart", learnings: this.recentLearningsForPrompt(record) }, this.commitForSession(sessionID)),
          description: `goal · turn ${turn} · ${truncate(record.reason || "resumed after restart", 90)}`,
          turn,
        }).catch((error) => this.deps.log.error("resumed continuation failed", { sessionID, error: errorMessage(error) }))
      } else {
        const epoch = ++runtime.epoch
        // A restart-resumed evaluation is owed to an idle owner: the host replayed its context and no parent
        // turn is in flight. Reporting ownerInFlight=true here made the gate back off on the replayed context
        // (parent-active-no-summary) and drop the marker, so a crash during evaluation lost the verdict.
        void this.evaluate(record, runtime, epoch, pending.tools, false).catch((error) => this.deps.log.error("resumed evaluation failed", { sessionID, error: errorMessage(error) }))
      }
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    // Keep each pending marker: it is the only breadcrumb a restart has for an interrupted evaluation.
    for (const runtime of this.runtimes.values()) this.invalidate(runtime, true)
    // Only the writes this dispose awaits may still land. Once it returns, a hot-reloaded instance owns the goal:
    // stale in-flight completions from this one must not silently overwrite the record or repaint the pill.
    this.draining = true
    await Promise.allSettled([...this.pendingUsage, ...this.pendingPrunes])
    await this.deps.store.flush()
    this.draining = false
  }

  // ---------------------------------------------------------------- turn evaluation (background drain)

  /** Final-usage snapshots in flight; dispose() awaits them so the last record write is durable before flush. */
  private readonly pendingUsage = new Set<Promise<void>>()
  /** Fire-and-forget terminal-record prunes kicked off by `finish()`; awaited by `dispose()` so flush sees their removals. */
  private readonly pendingPrunes = new Set<Promise<void>>()

  /**
   * One-shot final-report directive armed when a terminal verdict settles. The context hook injects it into
   * the SYSTEM part on the wake that follows the verdict, so that turn produces one consolidated report.
   */
  private readonly pendingFinalReports = new Map<string, { status: string; reason: string; iterations?: number }>()

  /**
   * Background work ended (an execution or a shell completed). The deferral that painted `waiting`
   * clears as soon as no background work remains for the session: re-runs the deferred evaluation
   * now instead of at the next idle check-in. Coalesce the many event types that can end background work.
   */
  onBackgroundDrained(): Promise<void> {
    if (this.drainInFlight) return this.drainInFlight
    const sweep = this.sweepDeferred().finally(() => {
      if (this.drainInFlight === sweep) this.drainInFlight = undefined
    })
    this.drainInFlight = sweep
    return sweep
  }

  private async sweepDeferred(): Promise<void> {
    for (const [sessionID, runtime] of this.runtimes) {
      if (this.disposed) return
      if (runtime.deferredSince === undefined) continue
      if (runtime.evaluating || this.running.has(sessionID)) continue
      const record = this.goals.get(sessionID)
      if (!record || record.status !== "active") continue
      const epoch = ++runtime.epoch
      const work = await this.deps.background.busy(sessionID).catch((error): BackgroundWork | undefined => {
        this.deps.log.warn("goal busy check failed; will retry", { sessionID, error: errorMessage(error) })
        return undefined
      })
      if (this.stale(record, runtime, epoch)) {
        this.logStaleDrop(record, runtime, epoch, "background drain busy check")
        continue
      }
      if (!work) {
        this.scheduleBusyRetry(record, runtime)
        continue
      }
      runtime.busyRetries = undefined
      if (work.subagents + work.shells > 0) continue
      const carried = runtime.carriedToolCalls
      runtime.carriedToolCalls = 0
      this.clearDeferred(runtime, record)
      try {
        await this.evaluate(record, runtime, epoch, carried, true)
      } catch (error) {
        this.deps.log.error("background drain evaluation failed", { error: errorMessage(error) })
      }
    }
  }

  /** Shared in-flight background-drain sweep; see onBackgroundDrained(). */
  private drainInFlight?: Promise<void>

  // ---------------------------------------------------------------- transitions

  private async continueWith(record: GoalRecord, input: { text: string; description: string; turn: number }) {
    const runtime = this.runtime(record.sessionID)
    // No steer of any kind may land in the parent while the arm-time planner owns the window.
    if (runtime.planning === true) return
    // Every completion event after this dispatch belongs to the execution the steer starts; a succeeded delivered
    // before its started is a straggler from the previous turn. Marked before the dispatch (not after) so a user
    // turn started during the dispatch wins the flag via onExecutionStarted and its succeeded is evaluated.
    runtime.awaitingExecution = true
    runtime.continuationTools = runtime.toolCalls
    runtime.dropStragglerSucceeded = false
    if (this.goals.get(record.sessionID) === record) this.emit(record)
    try {
      await this.deps.session.synthetic({
        sessionID: record.sessionID,
        text: input.text,
        description: input.description,
        metadata: { source: Prompt.MARKER, goal: record.id, turn: input.turn },
        delivery: "steer",
        // Explicit `resume: true`: the kickoff must wake the session. Omitting it left the arm's fate to the
        // host default, and the goal could park with the pill reading "active" — indistinguishable from stuck.
        resume: true,
      })
      // The owed steer is admitted; no restart recovery is needed for this turn any more.
      if (record.pendingEvaluation?.phase === "continue") {
        delete record.pendingEvaluation
        void this.commit(record)
      }
    } catch (error) {
      // A synthetic steer that fails to land must not stop the goal: drop the queued/dispatched flag and retry.
      // onUserPrompt/clear/isDisposed all call invalidate(runtime), which clears runtime.timer.
      runtime.awaitingExecution = false
      runtime.continuationTools = undefined
      if (this.goals.get(record.sessionID) === record) this.emit(record)
      if (this.goals.get(record.sessionID) === record && record.status === "active") {
        this.notify(record.sessionID, "retry", "warning", "Goal still active", `Could not continue (${truncate(errorMessage(error), 160)}); retrying in ${formatDuration(CONTINUE_RETRY_MS)}.`)
        this.schedule(runtime, CONTINUE_RETRY_MS, () => {
          if (this.goals.get(record.sessionID) !== record || record.status !== "active") return
          void this.continueWith(record, input).catch((e) => this.deps.log.error("continuation retry failed", { error: errorMessage(e) }))
        })
      }
    }
  }

  /**
   * One terminal settle for every terminal path: persist the status, then announce it with a single outcome
   * story. `reason` is stored on the record and echoed in the notice body (falling back to the condition).
   */
  private settleTerminal(
    record: GoalRecord,
    status: Exclude<GoalStatus, "active" | "paused">,
    input: { kind: NoticeKind; level: NoticeLevel; title: string; reason?: string; iterations?: number },
  ): Promise<void> {
    const saved = this.finish(record, status, input.reason)
    // Arm the single post-verdict final report. The host folds the judge child's completion into the owner's
    // inbox and wakes it; without a directive that wake spends a turn acknowledging the verdict.
    this.pendingFinalReports.set(record.sessionID, {
      status,
      reason: input.reason || record.condition,
      ...(input.iterations !== undefined ? { iterations: input.iterations } : {}),
    })
    const story = outcomeStory({
      turns: record.turns,
      elapsedMs: (record.endedAt ?? this.deps.clock.now()) - record.startedAt,
      ...(input.iterations !== undefined ? { iterations: input.iterations } : {}),
    })
    this.notify(record.sessionID, input.kind, input.level, input.title, `${story} · ${input.reason || record.condition}`)
    return saved
  }

  /**
   * Persists the paused record before returning; the returned promise resolves once the durable write lands.
   */
  private pause(record: GoalRecord, reason: string, cause: PauseCause): Promise<void> {
    const runtime = this.runtime(record.sessionID)
    this.invalidate(runtime)
    this.clearDeferred(runtime, record)
    record.status = "paused"
    record.reason = reason
    record.pauseCause = cause
    const saved = this.commit(record)
    const atCap = this.deps.config.maxTurns > 0 && record.turns >= this.deps.config.maxTurns
    this.notify(
      record.sessionID,
      "paused",
      "warning",
      "Goal paused",
      atCap
        ? `${reason} It stays paused at the turn cap until you /goal clear or set a new goal; a message will not extend the cap.`
        : `${reason} Send a message to resume, or /goal clear.`,
    )
    return saved
  }

  /**
   * Persists the terminal status before returning; the returned promise resolves once the durable write lands.
   */
  private finish(record: GoalRecord, status: Exclude<GoalStatus, "active" | "paused">, reason?: string): Promise<void> {
    // Absence, not explicit undefined: the host rejects explicit-undefined keys in any RPC payload.
    delete record.pauseCause
    const runtime = this.runtimes.get(record.sessionID)
    if (runtime) {
      this.invalidate(runtime)
      this.clearDeferred(runtime, record)
    }
    record.status = status
    if (reason) record.reason = reason
    record.endedAt = this.deps.clock.now()
    this.writeLearningGoalTerminal(record)
    // Bound the in-memory map before committing: the just-finished record is the newest, so it is never evicted here.
    this.evictTerminalGoalsBeyondRetention()
    const saved = this.commit(record)
    // Opportunistic storage hygiene: once the just-finished record is durable, prune terminal records across
    // every directory at plugin storage under the same per-directory age/count caps the restore path applies.
    // Fire-and-forget: the finish path never waits on the prune (the returned promise is exactly `saved`).
    const prune = saved.then(() => this.deps.store.pruneAllDirectories(this.deps.clock.now()))
    const settle = prune.then((report) => {
      if (report.scanned > 0)
        this.deps.log.info("terminal goal records at plugin storage", {
          scanned: report.scanned,
          pruned: report.pruned,
          kept: report.scanned - report.pruned,
          droppedAged: report.droppedAged,
          droppedBeyondCap: report.droppedBeyondCap,
          droppedLogged: report.droppedLogged,
          unstampedKept: report.unstampedKept,
          ...(report.readOnly ? { readOnly: true } : {}),
          directories: report.directories,
        })
    }).catch((error) => this.deps.log.warn("terminal goal record prune failed", { sessionID: record.sessionID, error: errorMessage(error) }))
    this.pendingPrunes.add(settle)
    void settle.finally(() => this.pendingPrunes.delete(settle))
    const usageSnapshot = this.deps.session
      .usage(record.sessionID)
      .then((usage) => {
        if (this.goals.get(record.sessionID) !== record) return
        if (!usage) {
          this.deps.log.warn("final spend snapshot unavailable", { sessionID: record.sessionID })
          return
        }
        record.final = usage
        // Route the final snapshot through commit so the no-op cache mirrors the stored record exactly.
        void this.commit(record)
        // The commit-path `changed` event carries no spend (a usage() call per event is not affordable on the
        // hot path), and terminal goals are never re-pulled by the TUI's stale-chrome guard. Emit one more
        // snapshot with the settled spend so an open card/dialog shows the final figure immediately.
        const figures = this.runtimes.get(record.sessionID)?.figures
        this.deps.emitter.changed(
          record.sessionID,
          this.snapshot(record.sessionID, diffUsage(usage, record.baseline), figures?.contextSize, figures?.contextLimit),
        )
      })
      .catch((error) => this.deps.log.warn("final spend snapshot failed", { sessionID: record.sessionID, error: errorMessage(error) }))
      .finally(() => this.pendingUsage.delete(usageSnapshot))
    this.pendingUsage.add(usageSnapshot)
    return saved
  }

  /**
   * Bounds the in-memory map for very long plugin-lifetimes: once more than
   * {@link MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES} terminal records accumulate, the oldest (by `endedAt`,
   * falling back to `startedAt`) are dropped from `goals`. Live records are never dropped, whatever the cap.
   */
  private evictTerminalGoalsBeyondRetention(): void {
    const terminals: Array<{ sessionID: string; at: number }> = []
    for (const record of this.goals.values()) {
      if (isLive(record.status)) continue
      const at = typeof record.endedAt === "number" && Number.isFinite(record.endedAt)
        ? record.endedAt
        : typeof record.startedAt === "number" && Number.isFinite(record.startedAt)
          ? record.startedAt
          : 0
      terminals.push({ sessionID: record.sessionID, at })
    }
    if (terminals.length <= MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES) return
    terminals.sort((a, b) => a.at - b.at)
    const victims = terminals.slice(0, terminals.length - MAX_IN_MEMORY_TERMINAL_GOAL_ENTRIES)
    for (const { sessionID } of victims) {
      this.goals.delete(sessionID)
      this.lastCommit.delete(sessionID)
    }
  }
}