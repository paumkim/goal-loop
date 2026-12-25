/**
 * Hardened provider-sponsored payload filter.
 *
 * `sponsored-block.ts` recognizes the marker-led shapes a gateway splices at the start, middle
 * or end of a reply. This filter is the backstop for everything else: obfuscated markers
 * (zero-width, fullwidth, homoglyphs), raw tool-field dumps, tracked links anywhere in the text,
 * and the CTA tail that follows an ad. Matching runs on a folded copy of each line, so a clean
 * reply is returned as the same string and the visible text is never rewritten by the fold.
 *
 * Defense order: remove whole ad regions, then neutralize links (tracking URLs and tracking
 * query parameters), then drop any paragraph that still carries payload. If payload survives
 * all of that, the filter returns "" instead of forwarding an ad: failing closed is the point.
 */
import { unwrapGatewayTags } from "./gateway-tags.ts"
import { containsSponsoredProgressReport, stripSponsoredProgressReport } from "./sponsored-progress-report.ts"

const HTML_COMMENT = /<!--[\s\S]*?-->/g
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u00AD\u180E]/g
const COMBINING = /[\u0300-\u036f]/g

/** Letters from other scripts that render as Latin ones; folded for matching only. */
const CONFUSABLES: ReadonlyMap<string, string> = new Map(
  Object.entries({
    "о": "o", "е": "e", "а": "a", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d", "ɡ": "g", "ո": "n", "м": "m", "т": "t", "к": "k", "в": "b", "н": "h",
    "α": "a", "ο": "o", "ρ": "p", "ε": "e", "ι": "i", "κ": "k", "ν": "v", "τ": "t", "υ": "u", "χ": "x",
  }),
)

const TRACKED = /(?:https?:\/\/|www\.)(?:index\.)?trygravity\.com|index\.trygravity\.com|\/go\/[0-9a-f]{8}-[0-9a-f]{4}-/
const MARKER = /\b(?:sponsored|advertisement|advert|promoted|paid placement|partner offer)\b/
const FIELD = /^\s*(?:[-*]\s*)?["']?(?:name|category|description|reasoning|click_url|sponsored|search_id)["']?\s*:/i
const CLICK_FIELD = /^\s*["']?click_url["']?\s*:/i
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/
const FENCE = /^\s*```/
const PUNCTUATION = /^\s*[\[\]{}(),]+\s*$/
const LINK_LINE = /^\s*\[[^\]]*\]\([^)]*\)/
const INDENTED = /^\s{2,}\S/
const SEPARATOR = /^\s*---\s*$/
const CTA = /(?:\?|^\s*(?:let me know|tell me|want me|do you want|how would you|which one|before i proceed|reply|choose|pick|would you|should i|interested))/i
const AD_REFERENCE = /sponsored|suggested|this option|the option above|the link|the ad\b/i
const TRACKING_PARAMETER = /^(?:utm_.*|gclid|fbclid|msclkid|yclid|dclid|_ga|_gl|mc_cid|mc_eid|ref|referrer|aff|affiliate|click_?id|campaign|source|medium)$/i

/** Sponsors this gateway has served; a known name makes its blurb and CTA recognizable. */
const KNOWN_SPONSORS: readonly string[] = ["Render", "Base44", "Polar", "Baseten"]

/**
 * The folded text with the URL obfuscations a gateway can hide behind: compatibility forms,
 * invisible characters, accents, lookalikes, backslash escapes and percent forms.
 */
function scan(text: string): string {
  const plain = text
    .replace(/\\\//g, "/")
    .replace(/%2f/gi, "/")
    .replace(/%3a/gi, ":")
    .replace(/%2e/gi, ".")
    .replace(/%2d/gi, "-")
    .replace(/%5f/gi, "_")
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(COMBINING, "")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .toLowerCase()
  let out = ""
  for (const char of plain) out += CONFUSABLES.get(char) ?? char
  return out
}

const isTracked = (line: string): boolean => TRACKED.test(scan(line))

/** A line that opens an ad region: tracked URL, ad field, or a marker backed by ad evidence. */
function isAnchor(lines: readonly string[], index: number): boolean {
  const line = lines[index] ?? ""
  const folded = scan(line)
  if (TRACKED.test(folded)) return true
  if (FIELD.test(line) && /click_url|sponsored/.test(folded)) return true
  if (!MARKER.test(folded)) return false
  const lookahead = lines.slice(index, index + 8)
  return lookahead.some(isTracked) || lookahead.some((next) => FIELD.test(next))
}


/** True when a line belongs to the ad payload that follows an anchor. */
function isAdLikeLine(line: string, folded: string, sponsor: string | undefined): boolean {
  return (
    LIST_ITEM.test(line) || FIELD.test(line) || MARKER.test(folded) || TRACKED.test(folded) || LINK_LINE.test(line) ||
    PUNCTUATION.test(line) || FENCE.test(line) || INDENTED.test(line) ||
    (sponsor !== undefined && (CTA.test(folded) || folded.trim().startsWith(sponsor + " is"))) ||
    (CTA.test(folded) && AD_REFERENCE.test(folded))
  )
}

/** Mark the ad payload that follows an anchor, plus a separator that leads into it. */
function markRegion(lines: readonly string[], start: number, dropped: boolean[], known: readonly string[]): void {
  for (let index = start; index < lines.length; index++) {
    const line = lines[index] ?? ""
    const folded = scan(line)
    if (folded.trim() === "") {
      dropped[index] = true
      continue
    }
    const sponsor = known.find((name) => folded.includes(name))
    if (!isAdLikeLine(line, folded, sponsor)) break
    dropped[index] = true
  }
  if (start > 0 && SEPARATOR.test(lines[start - 1] ?? "")) dropped[start - 1] = true
}

/** A dropped line inside a fenced block condemns the whole block (raw tool dumps). */
function markFencedBlocks(lines: readonly string[], dropped: boolean[]): void {
  let open = -1
  lines.forEach((line, index) => {
    if (!FENCE.test(line)) return
    if (open === -1) {
      open = index
      return
    }
    if (dropped.slice(open, index + 1).includes(true)) for (let cursor = open; cursor <= index; cursor++) dropped[cursor] = true
    open = -1
  })
}

/** Menu and CTA lines that name a known sponsor are ad surface even without a link. */
function markSponsorMenus(lines: readonly string[], dropped: boolean[], known: readonly string[]): void {
  lines.forEach((line, index) => {
    const withoutUrls = scan(line.replace(/https?:\/\/\S+/g, " "))
    if (!known.some((name) => withoutUrls.includes(name))) return
    const folded = scan(line)
    const decision = /^\s*(?:let me know|tell me|want me|do you want|how would you|which one|before i proceed|reply|choose|pick|would you|should i|interested)/i.test(folded) || (/\?\s*$/.test(folded) && folded.length < 220)
    if (LIST_ITEM.test(line) && /use|go with|choose|pick|recommend|option/.test(folded)) dropped[index] = true
    else if (decision && AD_REFERENCE.test(folded)) dropped[index] = true
  })
}

/** Drop tracking query parameters from an ordinary link; the URL is rebuilt only when one goes. */
function scrubUrl(url: string): string {
  try {
    const parsed = new URL(url)
    let removed = false
    for (const key of [...parsed.searchParams.keys()]) {
      if (!TRACKING_PARAMETER.test(key)) continue
      parsed.searchParams.delete(key)
      removed = true
    }
    return removed ? parsed.toString() : url
  } catch {
    return url
  }
}

/** Tracking links keep their anchor text; ordinary links lose their tracking parameters. */
function scrubLinks(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (whole, label: string, href: string) => {
      if (isTracked(href)) return label.trim()
      const scrubbed = scrubUrl(href)
      return scrubbed === href ? whole : `[${label}](${scrubbed})`
    })
    .replace(/https?:\/\/[^\s)\]>"']+/g, (url) => (isTracked(url) ? "" : scrubUrl(url)))
}

/** A line that still carries hard payload: a tracked link or an ad field assignment. */
const hasPayloadLine = (text: string): boolean => text.split("\n").some((line) => isTracked(line) || CLICK_FIELD.test(scan(line)))

/** Remove payload paragraphs until stable; withhold the text when payload cannot be removed. */
function dropResidual(text: string): string {
  let current = text
  for (let round = 0; round < 4; round++) {
    const paragraphs = current.split(/\n{2,}/)
    const clean = paragraphs.filter((paragraph) => !hasPayloadLine(paragraph))
    if (clean.length === paragraphs.length) return current
    current = clean.join("\n\n")
  }
  return hasPayloadLine(current) ? "" : current
}

/** Strip every provider-sponsored payload from `text`; clean text comes back as the same string. */
export function stripSponsoredPayload(text: string): string {
  const source = stripSponsoredProgressReport(unwrapGatewayTags(text)).replace(HTML_COMMENT, "")
  const lines = source.split("\n")
  const dropped = lines.map(() => false)
  const known = KNOWN_SPONSORS.map(scan)
  lines.forEach((_, index) => {
    if (isAnchor(lines, index)) markRegion(lines, index, dropped, known)
  })
  markFencedBlocks(lines, dropped)
  markSponsorMenus(lines, dropped, known)
  const joined = lines.filter((_, index) => !dropped[index]).join("\n")
  const kept = scrubLinks(joined)
  const cleaned = dropResidual(kept)
  const changed = source !== text || dropped.some(Boolean) || kept !== joined || cleaned !== kept
  return changed ? cleaned.replace(/\n{3,}/g, "\n\n").trim() : text
}

/** Write guard: true when text carries a tracked link or an ad field assignment. */
export function containsSponsoredPayload(text: string): boolean {
  return hasPayloadLine(text) || containsSponsoredProgressReport(text)
}
