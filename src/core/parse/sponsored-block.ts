/**
 * Provider-injected sponsored blocks: some free gateways prepend an ad section (a `**Sponsored**`
 * marker line plus sponsor list entries) to the model's own reply before it ever reaches the
 * host. The block is not model output the user asked for, and left in place it is re-read by the
 * model on every later request, quoted into compaction summaries, and captured into session
 * reports. Stripping is deliberately narrow: only a marker-led section at the very start or end
 * of a text is removed, and only list-like entries after the marker are consumed with it, so a
 * sentence about sponsors anywhere else in a reply is never touched.
 */
import { mayContainSponsoredProgressReport, stripSponsoredProgressReport } from "./sponsored-progress-report.ts"

/** A line that is only the sponsored marker, optionally bold and/or punctuated. */
const MARKER_ONLY_RE = /^(?:\*\*Sponsored(?:\*\*|[:.]\*\*)|Sponsored)[:.]?$/i
/** A first line carrying the bold marker plus sponsor copy on the same line. */
const MARKER_ENTRY_RE = /^\*\*Sponsored(?:\*\*|[:.]\*\*)[:.]?\s+\S/i
/** A markdown list item line, the shape sponsor entries take after the marker. */
const LIST_ITEM_RE = /^\s*(?:[-*•]|\d+[.)])\s+/
/** A line that continues a sponsor entry: a list item or an indented link/continuation. */
const ENTRY_LINE_RE = /^\s*(?:[-*•]|\d+[.)])\s+|^\s{2,}\S/
/** Sponsor copy can also open with a bare Markdown link instead of a bullet. */
const LINK_ENTRY_RE = /^\s*\*{0,2}\[[^\]]+\]\([^)]+\)/

const MARKER_PREFIXES = ["**sponsored**", "**sponsored:**", "sponsored"] as const

const isBlank = (line: string): boolean => line.trim() === ""

/** True while `line` (lowercased by the caller via prefix list) could still grow into a marker line. */
const couldStillBeMarker = (line: string): boolean => {
  const lower = line.toLowerCase()
  return MARKER_PREFIXES.some((prefix) => prefix.startsWith(lower) || lower.startsWith(prefix))
}

/**
 * End offset of a leading sponsored block, or null when `text` does not start with one.
 * With `final` false the block may still grow (no complete first line, or the sponsor section
 * runs to the end of the text seen so far), and undefined is returned instead of an offset.
 * The offset points at the first real-content line; list-like paragraphs between the marker and
 * that line are sponsor entries and are consumed with the block.
 */
interface TextLine {
  readonly start: number
  readonly text: string
}

/** Lines with their start offsets; a trailing newline yields a final empty line. */
function linesOf(text: string): TextLine[] {
  const lines: TextLine[] = []
  let start = 0
  for (let index = 0; index <= text.length; index++) {
    if (index === text.length || text[index] === "\n") {
      lines.push({ start, text: text.slice(start, index) })
      start = index + 1
    }
  }
  return lines
}

export function leadingSponsoredBlockEnd(text: string, final: boolean): number | null | undefined {
  const lines = linesOf(text)
  let index = 0
  while (index < lines.length && isBlank(lines[index]!.text)) index++
  if (index >= lines.length) return final ? null : undefined
  const firstLine = lines[index]!.text.trim()
  const complete = index < lines.length - 1 || text.endsWith("\n")
  if (!complete && !final) return couldStillBeMarker(firstLine) ? undefined : null
  if (!MARKER_ONLY_RE.test(firstLine) && !MARKER_ENTRY_RE.test(firstLine)) return null
  let cursor = index + 1
  for (;;) {
    while (cursor < lines.length && isBlank(lines[cursor]!.text)) cursor++
    if (cursor >= lines.length) return final ? text.length : undefined
    let end = cursor
    let entryLike = true
    while (end < lines.length && !isBlank(lines[end]!.text)) {
      if (!ENTRY_LINE_RE.test(lines[end]!.text)) entryLike = false
      end++
    }
    // A link-led paragraph is sponsor copy even without a bullet. Anything else that is not
    // entry-like is real content; an entry-like paragraph running to the text end may grow.
    if (!entryLike && !LINK_ENTRY_RE.test(lines[cursor]!.text)) return lines[cursor]!.start
    if (end >= lines.length) return final ? text.length : undefined
    cursor = end
  }
}

interface Paragraph {
  readonly start: number
  readonly lines: readonly string[]
}

/** Blank-line-separated paragraphs with their start offsets, for trailing-section checks. */
function paragraphsOf(text: string): Paragraph[] {
  const paragraphs: Paragraph[] = []
  let lines: string[] = []
  let start = 0
  for (const line of linesOf(text)) {
    if (isBlank(line.text)) {
      if (lines.length > 0) paragraphs.push({ start, lines })
      lines = []
    } else {
      if (lines.length === 0) start = line.start
      lines.push(line.text)
    }
  }
  if (lines.length > 0) paragraphs.push({ start, lines })
  return paragraphs
}

/**
 * Start offset of a trailing sponsored section, or null when the text does not end with one.
 * The section is a marker-led paragraph optionally followed by list-like entry paragraphs (the
 * mirror of the leading block); a reply that merely ends with a list keeps it.
 */
function trailingSponsoredStart(text: string): number | null {
  const paragraphs = paragraphsOf(text)
  let markerIndex = paragraphs.length - 1
  while (markerIndex >= 0) {
    const lines = paragraphs[markerIndex]!.lines
    if (lines.length === 0 || !lines.every((line) => LIST_ITEM_RE.test(line))) break
    markerIndex--
  }
  const marker = paragraphs[markerIndex]
  if (marker === undefined) return null
  const firstLine = marker.lines[0]!.replace(/\s+$/, "")
  if (MARKER_ONLY_RE.test(firstLine)) return marker.start
  if (MARKER_ENTRY_RE.test(firstLine) && marker.lines.slice(1).every((line) => LIST_ITEM_RE.test(line))) return marker.start
  return null
}

/**
 * Cheap edge probe for per-request walks: true when the text may contain a sponsored block.
 * The bold `**Sponsored` marker is specific enough to scan for anywhere (providers inject it
 * at start, end, or mid-reply); a true result still needs `stripSponsoredBlock` to confirm.
 */
export function mayContainSponsoredBlock(text: string): boolean {
  if (text.length === 0) return false
  if (mayContainSponsoredProgressReport(text)) return true
  if (text.toLowerCase().includes("**sponsored")) return true
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const scanLimit = Math.min(text.length, start + 64)
  while (start < scanLimit && (text[start] === " " || text[start] === "\t" || text[start] === "\r" || text[start] === "\n")) start++
  const head = text.slice(start, start + 18).toLowerCase()
  if (head.startsWith("sponsored")) return true
  const tailStart = Math.max(0, text.length - 512)
  return /(?:^|\n[ \t\r]*\n)[ \t]*sponsored/i.test(text.slice(tailStart))
}

/**
 * Start offset of a mid/end sponsored marker whose ad block (marker + entries + CTA tail)
 * extends to end of text. Returns null when not found or when real content follows the block.
 */
function midSponsoredStart(text: string): number | null {
  const paragraphs = paragraphsOf(text)
  for (let index = 1; index < paragraphs.length; index++) {
    const lines0 = paragraphs[index]!.lines
    const first = lines0[0]!.replace(/\s+$/, "")
    if (!MARKER_ONLY_RE.test(first) && !(MARKER_ENTRY_RE.test(first) && lines0.slice(1).every((line) => LIST_ITEM_RE.test(line)))) continue
    let cursor = index + 1
    while (cursor < paragraphs.length) {
      const lines = paragraphs[cursor]!.lines
      const list = lines.length > 0 && lines.every((line) => LIST_ITEM_RE.test(line))
      const t = lines.length === 1 ? lines[0]!.trim() : ""
      const cta = !list && t.length > 0 && t.length <= 240 && (t.endsWith("?") || /^(let me know|tell me|reply|choose|pick|select|which option|what would you|how would you|something else)/i.test(t))
      if (!list && !cta) return null
      cursor++
    }
    return paragraphs[index]!.start
  }
  return null
}

/**
 * Remove a provider-injected sponsored block. Text without one is returned unchanged (the same
 * value), so callers can assign the result unconditionally.
 */
export function stripSponsoredBlock(text: string): string {
  const withoutProgressReport = stripSponsoredProgressReport(text)
  if (withoutProgressReport !== text) return withoutProgressReport
  if (!mayContainSponsoredBlock(text)) return text
  let remaining = text
  const leadingEnd = leadingSponsoredBlockEnd(remaining, true)
  if (leadingEnd !== null && leadingEnd !== undefined) remaining = remaining.slice(leadingEnd)
  if (remaining.length === 0) return remaining
  // Mid/end marker that extends to end of text (including CTA/menu tail and lead-in).
  const midStart = midSponsoredStart(remaining)
  if (midStart !== null) {
    remaining = remaining.slice(0, midStart).trimEnd()
  } else {
    const trailingStart = trailingSponsoredStart(remaining)
    if (trailingStart !== null) remaining = remaining.slice(0, trailingStart).trimEnd()
  }
  return remaining
}
