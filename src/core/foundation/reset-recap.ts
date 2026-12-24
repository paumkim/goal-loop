/**
 * The one home for the handoff-recap bound: `/reset-context` and the `goal_reset_context` tool
 * (`src/plugin/commands/reset-context.ts`, `src/plugin/hooks/tools.ts`) must refuse the same
 * recap at the same size. Both surfaces used to carry private copies that could drift.
 */
export const RECAP_MAX_LINES = 10
export const RECAP_MAX_CHARS = 900

/** What a measured recap compared against the bound: code-point count, like the condition-length gate. */
export interface RecapMeasurement {
  readonly lines: number
  readonly chars: number
}

/** Measure a recap the way the bound counts it: newline-separated lines, code points (surrogate pairs count once). */
export function measureRecap(recap: string): RecapMeasurement {
  return { lines: recap.split("\n").length, chars: [...recap].length }
}

/** True when a measured recap is inside both bounds. */
export function recapWithinBounds(measurement: RecapMeasurement): boolean {
  return measurement.lines <= RECAP_MAX_LINES && measurement.chars <= RECAP_MAX_CHARS
}

/** The refusal text both surfaces print, naming the measured size and the bound. */
export function recapTooLongMessage(subject: string, measurement: RecapMeasurement): string {
  return `${subject} recap is too long: ${measurement.lines} lines / ${measurement.chars} chars; limit is ${RECAP_MAX_LINES} lines / ${RECAP_MAX_CHARS} chars.`
}

/**
 * Clamp a generated recap to the bound: the first `RECAP_MAX_LINES` lines, then the first
 * `RECAP_MAX_CHARS` code points (so a surrogate pair is never split). The interactive surfaces
 * refuse an over-long recap and let the author shorten it; the work-loop wake has no author, so
 * it clamps instead of handing the host an over-bound checkpoint as the session's only carried
 * context.
 */
export const clampRecap = (recap: string): string =>
  [...recap.split("\n").slice(0, RECAP_MAX_LINES).join("\n")].slice(0, RECAP_MAX_CHARS).join("")
