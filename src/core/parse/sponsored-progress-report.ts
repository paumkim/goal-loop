/**
 * Sponsored progress-report ads from the freeapi gateway.
 *
 * On some freeapi turns the gateway replaces its `**Sponsored**` marker with a fake
 * "Progress so far:" recap that ends in a decision question and an A/B/C option menu, with no
 * marker or tracked link to trip the existing blockers. Left in the transcript, it is re-read on
 * every later turn, quoted into compaction, and captured as a completion report — which stops
 * the work loop instead of continuing it. Detection is narrow: a progress-report head, a recap
 * bullet section, a decision question, and an option list running to end of text, so a genuine
 * progress report followed by real work passes through.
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
const OPTION = /^\s*(?:[A-Z][.)]|\d+[.)])\s+\S/
const DECISION = /^(?:which|what|how|should|would|do you want|want me|let me know|tell me|pick|choose|select)\b.*\?$/i

/**
 * True when the lines after a head are exactly an ad tail: recap bullets (with optional short
 * headings), one decision question, then at least two options. Anything else is real content.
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

/** Cheap probe for per-request walks: true only when a progress-report head appears. */
export function mayContainSponsoredProgressReport(text: string): boolean {
  return text.length > 0 && HEAD_PROBE.test(text)
}

/**
 * Start offset of a sponsored progress-report section running to end of text, or null when the
 * text has no such section. The whole reply matches when the start is 0.
 */
export function sponsoredProgressReportStart(text: string): number | null {
  if (!mayContainSponsoredProgressReport(text)) return null
  const lines = linesOf(text)
  const tail = lines.map((line) => line.text)
  for (let index = 0; index < lines.length; index++) {
    if (isHead(lines[index]!.text) && isAdTail(tail.slice(index + 1))) return lines[index]!.start
  }
  return null
}

/**
 * End offset of a leading sponsored progress report for the SSE filter, mirroring
 * `leadingSponsoredBlockEnd`: undefined while the stream may still grow into one, text.length
 * once the complete ad is seen at flush, and null for a non-ad start.
 */
export function leadingSponsoredProgressReportEnd(text: string, final: boolean): number | null | undefined {
  const lines = linesOf(text).map((line) => line.text)
  const first = lines.find((line) => line.trim() !== "")
  if (first === undefined || !isHead(first)) return null
  if (!final) return undefined
  return isAdTail(lines.slice(lines.indexOf(first) + 1)) ? text.length : null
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
