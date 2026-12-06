// The composition-root host contract the extracted controller modules run against. Each module declares its
// own narrow interface over the subset it uses; `GoalController.host()` builds one object that satisfies them
// all, so the facade stays the single place that binds `this` to free functions.
import type { Classified } from "../../core/errors/index.ts"
import type {
  CommitPolicy,
  GoalRecord,
  GoalSnapshot,
  GoalStatus,
  NoticeKind,
  NoticeLevel,
  PauseCause,
  UsageSnapshot,
  VerdictEntry,
} from "../../core/foundation/types.ts"
import type { BackgroundWork } from "../ports.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

export interface ControllerHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly running: Set<string>
  readonly directories: Map<string, string>
  readonly commitPolicies: Map<string, CommitPolicy>
  readonly directorySeq: Map<string, number>
  readonly explicitMoves: Set<string>
  readonly lastCommit: Map<string, string>
  readonly pendingFinalReports: Map<string, { status: string; reason: string; iterations?: number }>
  readonly pendingUsage: Set<Promise<void>>
  readonly pendingPrunes: Set<Promise<void>>
  isDisposed(): boolean
  isDraining(): boolean
  // records
  directoryFor(sessionID: string): string
  commitForSession(sessionID: string): CommitPolicy
  live(sessionID: string): GoalRecord | undefined
  snapshot(sessionID: string, spend?: UsageSnapshot, contextSize?: number, contextLimit?: number): GoalSnapshot | null
  bestEffort<T>(read: Promise<T>, scope: string, extra?: Record<string, unknown>): Promise<T | undefined>
  contextSize(sessionID: string): Promise<number | undefined>
  contextLimit(sessionID: string): Promise<number | undefined>
  spend(sessionID: string): Promise<UsageSnapshot | undefined>
  liveRecordsVisibleHere(): Promise<GoalRecord[]>
  // persistence
  runtime(sessionID: string): Runtime
  invalidate(runtime: Runtime, keepPending?: boolean): void
  clearDeferred(runtime: Runtime, record?: GoalRecord): void
  commit(record: GoalRecord): Promise<void>
  emit(record: GoalRecord): void
  notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string): void
  stale(record: GoalRecord, runtime: Runtime, epoch: number): boolean
  schedule(runtime: Runtime, ms: number, callback: () => void): void
  scheduleVerdictRecovery(runtime: Runtime, ms: number, callback: () => void): void
  startEvaluating(runtime: Runtime): object
  finishEvaluating(runtime: Runtime, owner: object): void
  reset(sessionID: string): void
  resumePendingEvaluations(): void
  // learning
  recentLearningsForPrompt(record: GoalRecord): string | undefined
  writeLearningTurnVerdict(record: GoalRecord, entry: VerdictEntry): void
  writeLearningGoalArmed(record: GoalRecord): void
  writeLearningGoalTerminal(record: GoalRecord): void
  learningLogFile(directory: string | undefined): string | undefined
  // commands / lifecycle
  newId(): string
  finish(record: GoalRecord, status: Exclude<GoalStatus, "active" | "paused">, reason?: string): Promise<void>
  settleTerminal(
    record: GoalRecord,
    status: Exclude<GoalStatus, "active" | "paused">,
    input: { kind: NoticeKind; level: NoticeLevel; title: string; reason?: string; iterations?: number },
  ): Promise<void>
  pause(record: GoalRecord, reason: string, cause: PauseCause): Promise<void>
  continueWith(record: GoalRecord, input: { text: string; description: string; turn: number }): Promise<void>
  // evaluation
  evaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number, ownerInFlight: boolean): Promise<void>
  defer(record: GoalRecord, runtime: Runtime, work: BackgroundWork, tools: number): void
  resolveBackgroundAndEvaluate(record: GoalRecord, runtime: Runtime, epoch: number, tools: number): Promise<void>
  handleFailure(record: GoalRecord, runtime: Runtime, failure: Classified, providerDetail?: string): void
  armCheckin(record: GoalRecord, runtime: Runtime, previous: BackgroundWork): void
  logStaleDrop(record: GoalRecord, runtime: Runtime, epoch: number, phase: string): void
  scheduleBusyRetry(record: GoalRecord, runtime: Runtime): void
}