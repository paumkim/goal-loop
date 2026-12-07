// Commands: the `/goal` command surface — parse, arm, set, planning paint, clear/status and the
// change-risk strict-gate notice. Extracted from the state machine as free functions over a
// narrow host; the facade methods delegate here so every prototype entry point stays stable.
import { classifyChangeRisk, collectChangeSetPaths, formatStrictGateNotice, STRICT_GATE_NOTICE_TITLE } from "../../core/coordinator/change-risk.ts"
import { errorMessage } from "../../core/errors/index.ts"
import { formatStatus, statusLabel } from "../../core/ui/format.ts"
import { parseGoalCommand } from "../../core/parse.ts"
import * as Prompt from "../../core/prompts.ts"
import {
  isLive,
  type CommitPolicy,
  type GoalRecord,
  type GoalSnapshot,
  type GoalStatus,
  planningSnapshotId,
  type NoticeKind,
  type NoticeLevel,
  type UsageSnapshot,
} from "../../core/foundation/types.ts"
import type { BackgroundWork, Delivery, PromptAttachments } from "../ports.ts"
import type { ControllerDeps, Runtime } from "./state.ts"

/**
 * The subset of `GoalController` the command surface reaches back into: the maps, the arm-time
 * identity mint, the read/persistence primitives, and the terminal `finish` a superseded or
 * failed arm settles through.
 */
export interface CommandsHost {
  readonly deps: ControllerDeps
  readonly goals: Map<string, GoalRecord>
  readonly runtimes: Map<string, Runtime>
  readonly pendingFinalReports: Map<string, { status: string; reason: string; iterations?: number }>
  newId(): string
  directoryFor(sessionID: string): string
  live(sessionID: string): GoalRecord | undefined
  commitForSession(sessionID: string): CommitPolicy
  bestEffort<T>(read: Promise<T>, scope: string, extra?: Record<string, unknown>): Promise<T | undefined>
  spend(sessionID: string): Promise<UsageSnapshot | undefined>
  reset(sessionID: string): void
  commit(record: GoalRecord): Promise<void>
  notify(sessionID: string, kind: NoticeKind, level: NoticeLevel, title: string, body: string): void
  finish(record: GoalRecord, status: Exclude<GoalStatus, "active" | "paused">, reason?: string): Promise<void>
  writeLearningGoalArmed(record: GoalRecord): void
  armCheckin(record: GoalRecord, runtime: Runtime, previous: BackgroundWork): void
}

/** Entry point for `/goal <args>`. */
export async function command(host: CommandsHost, input: { sessionID: string; text: string; delivery: Delivery; planned?: boolean; condition?: string; provenance?: string } & PromptAttachments): Promise<void> {
  const parsed = parseGoalCommand(input.text, host.deps.config.maxConditionChars)
  switch (parsed.type) {
    case "status":
      return status(host, input.sessionID)
    case "clear":
      clear(host, input.sessionID)
      return
    case "invalid":
      host.notify(input.sessionID, "error", "error", "Goal not set", parsed.message)
      return
    case "set":
      return set(host, { ...input, condition: input.condition ?? parsed.condition, ...(input.planned ? { planned: true } : {}) })
  }
}

/**
 * Create, persist and announce a goal record. Shared only by the command path (`set()`), which then asks the
 * host to admit a synthetic directive message. Returns the record.
 */
export async function arm(host: CommandsHost, input: { sessionID: string; condition: string }): Promise<GoalRecord> {
  const { sessionID, condition } = input
  // A new /goal supersedes any final-report directive left by a previous terminal verdict.
  host.pendingFinalReports.delete(sessionID)
  const previous = host.live(sessionID)
  if (previous) host.finish(previous, "cleared", "Replaced by a new goal.")
  const now = host.deps.clock.now()
  const measured = await host.bestEffort(host.deps.session.usage(sessionID), "usage", { sessionID })
  // A failed arm-time read leaves the baseline absent (unknown, seeded by the first successful
  // read in evaluation) — zero-seeding it here reported the session's whole pre-arm cumulative
  // usage as this goal's spend. A resolved reading is the proved baseline, zero included.
  const record: GoalRecord = {
    version: 1,
    id: host.newId(),
    sessionID,
    directory: host.directoryFor(sessionID),
    condition,
    status: "active",
    setAt: now,
    startedAt: now,
    turns: 0,
    stall: 0,
    retries: 0,
    checkins: 0,
    ...(measured ? { baseline: measured } : {}),
    history: [],
  }
  host.goals.set(sessionID, record)
  host.reset(sessionID)
  const armRuntime = host.runtimes.get(sessionID)
  if (armRuntime && measured) armRuntime.turnUsage = measured
  // Await the initial write: a crash between arm() returning and the record landing would silently un-set the goal.
  await host.commit(record)
  if (record.status === "active") host.writeLearningGoalArmed(record)
  surfaceChangeRiskStrictGate(host, sessionID, host.directoryFor(sessionID))
  host.notify(sessionID, "set", "info", previous ? "Goal replaced" : "Goal set", condition)
  return record
}

export async function set(host: CommandsHost, input: { sessionID: string; condition: string; delivery: Delivery; planned?: boolean; provenance?: string } & PromptAttachments): Promise<void> {
  const { sessionID, condition } = input
  const record = await arm(host, { sessionID, condition })
  try {
    await host.deps.session.prompt({
      sessionID,
      // One text for both channels: the directive carries the armed condition, and the requester's own words
      // ride only as a leading provenance line. No synthetic raw-body kickoff can compete with the condition.
      text: [
        input.provenance,
        Prompt.directive(condition, host.commitForSession(sessionID), input.planned === true),
      ].filter(Boolean).join("\n"),
      delivery: input.delivery,
      ...(input.files?.length ? { files: input.files } : {}),
      ...(input.agents?.length ? { agents: input.agents } : {}),
      ...(input.skills?.length ? { skills: input.skills } : {}),
    })
  } catch (error) {
    if (host.goals.get(sessionID) === record) host.finish(record, "failed", `Could not start the goal: ${errorMessage(error)}`)
    throw error
  }
}

/**
 * Paint a transient goal bar while the arm-time planner distils the raw `/goal` body. The controller has no
 * record yet (arming happens after planning), so this snapshot is emitted straight to the ports and never
 * stored: the real `arm()` commit immediately replaces it with the authoritative condition.
 */
export function showPlanning(host: CommandsHost, sessionID: string, condition: string): void {
  const now = host.deps.clock.now()
  // A /goal arm runs this planner before arm() creates the new record. If the session already has a
  // waiting goal, its idle check-in is still armed: clear it so it cannot fire into the parent while
  // the planner is working. endPlanning() restores it if no replacement was armed.
  const runtime = host.runtimes.get(sessionID)
  if (runtime) {
    runtime.planning = true
    if (runtime.timer !== undefined) {
      host.deps.clock.clearTimeout(runtime.timer)
      runtime.timer = undefined
    }
  }
  const snapshot: GoalSnapshot = {
    version: 1,
    id: planningSnapshotId(sessionID),
    sessionID,
    directory: host.directoryFor(sessionID),
    condition,
    status: "active",
    setAt: now,
    startedAt: now,
    turns: 0,
    stall: 0,
    retries: 0,
    checkins: 0,
    history: [],
    elapsedMs: 0,
    evaluating: false,
    waiting: false,
    queued: true,
  }
  host.deps.emitter.changed(sessionID, snapshot)
}

/**
 * The arm-time planner finished, failed or was aborted: lift the check-in suppression set by showPlanning().
 * A successful arm resets the runtime, so this only restores a wait that was left live by a failed plan.
 */
export function endPlanning(host: CommandsHost, sessionID: string): void {
  const runtime = host.runtimes.get(sessionID)
  if (!runtime || runtime.planning !== true) return
  runtime.planning = false
  const record = host.goals.get(sessionID)
  if (!record || record.status !== "active") return
  if (runtime.deferredSince === undefined && record.waitingSince === undefined) return
  runtime.lastCheckinAt = host.deps.clock.now()
  host.armCheckin(record, runtime, { subagents: 0, shells: 0 })
}

/** User-visible notice for a present-but-invalid loop count suffix. Stated, never guessed; the default applies. */
export function noteInvalidLoopCount(host: CommandsHost, sessionID: string, invalidCount: string): void {
  // Printable ASCII only, capped with an ellipsis, before echoing the suffix into a notice.
  let shown = ""
  for (const ch of invalidCount) {
    const code = ch.charCodeAt(0)
    if (shown.length >= 32) { shown += "..."; break }
    shown += code >= 32 && code <= 126 ? ch : "?"
  }
  const reason =
    shown === "" ? "nothing was provided after `/loop-` or `/loop=`" : `"${shown}" is not a valid loop count (an integer from 1 to 1000)`
  host.notify(sessionID, "set", "warning", "Loop count ignored", `${reason}; using the default limit of ${host.deps.config.maxLoops}.`)
}

/** Report an objective that exceeds the configured condition limit. Called before the directive is rewritten; nothing is armed and the prompt is left untouched. */
export function noteConditionTooLong(host: CommandsHost, sessionID: string, length: number, limit: number): void {
  host.notify(sessionID, "error", "error", "Loop not set", `Goal condition is ${length} characters; the limit is ${limit}.`)
}

export function clear(host: CommandsHost, sessionID: string): boolean {
  // A one-shot final-report directive can still be armed after a terminal verdict, when
  // `live()` is already empty. Drop it before the early return so /goal clear cannot leave it
  // to fire on the next model turn about a finished goal.
  host.pendingFinalReports.delete(sessionID)
  const record = host.live(sessionID)
  if (!record) {
    host.notify(sessionID, "cleared", "info", "No goal set", "There is no active goal in this session.")
    return false
  }
  host.finish(record, "cleared")
  host.notify(sessionID, "cleared", "info", "Goal cleared", record.condition)
  return true
}

export async function status(host: CommandsHost, sessionID: string): Promise<void> {
  const record = host.goals.get(sessionID)
  if (!record) {
    host.notify(sessionID, "status", "info", "No goal set", "Set one with /goal <condition>.")
    return
  }
  const spend = await host.spend(sessionID)
  const text = formatStatus(record, host.deps.clock.now(), spend)
  const title = isLive(record.status) ? `Goal ${statusLabel(record.status)}` : record.status === "achieved" ? "No goal set \u00B7 last goal achieved" : "No goal set"
  host.notify(sessionID, "status", "info", title, text)
}

/**
 * Best-effort change-risk classification for the session's working directory. When the change set
 * touches high-risk sensitive surfaces (deps, auth, migrations, CI/release, data paths), surface a
 * strict-gate notice so stricter gates/review are explicit before landing.
 */
export function surfaceChangeRiskStrictGate(host: CommandsHost, sessionID: string, directory: string): void {
  try {
    const paths = collectChangeSetPaths(directory, (error) => host.deps.log.warn("change-risk git read failed; change set may be incomplete", { sessionID, error: errorMessage(error) }))
    if (paths.length === 0) return
    const assessment = classifyChangeRisk(paths)
    if (!assessment.highRisk) return
    host.notify(sessionID, "set", "warning", STRICT_GATE_NOTICE_TITLE, formatStrictGateNotice(assessment))
    host.deps.log.info("change-risk strict gate surfaced", {
      sessionID,
      tier: assessment.tier,
      surfaces: [...assessment.surfaces],
      files: paths.length,
    })
  } catch (error) {
    host.deps.log.warn("change-risk classification failed", { sessionID, error: errorMessage(error) })
  }
}

