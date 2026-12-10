/**
 * Pure helpers behind the goal-history rendering in the TUI detail dialog (`src/tui-history.tsx`).
 * No I/O, no JSX, no theme — everything here is unit-tested in `test/core/history.test.ts`.
 */
import { nonNegative } from "../ui/format.ts"
import type { VerdictEntry } from "../foundation/types.ts"

/** Width of the label column in the goal surfaces (detail dialog rows, history rail). */
export const LABEL = 10

/** Unicode bar pair — the default everywhere UTF-8 renders. */
const BAR_FILLED = "█"
const BAR_EMPTY = "░"
/** ASCII bar pair — selected under NO_COLOR / TERM=dumb (the same predicate as reduced motion), where eighth-block glyphs are not guaranteed to exist. */
const BAR_FILLED_ASCII = "#"
const BAR_EMPTY_ASCII = "-"

const VERDICT_MET_ASCII = "+"
const VERDICT_IMPOSSIBLE_ASCII = "!"
const VERDICT_NOT_MET_ASCII = "x"

/**
 * The verdict glyph — shape carries the verdict when NO_COLOR strips hue. `ascii` swaps the
 * Unicode pair (+ neighbors `!`/`x` from the sparkline/bar ramp family) under NO_COLOR /
 * TERM=dumb, like every other glyph the plugin paints on a reduced-color surface.
 */
export function verdictGlyph(verdict: VerdictEntry["verdict"], ascii: boolean = false): string {
  switch (verdict) {
    case "met":
      return ascii ? VERDICT_MET_ASCII : "✓"
    case "impossible":
      return ascii ? VERDICT_IMPOSSIBLE_ASCII : "⊘"
    default:
      return ascii ? VERDICT_NOT_MET_ASCII : "✗"
  }
}

/**
 * The glyph for one recorded verdict. A met verdict whose turn used zero tool calls is a
 * satisfied-at-HEAD landing — the evaluator found the condition already holding and nothing
 * was produced — so it paints the hollow glyph (color: ○, reduced-color/ASCII: .), the same
 * zero-work grammar the progress rail uses for completed steps. Everything else (met with work, every
 * not_met, every impossible, or a record from before toolCalls existed) paints the verdict's
 * own glyph via verdictGlyph.
 */
export function verdictEntryGlyph(entry: { verdict: VerdictEntry["verdict"]; toolCalls?: number }, ascii: boolean = false): string {
  if (entry.verdict === "met" && entry.toolCalls === 0) return ascii ? "." : "\u25CB"
  return verdictGlyph(entry.verdict, ascii)
}

/**
 * The verdict trail to render: at most `limit` newest verdicts, oldest first.
 * `total` is the full history length so the caption can say `<shown> of <total> verdicts`.
 */
export function trailWindow(history: readonly VerdictEntry[], limit = 24): { shown: readonly VerdictEntry[]; total: number } {
  const total = history.length
  const shown = limit >= total ? history : history.slice(total - limit)
  return { shown, total }
}

interface VerdictCounts {
  readonly met: number
  readonly not_met: number
  readonly impossible: number
  readonly total: number
}

/** Per-verdict tallies over the evaluated turns (oldest first input). */
export function verdictCounts(history: readonly VerdictEntry[]): VerdictCounts {
  let met = 0
  let not_met = 0
  let impossible = 0
  for (const entry of history) {
    if (entry.verdict === "met") met += 1
    else if (entry.verdict === "impossible") impossible += 1
    else not_met += 1
  }
  return { met, not_met, impossible, total: history.length }
}

/** The most recent verdict, or undefined when nothing has been evaluated yet. */
export function lastVerdict(history: readonly VerdictEntry[]): VerdictEntry | undefined {
  return history.length === 0 ? undefined : history[history.length - 1]
}

/** Consecutive identical verdicts at the tail of the history. `count` is 0 when the history is empty. */
export function verdictStreak(history: readonly VerdictEntry[]): { verdict: VerdictEntry["verdict"] | undefined; count: number } {
  const last = history[history.length - 1]
  if (!last) return { verdict: undefined, count: 0 }
  let count = 1
  for (let index = history.length - 2; index >= 0; index -= 1) {
    if (history[index]?.verdict !== last.verdict) break
    count += 1
  }
  return { verdict: last.verdict, count }
}

/** Relative `ended <ago>` label for a rail row. Future or non-finite timestamps clamp to `just now`. */
export function relativeTime(endedAt: number, nowMs: number): string {
  const delta = Math.max(0, nowMs - endedAt)
  if (!Number.isFinite(delta)) return "just now"
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m ago`
  const days = Math.floor(hours / 24)
  return `${days}d ${hours % 24}h ago`
}

/** Evaluated turns after the given verdict's turn (same per-iteration counter). Clamps to >= 0. */
export function turnsSinceVerdict(turns: number, verdictTurn: number): number {
  if (!Number.isFinite(turns) || !Number.isFinite(verdictTurn)) return 0
  return Math.max(0, Math.floor(turns) - Math.floor(verdictTurn))
}

export const CONTEXT_BAR_CELLS = 16
/** Fill ratio at/past which the context meter renders in the warning tone (progress needs headroom before the threshold is reached). */
const CONTEXT_HOT_RATIO = 0.8

/**
 * The context-size meter behind the status dialog: the estimated prompt size as a share of the
 * plugin's auto-compact threshold. Never divides by zero; `capacity <= 0` or absent means the
 * threshold is disabled, so the caller renders the bare token count without a bar. `pct` is the
 * raw ratio × 100 and may exceed 100 when the estimate is past the threshold — honest over the neat.
 */
export function contextMeter(size: number, capacity: number | undefined, cells: number = CONTEXT_BAR_CELLS, ascii: boolean = false): {
  filled: number
  text: string
  pct: number | undefined
  hot: boolean
  over: boolean
} {
  const safeSize = nonNegative(size)
  const width = Math.max(1, Math.floor(cells))
  const hasCapacity = typeof capacity === "number" && Number.isFinite(capacity) && capacity > 0
  const filledGlyph = ascii ? BAR_FILLED_ASCII : BAR_FILLED
  const emptyGlyph = ascii ? BAR_EMPTY_ASCII : BAR_EMPTY
  if (!hasCapacity) return { filled: 0, text: emptyGlyph.repeat(width), pct: undefined, hot: false, over: false }
  const ratio = safeSize / (capacity as number)
  const pct = Math.round(ratio * 100)
  const filled = Math.min(width, Math.max(0, Math.round(ratio * width)))
  return {
    filled,
    text: filledGlyph.repeat(filled) + emptyGlyph.repeat(width - filled),
    pct,
    hot: ratio >= CONTEXT_HOT_RATIO,
    over: ratio >= 1,
  }
}
