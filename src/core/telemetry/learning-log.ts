import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs"
import { provesAbsence } from "../foundation/presence.ts"
import { isRecord } from "../foundation/record.ts"
import type { GoalStatus, UsageSnapshot, Verdict } from "../foundation/types.ts"

const LEARNING_LOG_VERSION = 1 as const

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
 * silent forward-compat skips). Exported so a reader can derive both the digest and aggregate
 * telemetry from the same entries.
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
    if (!isRecord(value)) {
      malformedLines++
      continue
    }
    const kind = value.kind
    if (typeof kind !== "string" || !LEARNING_KINDS.has(kind as LearningEntryKind)) continue
    if (typeof value.ts !== "string") continue
    out.push(value as unknown as LearningEntry)
  }
  reportJournalShape(onError, malformedLines)
  return out
}

/** Default byte window for the bounded tail read. The journal is append-only and grows with every entry; reading the tail keeps per-tick I/O bounded regardless of how much history exists. */
const LEARNING_TAIL_MAX_BYTES = 256 * 1024

/**
 * Best-effort read of learning entries from the tail of a JSONL journal without loading the whole file.
 * Only complete lines are parsed: a partial first line (the byte window starts mid-line) and a partial trailing line
 * (a concurrent append) are dropped. A complete final JSON record without a newline is kept. Small files fall back to
 * a plain full read. Never throws.
 *
 * A missing journal (no entries yet) yields no entries silently. Any other read failure also
 * yields no entries — callers must never throw — but surfaces through `onError` first: an unreadable
 * journal must not read as "no learnings", or the digest loses its lessons with no trace. Malformed
 * lines inside the kept window surface the same way, once per read; the sliced partial first/last
 * lines never count. A throwing `onError` hook is fenced off, mirroring the store's error hook.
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
      if (lastNl !== -1) {
        // A valid final JSON record is complete without a newline; a partial append is not.
        const keepUnterminatedTrailing = !text.endsWith("\n") &&
          parseLearningEntries(text.slice(lastNl + 1)).length > 0
        if (!keepUnterminatedTrailing) text = text.slice(0, lastNl)
      }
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
