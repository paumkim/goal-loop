import { errorMessage, type Classified } from "../../core/errors/index.ts"
import { truncate } from "../../core/ui/format.ts"
import {
  type CommitPolicy,
  type FailureInfo,
  type GoalRecord,
  type GoalSnapshot,
  type GoalStatus,
  type Notice,
  type NoticeKind,
  type NoticeLevel, type PauseCause, // may not become its own line: docs cite controller.ts:68 for the epoch field
  type UsageSnapshot,
  type VerdictEntry,
} from "../../core/foundation/types.ts"
import type { BackgroundWork, Delivery, PromptAttachments } from "../ports.ts"
import type { ControllerDeps, InterruptReason, Runtime } from "./state.ts"
import type { ControllerHost } from "./host.ts"
import * as Records from "./records.ts"
import * as Persistence from "./persistence.ts"
import * as Learning from "./learning.ts"
import * as Evaluation from "./evaluation.ts"
import * as Events from "./events.ts"
import * as ScheduledRetry from "./scheduled-retry/index.ts"
import * as Commands from "./commands.ts"
import * as Lifecycle from "./lifecycle.ts"
import * as SessionLocation from "./session-location.ts"
import * as Transitions from "./transitions.ts"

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
 * persistence/learning/commands/lifecycle/transitions/session-location) as free functions over narrow host interfaces; each surviving method below delegates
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
      pendingUsage: this.pendingUsage,
      pendingPrunes: this.pendingPrunes,
      isDisposed: () => this.disposed,
      isDraining: () => this.draining,
      directoryFor: (sessionID) => this.directoryFor(sessionID),
      commitForSession: (sessionID) => this.commitForSession(sessionID),
      live: (sessionID) => this.live(sessionID),
      snapshot: (sessionID, spend, contextSize, contextLimit) => this.snapshot(sessionID, spend, contextSize, contextLimit),
      bestEffort: (read, scope, extra) => this.bestEffort(read, scope, extra),
      contextSize: (sessionID) => this.contextSize(sessionID),
      spend: (sessionID) => this.spend(sessionID),
      liveRecordsVisibleHere: () => this.liveRecordsVisibleHere(),
      contextLimit: (sessionID) => this.contextLimit(sessionID),
      runtime: (sessionID) => this.runtime(sessionID),
      invalidate: (runtime, keepPending) => this.invalidate(runtime, keepPending),
      reset: (sessionID) => this.reset(sessionID),
      resumePendingEvaluations: () => this.resumePendingEvaluations(),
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
      writeLearningGoalArmed: (record) => this.writeLearningGoalArmed(record),
      writeLearningGoalTerminal: (record) => this.writeLearningGoalTerminal(record),
      learningLogFile: (directory) => this.learningLogFile(directory),
      newId: () => this.newId(),
      finish: (record, status, reason) => this.finish(record, status, reason),
      settleTerminal: (record, status, input) => this.settleTerminal(record, status, input),
      pause: (record, reason, cause) => this.pause(record, reason, cause),
      continueWith: (record, input) => this.continueWith(record, input),
      evaluate: (record, runtime, epoch, tools, ownerInFlight) => this.evaluate(record, runtime, epoch, tools, ownerInFlight),
      defer: (record, runtime, work, tools) => this.defer(record, runtime, work, tools),
      resolveBackgroundAndEvaluate: (record, runtime, epoch, tools) => this.resolveBackgroundAndEvaluate(record, runtime, epoch, tools),
      handleFailure: (record, runtime, failure, providerDetail) => this.handleFailure(record, runtime, failure, providerDetail),
      armCheckin: (record, runtime, previous) => this.armCheckin(record, runtime, previous),
      logStaleDrop: (record, runtime, epoch, phase) => this.logStaleDrop(record, runtime, epoch, phase),
      scheduleBusyRetry: (record, runtime) => this.scheduleBusyRetry(record, runtime),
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

  private handleFailure(record: GoalRecord, runtime: Runtime, failure: Classified, providerDetail = ""): void {
    Evaluation.handleFailure(this.host(), record, runtime, failure, providerDetail)
  }

  private defer(record: GoalRecord, runtime: Runtime, work: BackgroundWork, tools: number) {
    Evaluation.defer(this.host(), record, runtime, work, tools)
  }

  private armCheckin(record: GoalRecord, runtime: Runtime, previous: BackgroundWork) {
    Evaluation.armCheckin(this.host(), record, runtime, previous)
  }

  private async resolveBackgroundAndEvaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number): Promise<void> {
    return Evaluation.resolveBackgroundAndEvaluate(this.host(), record, runtime, epoch, tools)
  }

  private scheduleBusyRetry(record: GoalRecord, runtime: Runtime): void {
    Evaluation.scheduleBusyRetry(this.host(), record, runtime)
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

  // ---------------------------------------------------------------- session location

  noteSessionDirectory(sessionID: string, directory: string, reason: "event" | "move" = "event", seq?: number): void {
    SessionLocation.noteSessionDirectory(this.host(), sessionID, directory, reason, seq)
  }

  /** The explicit `session.moved` path; the generic event reconciliation covers hosts that report moves otherwise. */
  onSessionMoved(sessionID: string, directory: string, seq?: number): void {
    SessionLocation.onSessionMoved(this.host(), sessionID, directory, seq)
  }

  // ---------------------------------------------------------------- commands

  /** Entry point for `/goal <args>`. */
  async command(input: { sessionID: string; text: string; delivery: Delivery; planned?: boolean; condition?: string; provenance?: string } & PromptAttachments): Promise<void> {
    return Commands.command(this.host(), input)
  }

  async set(input: { sessionID: string; condition: string; delivery: Delivery; planned?: boolean; provenance?: string } & PromptAttachments): Promise<void> {
    return Commands.set(this.host(), input)
  }

  showPlanning(sessionID: string, condition: string): void {
    Commands.showPlanning(this.host(), sessionID, condition)
  }

  endPlanning(sessionID: string): void {
    Commands.endPlanning(this.host(), sessionID)
  }

  noteInvalidLoopCount(sessionID: string, invalidCount: string): void {
    Commands.noteInvalidLoopCount(this.host(), sessionID, invalidCount)
  }

  noteConditionTooLong(sessionID: string, length: number, limit: number): void {
    Commands.noteConditionTooLong(this.host(), sessionID, length, limit)
  }

  clear(sessionID: string): boolean {
    return Commands.clear(this.host(), sessionID)
  }

  async status(sessionID: string): Promise<void> {
    return Commands.status(this.host(), sessionID)
  }

  // ---------------------------------------------------------------- lifecycle

  async restore(options: { readonly resume?: boolean } = {}): Promise<number> {
    return Lifecycle.restore(this.host(), options)
  }

  /**
   * Re-dispatch the exactly one post-turn step a restored marker owes. The marker is deleted before any
   * dispatch so a second restore (or a concurrent adopt) cannot double-fire; every guard is read-only and
   * fails closed to "clear and do nothing" when a newer execution or a changed goal owns the turn now.
   * Body lives in scheduled-retry/restore-recovery.ts; name kept stable.
   */
  private resumePendingEvaluations(): void {
    ScheduledRetry.resumePendingEvaluations(this.host())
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
    return Lifecycle.sweepDeferred(this.host())
  }

  /** Shared in-flight background-drain sweep; see onBackgroundDrained(). */
  private drainInFlight?: Promise<void>

  // ---------------------------------------------------------------- transitions

  private async continueWith(record: GoalRecord, input: { text: string; description: string; turn: number }) {
    return Transitions.continueWith(this.host(), record, input)
  }

  private settleTerminal(
    record: GoalRecord,
    status: Exclude<GoalStatus, "active" | "paused">,
    input: { kind: NoticeKind; level: NoticeLevel; title: string; reason?: string; iterations?: number },
  ): Promise<void> {
    return Transitions.settleTerminal(this.host(), record, status, input)
  }

  private pause(record: GoalRecord, reason: string, cause: PauseCause): Promise<void> {
    return Transitions.pause(this.host(), record, reason, cause)
  }

  private finish(record: GoalRecord, status: Exclude<GoalStatus, "active" | "paused">, reason?: string): Promise<void> {
    return Transitions.finish(this.host(), record, status, reason)
  }

}
