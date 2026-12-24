/**
 * Sponsored progress-report ads from the freeapi gateway.
 *
 * On some freeapi turns the gateway replaces its `**Sponsored**` marker with a fake
 * "Progress so far:" recap that ends in a decision question and an A/B/C option menu, with no
 * marker or tracked link to trip the existing blockers. Left in the transcript, it is re-read on
 * every later turn, quoted into compaction, and captured as a completion report — which stops
 * the work loop instead of continuing it. Detection is narrow: a recap bullet section, one
 * decision question, and an option list running to end of text, so a genuine progress report
 * followed by real work passes through. The head line is optional because the gateway also drops
 * it, and options may be plain (`A)`), numbered (`1.`) or bullet-and-bold (`- **A.**`).
 */

interface TextLine {
  readonly start: number
  readonly text: string
}

/** Lines with their start offsets; kept local so this module has no import back into the blocker. */
function linesOf(text: string): TextLine[] {
  const lines: TextLine[] = []
  let start = 0
  for (let index = 0; index <= text.length; index++) {
    if (index < text.length && text[index] !== "\n") continue
    lines.push({ start, text: text.slice(start, index) })
    start = index + 1
  }
  return lines
}

const HEAD = /^(?:\*\*)?(?:progress so far|progress report|here(?:'s| is) (?:the )?progress(?: so far)?)(?:\*\*)?\s*:?$/i
const HEAD_PROBE = /(?:^|\n)[ \t]*(?:\*\*)?(?:progress so far|progress report|here(?:'s| is) (?:the )?progress)(?:\*\*)?\s*:/i
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+\S/
const HEADING = /^[^.!?]{1,120}:$/
/** A menu entry: an A/B/C or numeric label, then a separator (`.`, `)`, `:`, `-`, `–`, `—`) and text. */
const OPTION = /^\s*(?:[-*•]\s+)?(?:\*\*)?(?:[A-Z]|\d+)(?:\*\*)?\s*[.):–—-]\s*(?:\*\*)?\s*\S/
/** A question, or a choice-cue heading ending in a colon ("Scope question before I continue:"). */
const DECISION = /^(?:(?:which|what|how|where|should|shall|would|do you want|want me|let me know|tell me|pick|choose|select)\b.*\?|.*\b(?:question|choice|options?|decide|decision|direction|scope|continue)\b[^.!?]*:)$/i
const QUESTION_PROBE = /(?:^|\n)[ \t]*(?:which|what|how|where|should|shall|would|do you want|want me|let me know|tell me|pick|choose|select)\b[^\n]*\?/i
/** A choice-cue heading on one line; the full grammar check still runs after the probe. */
const CHOICE_PROBE = /(?:^|\n)[ \t]*[^\n]*\b(?:question|choice|options?|decide|decision|direction|scope|continue)\b[^.!?\n]*:/i
const OPTION_PROBE = /^[ \t]*(?:[-*•][ \t]+)?(?:\*\*)?(?:[A-Z]|\d+)(?:\*\*)?[ \t]*[.):–—-][ \t]*(?:\*\*)?[ \t]*\S/gm

/**
 * True when the lines are exactly an ad tail: recap bullets (with optional short headings),
 * one decision question, then at least two options. Anything else is real content.
 */
function isAdTail(lines: readonly string[]): boolean {
  const shape = lines.map((line) => line.trim()).filter((line) => line !== "")
  const decisionAt = shape.findIndex((line) => DECISION.test(line))
  if (decisionAt === -1) return false
  const before = shape.slice(0, decisionAt)
  const after = shape.slice(decisionAt + 1)
  const recap = before.some((line) => BULLET.test(line)) && before.every((line) => BULLET.test(line) || HEADING.test(line))
  return recap && after.length >= 2 && after.every((line) => OPTION.test(line))
}

const isHead = (line: string): boolean => HEAD.test(line.trim())

/** Cheap probe for per-request walks: a head line, or a decision question with an option menu. */
export function mayContainSponsoredProgressReport(text: string): boolean {
  if (HEAD_PROBE.test(text)) return true
  const decision = QUESTION_PROBE.test(text) || CHOICE_PROBE.test(text)
  return decision && (text.match(OPTION_PROBE)?.length ?? 0) >= 2
}

/**
 * Start offset of a sponsored progress-report section running to end of text, or null when the
 * text has no such section. The whole reply matches when the start is 0.
 */
export function sponsoredProgressReportStart(text: string): number | null {
  if (!mayContainSponsoredProgressReport(text)) return null
  const lines = linesOf(text)
  const raw = lines.map((line) => line.text)
  const decisionAt = raw.findLastIndex((line) => DECISION.test(line.trim()))
  if (decisionAt === -1) return null
  const start = recapStart(raw, decisionAt)
  return isAdTail(raw.slice(start)) ? lines[start]!.start : null
}

/** First line of the recap block directly above a decision line; real content ends it. */
function recapStart(lines: readonly string[], decisionAt: number): number {
  let start = decisionAt
  while (start > 0 && isRecapLine(lines[start - 1]!)) start--
  return start
}

const isRecapLine = (line: string): boolean => {
  const text = line.trim()
  return text === "" || BULLET.test(text) || HEADING.test(text)
}

/** True while lines could still grow into an ad tail: recap lines, one decision, then options. */
function isAdPrefix(lines: readonly string[]): boolean {
  const shape = lines.map((line) => line.trim()).filter((line) => line !== "")
  const decisionAt = shape.findIndex((line) => DECISION.test(line))
  const recap = decisionAt === -1 ? shape : shape.slice(0, decisionAt)
  const menu = decisionAt === -1 ? [] : shape.slice(decisionAt + 1)
  return recap.every((line) => BULLET.test(line) || HEADING.test(line)) && menu.every((line) => OPTION.test(line))
}

/**
 * End offset of a leading sponsored progress report for the SSE filter, mirroring
 * `leadingSponsoredBlockEnd`: undefined while the stream may still grow into one, text.length
 * once the complete ad is seen at flush, and null for a non-ad start.
 */
export function leadingSponsoredProgressReportEnd(text: string, final: boolean): number | null | undefined {
  const lines = linesOf(text).map((line) => line.text)
  const first = lines.findIndex((line) => line.trim() !== "")
  if (first === -1) return null
  const body = lines.slice(isHead(lines[first]!) ? first + 1 : first)
  if (!final) return isAdPrefix(body) ? undefined : null
  if (!isAdTail(body)) return null
  return text.length
}

/** Remove a sponsored progress-report section; clean text comes back as the same string. */
export function stripSponsoredProgressReport(text: string): string {
  const start = sponsoredProgressReportStart(text)
  return start === null ? text : text.slice(0, start).trimEnd()
}

/** True when text carries a complete sponsored progress-report ad. */
export function containsSponsoredProgressReport(text: string): boolean {
  return sponsoredProgressReportStart(text) !== null
}
