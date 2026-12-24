/**
 * Structured outcome telemetry derived from the durable learning journal.
 *
 * Pure aggregation only: the reader parses the JSONL file and hands the entries here.
 * Nothing in this module performs I/O, mutates its inputs, or throws on malformed data.
 * The formatted block is what `bun run diag` prints; telemetry is advisory context,
 * never a gate on any verdict.
 */
import { elideAtWordBoundary, formatDuration, memoizeBounded } from "../ui/format.ts"
import type { LearningEntry } from "./learning-log.ts"
import { isRecord } from "../coordinator/wire.ts"
import { safeCutIndex } from "../foundation/text-boundary.ts"

/** A failure theme is flagged recurring once it is seen this many times. */
export const RECURRING_THEME_THRESHOLD = 3
/** Default cap for the prompt-ready telemetry block (characters). */
export const DEFAULT_TELEMETRY_MAX_CHARS = 900
/** Maximum number of themes/conditions surfaced in the formatted block. */
const MAX_THEMES = 4
const MAX_CONDITIONS = 3

interface FailureTheme {
  readonly theme: string
  readonly count: number
  readonly recurring: boolean
}

interface RecurringCondition {
  readonly condition: string
  readonly count: number
}

interface TimeToGreen {
  readonly count: number
  readonly medianMs?: number
}

interface OutcomeTelemetry {
  /** Number of parsed journal entries that contributed. */
  readonly entries: number
  /** Terminal status -> count (goal_terminal, deduplicated against session_outcome). */
  readonly terminalCounts: Readonly<Record<string, number>>
  /** Turn verdict -> count. */
  readonly verdictCounts: Readonly<Record<string, number>>
  /** Normalized not_met reasons, most frequent first. */
  readonly failureThemes: readonly FailureTheme[]
  /** Median goal_armed -> achieved duration, paired by session + goal. */
  readonly timeToGreen: TimeToGreen
  /** Normalized goal conditions seen at more than one boundary. */
  readonly recurringConditions: readonly RecurringCondition[]
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

/**
 * Normalize a free-text reason into a stable comparison key. Lowercases, drops URLs,
 * hashes, durations and punctuation, and collapses whitespace. Never fabricates words:
 * the result is a lossy key for grouping, not a replacement for the original reason.
 */
/**
 * `normalizeReason` is pure and the journal tail it scans is dominated by repeated reasons and
 * conditions (the same handful of failure themes and armed conditions recur across entries). Each call
 * runs five regex passes, so the repeated values were being normalized over and over. A bounded memo keyed
 * by the trimmed string turns a repeat into one lookup: the blank guard already trims, so keying on the raw
 * value gave whitespace variants of the same reason two entries and defeated the cache on the exact repeat
 * case it exists for. The cache is bounded so a long session cannot grow it without limit.
 */
/** Bounded memo ceiling: journal tails repeat the same reasons, and a pure fold can recompute any evicted entry. */
const REASON_MEMO_LIMIT = 2048
/** Exposed for the cache-key contract test; normalization itself is unchanged. */
export const normalizeReasonMemo = memoizeBounded(normalizeReasonUncached, REASON_MEMO_LIMIT)
export function normalizeReason(reason: string | undefined): string {
  const key = asString(reason)
  if (!key) return ""
  return normalizeReasonMemo(key)
}

/** The raw five-pass normalization, kept separate so `normalizeReason` is a thin cache lookup around it. */
function normalizeReasonUncached(reason: string | undefined): string {
  const normalized = (reason ?? "")
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b[0-9a-f]{7,40}\b/g, " ")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|secs|second|seconds|min|mins|minute|minutes|h|hr|hrs|hour|hours|day|days)\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  return normalized.slice(0, safeCutIndex(normalized, 120))
}

function pairKey(entry: LearningEntry): string | undefined {
  const session = asString(entry.sessionID)
  const goal = asString(entry.goalID)
  return session && goal ? `${session}\u0000${goal}` : undefined
}

function validTime(ts: string | undefined): number | undefined {
  if (typeof ts !== "string" || !ts) return undefined
  const ms = Date.parse(ts)
  return Number.isFinite(ms) ? ms : undefined
}

function bump(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1
}

function sortedCounts(counts: Readonly<Record<string, number>>): Array<[string, number]> {
  // Equal counts tiebreak by code-unit order, not localeCompare: ICU collation is locale-dependent
  // (case, punctuation and accents rank differently per locale), so the same journal could order
  // differently on different machines.
  return Object.entries(counts).sort((a, b) =>
    b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  )
}

/** One terminal record reduced to the fields telemetry folds over; `identity` is its dedupe key. */
interface TerminalEvent {
  readonly key?: string
  readonly at?: number
  readonly status: string
  readonly identity: string
}

function terminalEvent(entry: LearningEntry): TerminalEvent | undefined {
  if (entry.kind !== "goal_terminal" && entry.kind !== "session_outcome") return undefined
  const status = asString(entry.status)
  if (!status) return undefined
  const key = pairKey(entry)
  const at = validTime(entry.ts)
  // goal_terminal and session_outcome are two records of the same terminal event; one identity
  // (pair, time, status) dedupes both the terminal counts and the green pairing below.
  // The parsed instant is the identity when it exists: two spellings of the same time are one event.
  const identity = `${key ?? ""}\u0000${at !== undefined ? at : entry.ts ?? ""}\u0000${status}`
  return { ...(key ? { key } : {}), ...(at !== undefined ? { at } : {}), status, identity }
}

/**
 * Aggregate a parsed learning journal into an outcome-telemetry summary.
 * Accepts any array; unknown/malformed entries are ignored by the field readers.
 */
export function summarizeOutcomeTelemetry(entries: readonly LearningEntry[]): OutcomeTelemetry {
  const terminalCounts: Record<string, number> = {}
  const verdictCounts: Record<string, number> = {}
  const themeCounts: Record<string, number> = {}
  const conditionCounts: Record<string, number> = {}
  const armedAt = new Map<string, number>()
  const terminals = new Map<string, TerminalEvent>()
  const greenDurations: number[] = []
  let contributingEntries = 0

  for (const entry of entries) {
    if (!isRecord(entry)) continue
    let contributed = false
    const key = pairKey(entry)

    const terminal = terminalEvent(entry)
    if (terminal && !terminals.has(terminal.identity)) {
      terminals.set(terminal.identity, terminal)
      contributed = true
    }

    if (entry.kind === "turn_verdict") {
      const verdict = asString(entry.verdict)
      if (verdict) {
        bump(verdictCounts, verdict)
        contributed = true
      }
      if (verdict === "not_met") {
        const theme = normalizeReason(asString(entry.reason))
        if (theme) {
          bump(themeCounts, theme)
          contributed = true
        }
      }
    }

    if (entry.kind === "goal_armed" || entry.kind === "goal_terminal" || entry.kind === "session_outcome") {
      const condition = normalizeReason(asString(entry.condition))
      if (condition) {
        bump(conditionCounts, condition)
        contributed = true
      }
    }

    if (key && entry.kind === "goal_armed") {
      const ms = validTime(entry.ts)
      if (ms !== undefined) {
        const prev = armedAt.get(key)
        if (prev === undefined || ms < prev) {
          armedAt.set(key, ms)
          contributed = true
        }
      }
    }
    if (contributed) contributingEntries += 1
  }

  for (const terminal of terminals.values()) bump(terminalCounts, terminal.status)

  // Pairing is order-independent: armed times were collected first. The one deduped terminal
  // set feeds both the counts and the green durations, so an event can no longer count twice
  // as a terminal but once as green (the two passes used different identities).
  for (const terminal of terminals.values()) {
    if (terminal.status !== "achieved" || terminal.key === undefined || terminal.at === undefined) continue
    const start = armedAt.get(terminal.key)
    if (start === undefined || terminal.at < start) continue
    greenDurations.push(terminal.at - start)
  }
  greenDurations.sort((a, b) => a - b)
  const mid = Math.floor(greenDurations.length / 2)
  // The telemetry labels this value a median, so an even count must average the two middle
  // durations. Taking only the upper one overstates time-to-green; odd counts keep the middle.
  const medianMs =
    greenDurations.length === 0
      ? undefined
      : greenDurations.length % 2 === 1
        ? greenDurations[mid]
        : (greenDurations[mid - 1]! + greenDurations[mid]!) / 2

  const failureThemes: FailureTheme[] = sortedCounts(themeCounts)
    .slice(0, MAX_THEMES)
    .map(([theme, count]) => ({ theme, count, recurring: count >= RECURRING_THEME_THRESHOLD }))

  const recurringConditions: RecurringCondition[] = sortedCounts(conditionCounts)
    .filter(([, count]) => count > 1)
    .slice(0, MAX_CONDITIONS)
    .map(([condition, count]) => ({ condition, count }))

  return {
    entries: contributingEntries,
    terminalCounts,
    verdictCounts,
    failureThemes,
    ...(medianMs !== undefined ? { timeToGreen: { count: greenDurations.length, medianMs } } : { timeToGreen: { count: 0 } }),
    recurringConditions,
  }
}

function countLine(counts: Readonly<Record<string, number>>): string {
  const pairs = sortedCounts(counts)
  return pairs.length ? pairs.map(([key, count]) => `${key}=${count}`).join(", ") : "none"
}

/**
 * Render a compact, prompt-ready telemetry block. Returns "" when the journal carries
 * no telemetry-worthy signal, so callers can simply append it to the learnings channel.
 */
export function formatOutcomeTelemetry(summary: OutcomeTelemetry, maxChars = DEFAULT_TELEMETRY_MAX_CHARS): string {
  const hasSignal = summary.entries > 0 && (
    Object.keys(summary.terminalCounts).length > 0 ||
    Object.keys(summary.verdictCounts).length > 0 ||
    summary.failureThemes.length > 0 ||
    summary.timeToGreen.count > 0 ||
    summary.recurringConditions.length > 0
  )
  if (!hasSignal) return ""

  const lines: string[] = []
  lines.push(`Outcome telemetry (from ${summary.entries} journal entries):`)
  lines.push(`- Terminal outcomes: ${countLine(summary.terminalCounts)}`)
  lines.push(`- Turn verdicts: ${countLine(summary.verdictCounts)}`)

  if (summary.failureThemes.length) {
    const themes = summary.failureThemes
      .map((t) => `"${t.theme}" x${t.count}${t.recurring ? " (recurring)" : ""}`)
      .join("; ")
    lines.push(`- Failure themes: ${themes}`)
  }

  if (summary.timeToGreen.count > 0 && summary.timeToGreen.medianMs !== undefined) {
    lines.push(`- Time to green: median ${formatDuration(summary.timeToGreen.medianMs)} over ${summary.timeToGreen.count} run${summary.timeToGreen.count === 1 ? "" : "s"}`)
  }

  if (summary.recurringConditions.length) {
    const conditions = summary.recurringConditions
      .map((c) => `"${c.condition}" x${c.count}`)
      .join("; ")
    lines.push(`- Recurring conditions: ${conditions}`)
  }

  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_TELEMETRY_MAX_CHARS
  return elideAtWordBoundary(lines.join("\n"), limit)
}
