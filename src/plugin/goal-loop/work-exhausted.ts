/**
 * Exhausted-hunt continuation: an empty cycle used to idle a minute although the belt still has
 * checks to run. Recognize the empty report; a claim resets the streak, a full belt earns a rest.
 */
const CANONICAL_LINE = /\bexhausted\s*[:—-]\s*1\s+short\s+line\b/i
const EXHAUSTED_WORD = /\bexhausted\b/i
const NOTHING_TO_CLAIM = /\b(?:nothing\s+(?:evidenced\s+|safe\s+)?to\s+fix|no\s+lease\s+claimed)\b/i
/** The recap's own phrasing for an empty report ("nothing safe left → 1 short line, hash+why"). */
const NOTHING_SAFE = /\bnothing\s+safe\b/i

/** True when a succeeded cycle's report says the hunt found nothing and claimed no lease. */
export function isExhaustedWorkReport(text: string | undefined): boolean {
  return typeof text === "string" && (CANONICAL_LINE.test(text) || NOTHING_SAFE.test(text) || (EXHAUSTED_WORD.test(text) && NOTHING_TO_CLAIM.test(text)))
}

/**
 * Whether the report just seen owes an immediate next-belt wake. `streak` counts the exhausted
 * reports including this one, so a full pass is `beltLength` reports; the next one waits a minute.
 */
export function exhaustedWakeDue(streak: number, beltLength: number): boolean {
  return beltLength > 1 && streak > 0 && streak <= beltLength
}
