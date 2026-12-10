import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { elideAtWordBoundary, formatDuration } from "../ui/format.ts"
import type { GoalRecord, GoalStatus, UsageSnapshot, Verdict, VerdictEntry } from "../foundation/types.ts"

const LEARNING_LOG_VERSION = 1 as const

/** Only ENOENT/ENOTDIR prove a journal absent; a looped or unreadable one still reports. */
const provesAbsence = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null)?.code
  return code === "ENOENT" || code === "ENOTDIR"
}

type LearningEntryKind = "goal_terminal" | "turn_verdict" | "goal_armed" | "session_outcome"

interface LearningEntryBase {
  readonly version: typeof LEARNING_LOG_VERSION
  readonly ts: string
  readonly kind: LearningEntryKind
  readonly sessionID: string
  readonly goalID: string
  readonly directory?: string
  readonly condition: string
  readonly reason?: string
  readonly turns?: number
  readonly toolCalls?: number
  readonly elapsedMs?: number
  readonly sha?: string
  readonly spend?: UsageSnapshot
  readonly lesson: string
}

interface GoalTerminalLearningEntry extends LearningEntryBase {
  readonly kind: "goal_terminal"
  readonly status: GoalStatus
}

interface TurnVerdictLearningEntry extends LearningEntryBase {
  readonly kind: "turn_verdict"
  readonly turn: number
  readonly verdict: Verdict
}

interface GoalArmedLearningEntry extends LearningEntryBase {
  readonly kind: "goal_armed"
}

interface SessionOutcomeLearningEntry extends LearningEntryBase {
  readonly kind: "session_outcome"
  readonly status: GoalStatus
}

export type LearningEntry = GoalTerminalLearningEntry | TurnVerdictLearningEntry | GoalArmedLearningEntry | SessionOutcomeLearningEntry

function iso(atMs: number): string {
  const d = new Date(atMs)
  return Number.isFinite(d.getTime()) ? d.toISOString() : new Date().toISOString()
}

function clean(text: string | undefined): string | undefined {
  if (typeof text !== "string") return undefined
  const t = text.trim()
  return t ? t : undefined
}

function metricsLine(turns?: number, toolCalls?: number, elapsedMs?: number): string {
  const parts: string[] = []
  if (typeof turns === "number" && Number.isFinite(turns)) parts.push(`${turns} turn${turns === 1 ? "" : "s"}`)
  if (typeof toolCalls === "number" && Number.isFinite(toolCalls)) parts.push(`${toolCalls} tool call${toolCalls === 1 ? "" : "s"}`)
  if (typeof elapsedMs === "number" && Number.isFinite(elapsedMs) && elapsedMs >= 0) parts.push(formatDuration(elapsedMs))
  return parts.join(", ")
}

function goalLesson(record: GoalRecord, reason: string | undefined): string {
  const why = clean(reason) ?? clean(record.reason) ?? "no reason recorded"
  const metrics = metricsLine(record.turns, undefined, record.endedAt && record.startedAt ? record.endedAt - record.startedAt : undefined)
  const suffix = metrics ? ` (${metrics}).` : "."
  switch (record.status) {
    case "achieved":
      return `Achieved: ${why}${suffix} Preserve the evidence and checks that proved completion; reuse this approach when similar conditions recur.`
    case "impossible":
      return `Judged impossible: ${why}${suffix} Reframe the condition, remove the blocker, or gather missing prerequisites before retrying.`
    case "cleared":
      return `Cleared before completion: ${why}${suffix} Capture remaining gaps and decide explicitly whether to resume, narrow scope, or stop.`
    case "failed":
      return `Failed due to unrecoverable error: ${why}${suffix} Treat this as a reliability issue: fix the underlying failure mode and add safeguards before retrying.`
    case "paused":
      return `Paused: ${why}${suffix} Resume with a concrete next step that addresses the pause cause.`
    case "active":
    default:
      return `Outcome recorded: ${why}${suffix} Extract a concrete lesson and apply it on the next attempt.`
  }
}

export function buildGoalTerminalLearningEntry(record: GoalRecord, atMs = Date.now()): GoalTerminalLearningEntry {
  const reason = clean(record.reason)
  const elapsedMs = record.endedAt && record.startedAt ? Math.max(0, record.endedAt - record.startedAt) : undefined
  const lastSha = record.history.at(-1)?.sha
  return {
    version: LEARNING_LOG_VERSION,
    ts: iso(atMs),
    kind: "goal_terminal",
    sessionID: record.sessionID,
    goalID: record.id,
    ...(clean(record.directory) ? { directory: clean(record.directory) } : {}),
    condition: record.condition,
    status: record.status as GoalStatus,
    ...(reason ? { reason } : {}),
    ...(typeof record.turns === "number" ? { turns: record.turns } : {}),
    ...(typeof elapsedMs === "number" ? { elapsedMs } : {}),
    ...(lastSha ? { sha: lastSha } : {}),
    ...(record.final ? { spend: record.final } : {}),
    lesson: goalLesson(record, reason),
  }
}

function turnVerdictLesson(verdict: Verdict, reason: string | undefined): string {
  const why = clean(reason) ?? "no reason recorded"
  switch (verdict) {
    case "met":
      return `Turn verdict met: ${why}. Lesson: the evidence was sufficient this turn; preserve the checks and proof that demonstrated completion.`
    case "impossible":
      return `Turn verdict impossible: ${why}. Lesson: stop repeating blocked work; reframe the goal or resolve the blocking constraint before continuing.`
    case "not_met":
    default:
      return `Turn verdict not met: ${why}. Lesson: close the stated evidence gaps with concrete, verifiable progress on the next turn.`
  }
}

export function buildTurnVerdictLearningEntry(
  record: GoalRecord,
  entry: VerdictEntry,
  atMs = Date.now(),
): TurnVerdictLearningEntry {
  const reason = clean(entry.reason)
  return {
    version: LEARNING_LOG_VERSION,
    ts: iso(atMs),
    kind: "turn_verdict",
    sessionID: record.sessionID,
    goalID: record.id,
    ...(clean(record.directory) ? { directory: clean(record.directory) } : {}),
    condition: record.condition,
    turn: entry.turn,
    verdict: entry.verdict,
    ...(reason ? { reason } : {}),
    ...(typeof entry.toolCalls === "number" ? { toolCalls: entry.toolCalls } : {}),
    elapsedMs: Math.max(0, entry.at - record.startedAt),
    ...(entry.sha ? { sha: entry.sha } : {}),
    ...(entry.spend ? { spend: entry.spend } : {}),
    lesson: turnVerdictLesson(entry.verdict, reason),
  }
}

export function buildGoalArmedLearningEntry(record: GoalRecord, atMs = Date.now()): GoalArmedLearningEntry {
  return {
    version: LEARNING_LOG_VERSION,
    ts: iso(atMs),
    kind: "goal_armed",
    sessionID: record.sessionID,
    goalID: record.id,
    ...(clean(record.directory) ? { directory: clean(record.directory) } : {}),
    condition: record.condition,
    lesson: `Goal armed: ${record.condition}. Lesson: define success clearly, log progress each turn, and use evidence to learn and improve until the condition holds.`,
  }
}

export function buildSessionOutcomeLearningEntry(record: GoalRecord, atMs = Date.now()): SessionOutcomeLearningEntry {
  const base = buildGoalTerminalLearningEntry(record, atMs)
  const reason = clean(record.reason) ?? "no reason recorded"
  const metrics = metricsLine(record.turns, undefined, record.endedAt && record.startedAt ? record.endedAt - record.startedAt : undefined)
  const metricSuffix = metrics ? ` (${metrics})` : ""
  const sessionLesson = `Session outcome for this goal: ${record.status} — ${reason}${metricSuffix}. Lesson for next sessions: review this outcome and its turn learnings, keep what worked, and change approach where evidence showed gaps.`
  return {
    version: LEARNING_LOG_VERSION,
    ts: base.ts,
    kind: "session_outcome",
    sessionID: base.sessionID,
    goalID: base.goalID,
    ...(base.directory ? { directory: base.directory } : {}),
    condition: base.condition,
    status: record.status as GoalStatus,
    ...(base.reason ? { reason: base.reason } : {}),
    ...(base.turns !== undefined ? { turns: base.turns } : {}),
    ...(base.elapsedMs !== undefined ? { elapsedMs: base.elapsedMs } : {}),
    ...(base.sha ? { sha: base.sha } : {}),
    ...(base.spend ? { spend: base.spend } : {}),
    lesson: sessionLesson,
  }
}

export function serializeLearningEntry(entry: LearningEntry): string {
  return `${JSON.stringify(entry)}\n`
}

const ensuredDirs = new Set<string>()

/**
 * `line` prefixed with "\n" when the journal's last byte is not one — a crash mid-append left a
 * torn last line, and gluing onto it would lose the new entry with the torn one. Missing/empty
 * needs no separator; any probe failure reads as none (the append itself then traces as before).
 * Never throws: logging must never break the caller.
 */
function separatedLine(target: string, line: string): string {
  let handle: number | undefined
  try {
    handle = openSync(target, "r")
    const size = statSync(target).size
    if (size === 0) return line
    const last = Buffer.alloc(1)
    readSync(handle, last, 0, 1, size - 1)
    return last[0] === 0x0a ? line : `\n${line}`
  } catch {
    return line
  } finally {
    if (handle !== undefined) {
      try { closeSync(handle) } catch { /* probe close failure never blocks the append */ }
    }
  }
}

/** Best-effort append of one JSONL learning entry. Never throws. */
export function appendLearningEntry(file: string | undefined, entry: LearningEntry): void {
  const target = typeof file === "string" ? file.trim() : ""
  if (!target) return
  const dir = dirname(target)
  const line = serializeLearningEntry(entry)
  try {
    if (!ensuredDirs.has(dir)) {
      mkdirSync(dir, { recursive: true })
      ensuredDirs.add(dir)
    }
    appendFileSync(target, separatedLine(target, line))
  } catch (error) {
    // If the directory was removed after being ensured, recover once; logging must never break the caller.
    if (ensuredDirs.has(dir) && (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      try {
        ensuredDirs.delete(dir)
        mkdirSync(dir, { recursive: true })
        ensuredDirs.add(dir)
        appendFileSync(target, separatedLine(target, line))
      } catch (error) {
        // Best effort still holds; the failure is visible instead of silent.
        console.warn("learning log append retry failed", { error: String(error), file: target })
      }
      return
    }
    console.warn("learning log append failed", { error: String(error), file: target })
  }
}

/**
 * Goal IDs whose terminal outcome is durably present in a JSONL journal. Only `goal_terminal` and
 * `session_outcome` entries count — an armed marker or a single verdict is not an outcome. Reads the whole
 * journal, not the bounded prompt-tail window, so older outcomes are still recognized for storage cleanup.
 * Best effort: a missing, unreadable or malformed journal contributes no IDs (fail closed — nothing is deleted).
 *
 * A missing journal (no learnings written yet) contributes no IDs silently. Malformed lines (unparseable
 * JSON, or a JSON scalar/array) are counted and surface once through `onError` as an invalid-shape error;
 * valid entries of other kinds/versions still skip silently. Any other read failure also
 * contributes no IDs — callers must never throw and must never delete on its say-so — but surfaces through
 * `onError` first: an unreadable journal otherwise reads as "no confirmed outcomes" with no trace, so
 * journal-confirmed terminal records are never pruned and nobody learns why. A throwing `onError` hook
 * is fenced off, mirroring the store's error hook.
 */
export function readLoggedTerminalGoalIDs(
  file: string | undefined,
  onError?: (error: unknown) => void,
): ReadonlySet<string> {
  const ids = new Set<string>()
  const target = typeof file === "string" ? file.trim() : ""
  if (!target) return ids
  try {
    let malformedLines = 0
    for (const line of readFileSync(target, "utf8").split("\n")) {
      if (!line.trim()) continue
      let parsed: unknown
      try {
        parsed = JSON.parse(line)
      } catch {
        malformedLines++
        continue
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        malformedLines++
        continue
      }
      const entry = parsed as Partial<LearningEntry>
      if (entry.version !== LEARNING_LOG_VERSION) continue
      if (entry.kind !== "goal_terminal" && entry.kind !== "session_outcome") continue
      if (typeof entry.goalID === "string" && entry.goalID) ids.add(entry.goalID)
    }
    reportJournalShape(onError, malformedLines)
  } catch (error) {
    // Fail closed: no journal read means no confirmed outcomes.
    if (!provesAbsence(error)) {
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break the read path.
      }
    }
  }
  return ids
}

interface RecentLearning {
  readonly kind: LearningEntryKind
  readonly ts: string
  readonly condition?: string
  readonly verdict?: string
  readonly status?: string
  readonly lesson: string
}

const LEARNING_KINDS = new Set<LearningEntryKind>([
  "goal_terminal", "turn_verdict", "goal_armed", "session_outcome",
])

/** Report a journal shape failure through the caller's hook, fenced so a throwing hook never breaks the read. */
function reportJournalShape(onError: ((error: unknown) => void) | undefined, malformedLines: number): void {
  if (!onError || malformedLines === 0) return
  try {
    onError(new Error(`learning journal has invalid shape: ${malformedLines} malformed line(s)`))
  } catch {
    // A throwing error hook must not break the read path.
  }
}

/**
 * Best-effort parse of JSONL learning text. Blank, malformed, non-object, unknown-kind and
 * timestamp-less lines are skipped; the reader never throws. Malformed and non-object lines are
 * counted and reported once through `onError` when given (unknown-kind/timestamp-less lines stay
 * silent forward-compat skips). Exported so the runtime can read the log once and derive both
 * recent learnings and aggregate telemetry from the same entries.
 */
export function parseLearningEntries(text: string, onError?: (error: unknown) => void): LearningEntry[] {
  if (typeof text !== "string" || !text.trim()) return []
  const out: LearningEntry[] = []
  let malformedLines = 0
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch {
      malformedLines++
      continue
    }
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      malformedLines++
      continue
    }
    const record = value as Record<string, unknown>
    const kind = record.kind
    if (typeof kind !== "string" || !LEARNING_KINDS.has(kind as LearningEntryKind)) continue
    if (typeof record.ts !== "string") continue
    out.push(value as LearningEntry)
  }
  reportJournalShape(onError, malformedLines)
  return out
}

/**
 * Derive recent-learning summaries from already-parsed entries (most recent last).
 *
 * Recent means greatest `ts`, not last in the array: the journal is shared
 * across processes, so appends can land out of ts order. The sort is stable,
 * so equal timestamps keep append order; an unparseable ts parses to NaN,
 * which Array.sort treats as a tie, so it also keeps append order.
 */
export function recentLearningsFromEntries(entries: readonly LearningEntry[], limit = 6): RecentLearning[] {
  if (limit <= 0) return []
  const byTs = entries.slice().sort((left, right) => Date.parse(left.ts) - Date.parse(right.ts))
  const out: RecentLearning[] = []
  for (let i = byTs.length - 1; i >= 0 && out.length < limit; i--) {
    const entry = byTs[i]
    if (!entry) continue
    const lesson = typeof entry.lesson === "string" ? entry.lesson.trim() : ""
    if (!lesson) continue
    out.push({
      kind: entry.kind,
      ts: entry.ts,
      ...(typeof entry.condition === "string" ? { condition: entry.condition } : {}),
      ...("verdict" in entry && typeof entry.verdict === "string" ? { verdict: entry.verdict } : {}),
      ...("status" in entry && typeof entry.status === "string" ? { status: entry.status } : {}),
      lesson,
    })
  }
  return out.reverse()
}

/**
 * Default byte window for the prompt-facing tail read. The journal is append-only and grows with every goal version;
 * reading the tail keeps per-tick I/O bounded regardless of how many historical entries exist.
 */
const LEARNING_TAIL_MAX_BYTES = 256 * 1024

/**
 * Best-effort read of learning entries from the tail of a JSONL journal without loading the whole file.
 * Only complete lines are parsed: a partial first line (the byte window starts mid-line) and a partial trailing line
 * (a concurrent append) are dropped. Small files fall back to a plain full read. Never throws.
 *
 * A missing journal (no learnings written yet) yields no entries silently. Any other read failure also
 * yields no entries — callers must never throw — but surfaces through `onError` first: an unreadable
 * journal must not read as "no learnings", or the evaluator prompt loses its lessons with no trace while
 * writes to the same journal already warn. Malformed lines inside the kept window surface the same way,
 * once per read; the sliced partial first/last lines never count. A throwing `onError` hook is fenced off, mirroring the store's
 * error hook.
 */
export function readLearningEntriesTail(
  file: string | undefined,
  maxBytes = LEARNING_TAIL_MAX_BYTES,
  onError?: (error: unknown) => void,
): LearningEntry[] {
  const target = typeof file === "string" ? file.trim() : ""
  if (!target || maxBytes <= 0) return []
  try {
    const size = statSync(target).size
    if (size <= maxBytes) return parseLearningEntries(readFileSync(target, "utf8"), onError)
    const fd = openSync(target, "r")
    try {
      const buf = Buffer.alloc(maxBytes)
      const read = readSync(fd, buf, 0, maxBytes, size - maxBytes)
      let text = buf.subarray(0, read).toString("utf8")
      const firstNl = text.indexOf("\n")
      if (firstNl !== -1) text = text.slice(firstNl + 1) // window start is mid-line — drop the partial line
      const lastNl = text.lastIndexOf("\n")
      if (lastNl !== -1) text = text.slice(0, lastNl) // trailing partial line from a concurrent append
      return parseLearningEntries(text, onError)
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (!provesAbsence(error)) {
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break the read path.
      }
    }
    return []
  }
}

/**
 * Best-effort read of recent learning entries (most recent last). Never throws.
 *
 * A missing journal yields no entries silently. Any other read failure also yields no entries, but
 * surfaces through `onError` first, mirroring `readLearningEntriesTail` / `readLoggedTerminalGoalIDs`:
 * an unreadable journal must not read as "no recent learnings" with no trace. Malformed lines surface
 * once the same way. A throwing `onError`
 * hook is fenced off.
 */
export function readRecentLearnings(
  file: string | undefined,
  limit = 6,
  onError?: (error: unknown) => void,
): RecentLearning[] {
  const target = typeof file === "string" ? file.trim() : ""
  if (!target || limit <= 0) return []
  try {
    return recentLearningsFromEntries(parseLearningEntries(readFileSync(target, "utf8"), onError), limit)
  } catch (error) {
    if (!provesAbsence(error)) {
      try {
        onError?.(error)
      } catch {
        // A throwing error hook must not break the read path.
      }
    }
    return []
  }
}

/** Format recent learnings for prompt injection (or empty string). */
export function formatRecentLearnings(learnings: readonly RecentLearning[], maxChars = 1200): string {
  if (!learnings.length) return ""
  const lines = learnings.map((l, i) => {
    const tag = [l.kind, l.verdict ?? l.status].filter(Boolean).join("/")
    const head = tag ? `[${tag}] ` : ""
    return `${i + 1}. ${head}${l.lesson}`
  })
  const text = elideAtWordBoundary(lines.join("\n"), maxChars)
  return `Recent learnings from this goal (apply them to improve this turn):\n${text}`
}
