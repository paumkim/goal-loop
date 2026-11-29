import stringWidth from "string-width"
import { COMPACT_MISS_CAP } from "./types.ts"
import type { GoalRecord, GoalStatus, UsageSnapshot } from "./types.ts"

/** Bounded-memo ceiling for the pure text folds below: long sessions must not grow caches without limit; an evicted entry simply recomputes. */
const TEXT_MEMO_LIMIT = 4096

/**
 * Bounded single-argument memo for pure text transforms. One home for the hit path and the eviction
 * policy shared by the normalize helpers in failure-signature and outcome-telemetry: a hit is one map
 * lookup, a miss runs the pure function once, and the cache stops growing at `limit`. A miss after the
 * cap recomputes, which is safe because the transform is pure — no output changes. `size()`/`clear()`
 * expose the cache so a caller can pin the exact key it memoizes on without changing the hit path.
 */
export type BoundedMemo<A, R> = ((arg: A) => R) & {
  /** Entries currently retained — cheap introspection so cache-key contracts are testable. */
  size(): number
  /** Drop every entry (tests, or explicit invalidation when a pure transform's inputs change). */
  clear(): void
}

export function memoizeBounded<A, R>(fn: (arg: A) => R, limit: number): BoundedMemo<A, R> {
  // Wrap the value so a cached `undefined` is distinguishable from a miss with a single lookup.
  const cache = new Map<A, { readonly value: R }>()
  const memo = ((arg: A): R => {
    const hit = cache.get(arg)
    if (hit !== undefined) return hit.value
    const result = fn(arg)
    if (cache.size < limit) cache.set(arg, { value: result })
    return result
  }) as BoundedMemo<A, R>
  memo.size = () => cache.size
  memo.clear = () => { cache.clear() }
  return memo
}

/**
 * One home for the "finite or zero, never negative" clamp used by the chrome renderers. A non-finite
 * clock, count or size paints nothing; a negative one paints nothing; a valid one passes through.
 */
export const nonNegative = (n: number): number => (Number.isFinite(n) ? Math.max(0, n) : 0)

/**
 * Canonical condition/reason fold: lowercase, collapse every run of non-alphanumerics to one space
 * (Unicode letters and numbers kept), trim. One home for the controller's anti-repeat ledger and
 * failure-signature's signature keys, so the two implementations cannot drift. Memoized because the
 * same conditions and reasons recur across ledger scans and signature checks within a session; the
 * bound keeps the cache finite and a miss after the cap simply recomputes the pure fold.
 *
 * A previous variant in failure-signature chained `.replace(/\s+/g, " ")` after the trim. That was a
 * no-op: the first replace already collapses every non-alphanumeric run (including whitespace) to a
 * single space, so no `\s+` remains. A 100000-string fuzz confirmed byte-identical output.
 */
export const normalizeConditionText = memoizeBounded(
  (value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(),
  TEXT_MEMO_LIMIT,
)

/**
 * Memoized terminal-cell width. `stringWidth` strips ANSI and runs an Intl.Segmenter pass on every
 * call; the TUI asks for the width of the same labels, prefixes and graphemes many times per frame.
 * Cache hits are pure lookups. Bounded so a long session cannot grow the map without limit; an
 * evicted string is simply recomputed, which yields the same number.
 */
export const cellWidth = memoizeBounded((text: string): number => stringWidth(text), TEXT_MEMO_LIMIT)

/** Grapheme clusters, so a truncation boundary never splits an emoji, a flag or a combining sequence. */
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" })

/**
 * Drop unpaired UTF-16 surrogates. Model/host text can carry a lone half of an astral pair (an upstream
 * cut); both truncate and elide promise never to emit one. Sanitizing once at the source keeps every
 * width/segment calculation on well-formed text — a lone surrogate's width inside a concatenated
 * cluster differs from its per-grapheme sum, which let a malformed string paint one cell wider than
 * truncate's cap. A string with no surrogate code unit is returned as-is (no copy, no scan cost beyond
 * the single quick pass); ordinary text is byte-identical.
 */
export function stripLoneSurrogates(text: string): string {
  let first = -1
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdfff) { first = i; break }
  }
  if (first === -1) return text
  let out = text.slice(0, first)
  for (let i = first; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) { out += text[i]! + text[i + 1]!; i++ }
      continue // lone high surrogate — drop
    }
    if (code >= 0xdc00 && code <= 0xdfff) continue // lone low surrogate — drop
    out += text[i]!
  }
  return out
}

/**
 * Rows a `wrapMode="word"` cell needs to paint `text` at `width` terminal cells. Greedy word wrap on
 * single spaces (the card's remediation grammar), width measured with stringWidth, never mid-word.
 * A word longer than the line hard-breaks across as many rows as it needs. An empty string paints one
 * line. Matches the card's `flexGrow` cell, which wraps at spaces and hard-breaks what cannot fit.
 */
export function wrapLines(text: string, width: number): number {
  const max = Math.max(1, Math.floor(width))
  let lines = 1
  let used = 0
  for (const word of text.split(" ")) {
    if (word === "") continue
    const w = cellWidth(word)
    const sep = used === 0 ? 0 : 1
    if (used > 0 && used + sep + w > max) {
      lines += 1
      used = 0
    }
    if (w > max) {
      const extra = Math.floor((w - 1) / max)
      lines += extra
      used = w % max === 0 ? max : w % max
    } else {
      used += (used === 0 ? 0 : 1) + w
    }
  }
  return lines
}

/**
 * Strips terminal control sequences (OSC, CSI, two-char Fe, lone C0/DEL) from subprocess output so a
 * persisted tail paints as plain text, never as raw escapes or mojibake, and normalizes CR to LF.
 * Tabs and newlines survive. Applied at the engine boundary (the verifier returns raw subprocess
 * output) before anything is stored on the record.
 */
/**
 * Exact fast-path guard for the bytes the chain below actually acts on: OSC/CSI/Fe use ESC (0x1B),
 * lone C0 bytes and DEL are stripped, and CR is normalized. Tab (0x09) and LF (0x0A) are preserved
 * by the chain, so ordinary multiline subprocess output has none of these bytes and skips all five
 * regex passes and their string allocations. Dirty text pays one extra scan and is unchanged.
 */
const ACTIONABLE_BYTE = /[\u0000-\u0008\u000b-\u001f\u007f]/

export function stripControls(text: string): string {
  if (!ACTIONABLE_BYTE.test(text)) return text
  return text
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "") // OSC ... BEL/ST
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "") // CSI ... final byte
    .replace(/\u001b[@-Z\\-_]/g, "") // two-char Fe sequences
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "") // lone C0 and DEL
    .replace(/\r\n?/g, "\n")
}

export const GOAL_GLYPH = "\u25CE"
/** ASCII demotion for dumb terminals (NO_COLOR / TERM=dumb): the goal marker becomes a plain asterisk. */
const GOAL_GLYPH_ASCII = "*"
/** The goal marker for the current surface — demoted under reduced color, never a broken glyph. */
export const goalGlyph = (ascii: boolean = false): string => (ascii ? GOAL_GLYPH_ASCII : GOAL_GLYPH)

export function formatDuration(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`
  return `${s}s`
}

/**
 * The one-line story of a finished goal: turns, wall time, and — for loops — completed iterations.
 * Used by the outcome toast so every user reads the shape of what happened without opening the dialog.
 */
export const outcomeStory = (input: { turns: number; elapsedMs: number; iterations?: number }): string => {
  const turns = `${Math.max(0, input.turns)} turn${input.turns === 1 ? "" : "s"}`
  const elapsed = formatDuration(input.elapsedMs)
  const iterations =
    typeof input.iterations === "number" && input.iterations > 0
      ? ` · ${input.iterations} iteration${input.iterations === 1 ? "" : "s"}`
      : ""
  return `${turns} · ${elapsed}${iterations}`
}

/** Minute-resolution duration for always-on indicators, so they re-render rarely. */
export function formatDurationCoarse(ms: number): string {
  // Clamp through `nonNegative` (finite or zero) like every other duration renderer: a non-finite clock
  // would otherwise paint garbage ("NaNhNaNm"/"InfinityhNaNm") in always-on chrome. Finite inputs are
  // unaffected — the clamp is the same Math.max(0, ms) as before.
  const minutes = Math.floor(nonNegative(ms) / 60_000)
  if (minutes < 1) return "<1m"
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`
}

export function formatTokens(n: number): string {
  // A corrupt/unavailable token metric must never paint "NaNM" or "InfinityM" in chrome. Callers in
  // dossier/attestation already guard finite before calling; the TUI call sites pass raw snapshot
  // values. Guard once here so every surface agrees. Finite inputs are byte-identical.
  if (!Number.isFinite(n)) return "0"
  if (n < 1_000) return String(Math.round(n))
  // Round-then-compare at the unit boundary: a value whose rounded k-form reaches 1000k renders as M instead.
  const k = (n / 1_000).toFixed(n < 10_000 ? 1 : 0)
  if (n < 1_000_000 && Number(k) < 1_000) return `${k}k`
  return `${(n / 1_000_000).toFixed(2)}M`
}

export function formatCost(usd: number): string {
  // Same honesty rule as the token formatter and the finite guards at the dossier/attestation call
  // sites: a non-finite cost is an unavailable measurement, not "$NaN"/"$Infinity". Finite inputs,
  // including negatives ($0), are unchanged.
  if (!Number.isFinite(usd)) return "$0"
  if (usd <= 0) return "$0"
  return usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`
}

export function diffUsage(current: UsageSnapshot, baseline: UsageSnapshot): UsageSnapshot {
  // Host usage reaches this delta via toUsage(), which fills only *missing* fields with 0 — a
  // non-finite reading would otherwise become a NaN delta in the record and the spend ledger.
  // Finite inputs are byte-identical to the old clamp.
  const d = (a: number, b: number) => (Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, a - b) : 0)
  return {
    cost: d(current.cost, baseline.cost),
    input: d(current.input, baseline.input),
    output: d(current.output, baseline.output),
    reasoning: d(current.reasoning, baseline.reasoning),
    cacheRead: d(current.cacheRead, baseline.cacheRead),
    cacheWrite: d(current.cacheWrite, baseline.cacheWrite),
  }
}

/**
 * The spend line. With `maxWidth` (terminal cells), a degradation ladder applies when the content
 * does not fit: the least decision-relevant segment drops first — cached, then out, then in — and
 * the cost is the anchor, always kept whole and never clipped mid-figure. With no `maxWidth` the
 * full line renders (the dialog's modal has room). An absent cost simply drops from the anchor.
 */
export function formatSpend(spend: UsageSnapshot, maxWidth: number = Number.POSITIVE_INFINITY): string {
  const cost = spend.cost > 0 ? formatCost(spend.cost) : undefined
  const parts = [`${formatTokens(spend.input + spend.cacheRead + spend.cacheWrite)} in`, `${formatTokens(spend.output + spend.reasoning)} out`]
  if (spend.cacheRead > 0) parts.push(`${formatTokens(spend.cacheRead)} cached`)
  const join = (tokens: string[]) => [...tokens, ...(cost ? [cost] : [])].join(" \u00B7 ")
  // The default width is unbounded, so the degradation loop below can never fire. Skip both the
  // cellWidth measurement and the extra array/string allocation on that common path.
  if (maxWidth === Number.POSITIVE_INFINITY) return join(parts)
  let tokens = parts
  let out = join(tokens)
  while (tokens.length > 0 && cellWidth(out) > maxWidth) {
    tokens = tokens.slice(0, -1)
    out = join(tokens)
  }
  if (tokens.length === 0) return cost ?? parts[0] ?? ""
  return out
}

const STATUS_LABEL: Record<GoalStatus, string> = {
  active: "active",
  paused: "paused",
  achieved: "achieved",
  impossible: "judged impossible",
  cleared: "cleared",
  failed: "failed after an unrecoverable error",
}

export const statusLabel = (status: GoalStatus) => STATUS_LABEL[status]

function elapsed(record: GoalRecord, now: number) {
  return (record.endedAt ?? now) - record.startedAt
}

/** Multi-line report used by `/goal` with no arguments. */
export function formatStatus(record: GoalRecord, now: number, spend: UsageSnapshot | undefined, defaultMaxLoops?: number): string {
  const lines = [
    `Goal ${statusLabel(record.status)}: ${record.condition}`,
    `${record.endedAt ? "Ran" : "Running"} for ${formatDuration(elapsed(record, now))}${record.turns > 0 ? ` \u00B7 ${record.turns} turn${record.turns === 1 ? "" : "s"} evaluated` : ""}`,
  ]
  if (spend) lines.push(`Spend: ${formatSpend(spend)}`)
  if (record.loopEnabled) {
    const iteration = record.loopIteration ?? 1
    const max = record.loopMaxLoops ?? defaultMaxLoops ?? "?"
    lines.push(`Loop: iteration="${iteration}" max="${max}" · objective: ${record.loopObjective ?? record.condition}`)
    const pending = record.loopCompact
    if (pending) {
      if (pending.landedAt) lines.push(`Loop compact: landed ${formatDuration(now - pending.landedAt)} ago`)
      else lines.push(`Loop compact: pending ${formatDuration(now - pending.requestedAt)} (miss ${pending.misses}/${COMPACT_MISS_CAP})`)
    }
    for (const entry of record.loopHistory ?? [])
      lines.push(`  v${entry.version} · met · ${entry.turns} turn${entry.turns === 1 ? "" : "s"} · ${truncate(entry.summary, 140)}`)
  }
  if (record.reason) lines.push(`${record.status === "active" ? "Evaluator" : "Reason"}: ${record.reason}`)
  return lines.join("\n")
}

/**
 * Hard-cap a one-line fragment at `max` terminal cells, appending `…` (or the caller's
 * `ellipsis`, e.g. `...` on a reduced-color surface) when anything was cut.
 * Width-aware (unlike a code-unit slice): a CJK cell costs 2, an emoji 2, a combining mark 0,
 * and the boundary always falls between graphemes — the output never carries a lone surrogate
 * or half a ZWJ sequence, and never renders wider than `max` cells. When even the ellipsis is
 * wider than `max`, whole graphemes of the ellipsis are emitted up to `max` — the width
 * contract wins over showing an ellipsis.
 */
/**
 * `truncate` is pure, but it runs an Intl.Segmenter grapheme pass plus several cellWidth lookups on
 * every call. The TUI renders the same dossier/card lines on every frame, so those results repeat.
 * A bounded memo keyed by the full (max, ellipsis, text) tuple turns a hit into one lookup. The
 * JSON.stringify key is collision-free even when the text or ellipsis contains separators.
 */
const TRUNCATE_CACHE_LIMIT = 4096
// Nested maps keyed by (max, ellipsis, text) avoid JSON.stringify-ing the full text on every hit.
// A string key's hash is cached by the engine, so repeated lookups of long dossier lines are pure
// map walks; the bound is tracked separately to preserve the original cache cap.
const truncateCache = new Map<number, Map<string, Map<string, string>>>()
let truncateCacheEntries = 0
export function truncate(text: string, max: number, ellipsis: string = "\u2026"): string {
  if (max <= 0) return ""
  const hit = truncateCache.get(max)?.get(ellipsis)?.get(text)
  if (hit !== undefined) return hit
  const result = truncateUncached(text, max, ellipsis)
  if (truncateCacheEntries < TRUNCATE_CACHE_LIMIT) {
    let byEllipsis = truncateCache.get(max)
    if (!byEllipsis) { byEllipsis = new Map(); truncateCache.set(max, byEllipsis) }
    let byText = byEllipsis.get(ellipsis)
    if (!byText) { byText = new Map(); byEllipsis.set(ellipsis, byText) }
    byText.set(text, result)
    truncateCacheEntries++
  }
  return result
}

/** The raw computation; kept separate so `truncate` is a thin cache lookup around it. */
function truncateUncached(text: string, max: number, ellipsis: string = "\u2026"): string {
  if (max <= 0) return ""
  const flat = stripLoneSurrogates(text).replace(/\s+/g, " ").trim()
  if (cellWidth(flat) <= max) return flat
  const ellipsisWidth = cellWidth(ellipsis)
  if (ellipsisWidth >= max) {
    let fitted = ""
    let used = 0
    for (const { segment } of segmenter.segment(ellipsis)) {
      const w = cellWidth(segment)
      if (used + w > max) break
      fitted += segment
      used += w
    }
    return fitted
  }
  const budget = max - ellipsisWidth // reserve exactly the cells the ellipsis paints
  let out = ""
  let used = 0
  for (const { segment } of segmenter.segment(flat)) {
    const w = cellWidth(segment)
    if (used + w > budget) break
    out += segment
    used += w
  }
  // Never leave a dangling space before the ellipsis.
  return `${out.replace(/\s+$/, "")}${ellipsis}`
}

/**
 * Hard character cap for text that feeds an LLM verbatim — the loop summary that rides the
 * re-arm boundary into the next planner call (and, truncated the same way, into the armed
 * kickoff). Unlike {@link truncate} this preserves the leading text byte-for-byte: no
 * whitespace flattening, no cell math — the summary's lines are payload, not paint.
 *
 * Guarantees at `maxChars`:
 * - input at or under `maxChars` code units is returned unchanged (identity, not a copy);
 * - the output is at most `maxChars` code units and ends with the elision marker "…" (U+2026);
 * - when a whitespace run exists within the cut window the cut lands on that whitespace, so
 *   the last kept token is whole — never the mid-word raw cut the planner demonstrably read;
 * - the boundary never splits a UTF-16 surrogate pair, so no lone surrogate ever leaks;
 * - the marker is the only added character; no ellipsis is added when nothing was cut.
 *
 * A zero/negative budget returns "" — never a bare marker.
 */
export function elideAtWordBoundary(text: string, maxChars: number): string {
  if (maxChars <= 0) return ""
  // Sanitize before measuring/cutting: a lone surrogate in the input would otherwise be emitted as a
  // half character and a cut beside it could leave a different orphan. Well-formed text is unchanged.
  const clean = stripLoneSurrogates(text)
  if (clean.length <= maxChars) return clean
  const budget = maxChars - 1 // reserve one code unit for the elision marker "…"
  if (budget <= 0) return "…"
  // Prefer the last whitespace at or before `budget` within the trailing quarter of the
  // window: a cut near the front of a long line would drop more payload than it saves.
  let cut = -1
  for (let i = budget; i >= Math.max(0, budget - Math.floor(budget / 4)); i--) {
    const code = clean.charCodeAt(i)
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      cut = i
      break
    }
  }
  if (cut !== -1) return `${clean.slice(0, cut).replace(/\s+$/, "")}…`
  // No whitespace in the window: cut at the budget, backing off a high surrogate so the
  // pair stays whole (a low surrogate at the boundary is the split half — skip it too).
  let end = budget
  const before = clean.charCodeAt(end - 1)
  if (before >= 0xd800 && before <= 0xdbff) end -= 1
  return `${clean.slice(0, end)}…`
}
