/**
 * UTF-16 boundary helpers for bounded text.
 *
 * Every string cap here is a code-unit budget, and a raw `slice` at an arbitrary index can
 * split an astral character (emoji, CJK extension, ...) in half, leaking a lone surrogate
 * into text that is later stored, judged or painted. These helpers move the cut to the
 * nearest clean boundary without growing the budget. `src/core/foundation/text-boundary.ts`
 * is the app-side home; packages are separate entry points, so the harness carries its own.
 */

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff

/** A finite, floored index inside [0, max]; a corrupt budget falls back instead of propagating NaN. */
const clampIndex = (value: number, max: number, fallback: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(max, Math.floor(value))) : fallback

/** Largest code-unit index <= `cut` that does not end on a high surrogate (never half a pair). */
export function safeCutIndex(text: string, cut: number): number {
  const at = clampIndex(cut, text.length, 0)
  if (at <= 0) return 0
  return isHighSurrogate(text.charCodeAt(at - 1)) ? at - 1 : at
}

/** First `max` code units without ending on an orphan high surrogate. */
export const safeHead = (text: string, max: number): string => text.slice(0, safeCutIndex(text, max))

/** Last `max` code units without starting on an orphan low surrogate. */
export function safeTail(text: string, max: number): string {
  if (text.length <= max) return text
  const start = clampIndex(text.length - max, text.length, text.length)
  return text.slice(start + (isLowSurrogate(text.charCodeAt(start)) ? 1 : 0))
}
