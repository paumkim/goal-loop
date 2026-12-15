/**
 * UTF-16 boundary helpers for bounded text.
 *
 * Every string cap in this repo is a code-unit budget, and a raw `slice` at an arbitrary
 * index can split an astral character (emoji, CJK extension, ...) in half, leaking a lone
 * surrogate into text that is later stored, hashed, judged or painted. These helpers move
 * the cut to the nearest clean boundary without growing the budget.
 */

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/** A finite, floored index inside [0, max]; a corrupt budget falls back instead of propagating NaN. */
const clampIndex = (value: number, max: number, fallback: number) =>
  Number.isFinite(value) ? Math.max(0, Math.min(max, Math.floor(value))) : fallback

/**
 * Largest code-unit index <= `cut` that does not end on a high surrogate.
 *
 * A slice ending between the two halves of a surrogate pair emits half an astral character;
 * backing off one unit excludes the pair whole. Already-malformed input (a lone high half)
 * is also trimmed so the result never ends on one.
 */
export function safeCutIndex(text: string, cut: number): number {
  const at = clampIndex(cut, text.length, 0)
  if (at <= 0) return 0
  return isHighSurrogate(text.charCodeAt(at - 1)) ? at - 1 : at
}

/**
 * Smallest code-unit index >= `start` that does not start on a low surrogate.
 *
 * A slice starting between the two halves of a surrogate pair emits the orphan low half;
 * advancing one unit drops it. Already-malformed input (a lone low half) is skipped too.
 */
export function safeStartIndex(text: string, start: number): number {
  const at = clampIndex(start, text.length, text.length)
  if (at >= text.length) return text.length
  return isLowSurrogate(text.charCodeAt(at)) ? at + 1 : at
}
/** Keep the last `max` code units of `text` without starting on an orphan low surrogate. */
export const safeTail = (text: string, max: number): string => (text.length <= max ? text : text.slice(safeStartIndex(text, text.length - max)))
