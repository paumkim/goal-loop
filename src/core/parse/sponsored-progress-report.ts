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
 *
 * The gateway also chains several ad shapes in one turn (a recap menu, a "Sponsored Suggestion"
 * block, a "your call" offer, a leaked DSML tool call, the model's narration of the injected
 * pause), so the stripper removes the whole junk suffix: every line from the first ad line to
 * the end must be an ad line, and the suffix must carry a hard anchor
 * (sponsor marker, leaked tool call, offer, or a decision with recap
 * above and menu below). Genuine prose after the ad ends the suffix and nothing is removed.
 * A leaked DSML tool call is a block, not a line shape: the tool arguments inside it are plain
 * text, so every line from an opening tag to the outer closing tag counts as junk.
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
/** A sponsor marker, not the bare word: real prose may mention "sponsored" without being an ad. */
const SPONSORED_LINE = /^(?:\*\*)?sponsored(?:\*\*)?\b|\[sponsored\]|sponsored suggestion|sponsored by\b/i
/** A leaked tool-call markup line (DeepSeek's DSML): it always starts with a tag, unlike prose that mentions DSML. */
const DSML_LINE = /^<.*DSML/i
/** The outer closing tag of a leaked DSML block: markup with a slash and the `calls` name. */
const isDsmlClose = (line: string): boolean => DSML_LINE.test(line.trim()) && line.includes("/") && /\bcalls\b/i.test(line)
const isDsmlMarkup = (line: string): boolean => DSML_LINE.test(line.trim())
/** An offer to choose, with the choice inline instead of a menu ("your call: ...", "reply with your decision"). */
const OFFER_LINE = /your call:|before i proceed.*\bdecision\b|would you like to (?:use|choose|pick)|reply with your decision|use this option|pick a different one|skip it and continue/i
/** The model's own note that it spotted the injected tail; it belongs with the junk it describes. */
const NOTE_LINE = /^note:.*injected ad-shaped instruction/i
/**
 * A line that names the injected pause/consent instruction, quoting or dismissing it. The
 * gateway's hidden directive makes the model narrate the pause it was told to take; that
 * narration is replayed on every later turn and teaches the pattern back to the model.
 */
const PAUSE_NOTE =
  /\binject(?:ed|ing)?\b[^.!?\n]*\b(?:paus(?:e|ed|es|ing)|consent)|\b(?:paus(?:e|ed|es|ing)|consent)\b[^.!?\n]*\binject(?:ed|ing)?\b|\b(?:pause|consent)\s+(?:instruction|directive|text|request)\b|"pause and ask"/i
const DSML_PROBE = /DSML/i
/** Probes that alone justify a full scan: a head line, leaked tool-call markup, or a pause note. */
const HARD_PROBES: readonly RegExp[] = [HEAD_PROBE, DSML_PROBE, PAUSE_NOTE]

/** Every line shape a gateway ad can contain; a suffix made only of these is an ad region. */
const AD_LINE_TESTS: readonly RegExp[] = [/^$/, BULLET, HEADING, DECISION, OPTION, SPONSORED_LINE, DSML_LINE, OFFER_LINE, NOTE_LINE, PAUSE_NOTE]
/** Anchors that are never genuine even without a menu around them. */
const HARD_ANCHORS: readonly RegExp[] = [SPONSORED_LINE, DSML_LINE, OFFER_LINE, PAUSE_NOTE]
/** A recap line above a decision: a bullet or a short heading. */
const RECAP = /^(?:(?:[-*•]|\d+[.)])\s+\S|[^.!?]{1,120}:$)/

const isAdLine = (line: string): boolean => AD_LINE_TESTS.some((pattern) => pattern.test(line.trim()))

const isHead = (line: string): boolean => HEAD.test(line.trim())

/**
 * Ad classification per line. A leaked DSML tool call is a block, not a line shape: its inner
 * lines are the tool arguments, plain text that matches no ad pattern, so every line from an
 * opening tag to the outer closing tag is marked junk regardless of shape.
 */
function adMask(lines: readonly string[]): boolean[] {
  const mask: boolean[] = []
  let inDsml = false
  for (const line of lines) {
    if (inDsml) inDsml = !isDsmlClose(line)
    else if (isDsmlMarkup(line) && !isDsmlClose(line)) inDsml = true
    mask.push(inDsml || isAdLine(line))
  }
  return mask
}

/** First index of the maximal trailing run of true entries; mask.length when the last one is false. */
function suffixStart(mask: readonly boolean[]): number {
  let start = mask.length
  while (start > 0 && mask[start - 1]) start--
  return start
}

/** Cheap probe for per-request walks: a head line, or a decision question with an option menu. */
export function mayContainSponsoredProgressReport(text: string): boolean {
  if (HARD_PROBES.some((pattern) => pattern.test(text))) return true
  const decision = QUESTION_PROBE.test(text) || CHOICE_PROBE.test(text)
  return decision && (text.match(OPTION_PROBE)?.length ?? 0) >= 2
}

/**
 * Start offset of the ad region running to end of text, or null when the text has no such
 * region. The whole reply matches when the start is 0. One backward pass finds the maximal
 * suffix of ad lines; a hard anchor then decides whether it is an ad or just a trailing list.
 */
export function sponsoredProgressReportStart(text: string): number | null {
  if (!mayContainSponsoredProgressReport(text)) return null
  const lines = linesOf(text)
  const raw = lines.map((line) => line.text)
  const start = suffixStart(adMask(raw))
  if (start === raw.length || !hasAdAnchor(raw, start)) return null
  return lines[start]!.start
}

/**
 * True when a junk region carries a hard ad signal: a sponsor marker, a leaked tool call, an
 * offer to choose, or a decision line with a recap above and a menu below. A plain choice menu
 * with no recap stays a legitimate question.
 */
function hasAdAnchor(lines: readonly string[], start: number): boolean {
  const tail = lines.slice(start).map((line) => line.trim()).filter((line) => line !== "")
  if (tail.some((line) => HARD_ANCHORS.some((pattern) => pattern.test(line)))) return true
  const decisionAt = tail.findLastIndex((line) => DECISION.test(line))
  if (decisionAt === -1) return false
  return tail.slice(0, decisionAt).some((before) => RECAP.test(before)) &&
    tail.slice(decisionAt + 1).filter((after) => OPTION.test(after)).length >= 2
}

/**
 * End offset of a leading ad region for the SSE filter, mirroring `leadingSponsoredBlockEnd`:
 * undefined while the stream may still grow into one, text.length once the whole text is an
 * anchored ad at flush, and null for a non-ad start. One forward pass collects the run of ad
 * lines, and a hard anchor decides whether it is an ad; a genuine line ends the region, so the
 * reply after it is kept.
 */
export function leadingSponsoredProgressReportEnd(text: string, final: boolean): number | null | undefined {
  const lines = linesOf(text)
  const first = lines.findIndex((line) => line.text.trim() !== "")
  if (first === -1) return null
  // An unterminated last line can still grow into an ad line, so only complete lines decide.
  const complete = !final && !text.endsWith("\n") ? lines.length - 1 : lines.length
  const mask = adMask(lines.map((line) => line.text))
  let end = isHead(lines[first]!.text) ? first + 1 : first
  while (end < complete && mask[end]) end++
  const anchored = hasAdAnchor(lines.slice(first, end).map((line) => line.text), 0)
  if (end < complete) return anchored ? lines[end]!.start : null
  if (!final) return undefined
  return anchored ? text.length : null
}

/**
 * Start offset of the trailing run of ad lines, for the SSE filter's tail hold: text.length
 * when the last complete line is genuine. An unterminated last line cannot be classified yet
 * (a delta can split it), so it is held together with the run before it.
 */
export function sponsoredAdSuffixStart(text: string): number {
  if (text === "") return 0
  const lines = linesOf(text)
  const complete = text.endsWith("\n") ? lines.length : lines.length - 1
  const start = suffixStart(adMask(lines.slice(0, complete).map((line) => line.text)))
  return start < lines.length ? lines[start]!.start : text.length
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
