/**
 * Deterministic filter for model-emitted reasoning control tags.
 *
 * Some models (observed live: `baidu/ernie-5.5-flash-preview` behind the KiloCode-Free alias, opencode
 * v2.3.2, Workstream XXV) wrap their inner monologue in namespaced tags such as `<ernie:think>…</ernie:think>`
 * — and sometimes emit only the closing half of the tag. Those tags are not goal tags, so `escape()` in
 * prompts.ts does not neutralize them; the raw stream can ride a persisted transcript into a later
 * model request. The observed leak also duplicated the structured block after the stray closer.
 *
 * This module is the code half of the fix; the model-facing prompts carry a matching plain-text rule. The
 * filter is conservative about content and aggressive about tags: when in doubt it keeps one copy of the
 * model's answer and discards the reasoning, never the reverse.
 *
 * Rules, in order (the function is idempotent):
 *  1. Remove every complete `<…tag…>…</…tag…>` pair (tag name `think`/`thinking`/`reasoning`/`thought`,
 *     case-insensitive, optional single namespace prefix such as `ernie:`). Removal is nesting-aware:
 *     an opener inside an open block raises the depth, so the block ends at its own closer and the
 *     visible text around a nested block survives instead of being read as a stray-closer preamble.
 *  2. For each remaining stray closing tag, partition the text at the FIRST one:
 *     - if the part after it is empty, keep what came before;
 *     - if the part before it is empty, keep what came after;
 *     - if the post-tag text is a prefix of the pre-tag text (whitespace/punctuation-insensitive), the
 *       post-tag content is a truncated duplicate of the pre-tag block — keep the pre-tag part;
 *     - otherwise the pre-tag part was an unterminated reasoning preamble — keep the post-tag part.
 *     The kept part is re-cleaned, so earlier stray tags inside it are handled by the same rules.
 *  3. Drop any remaining unterminated opening tag to end-of-text: an opener with no closer means the
 *     model spent its budget reasoning, and everything after it is that reasoning, not the answer.
 *  4. Drop any leftover stray closing tag, then trim.
 */

import { memoizeBounded } from "./format.ts"
const TAG_NAME = String.raw`(?:[A-Za-z][A-Za-z0-9_-]*:)?(?:think(?:ing)?|reasoning|thought)`
const TAG_RE = new RegExp(String.raw`</?${TAG_NAME}>`, "gi")
const OPEN_RE = new RegExp(String.raw`<${TAG_NAME}>`, "gi")
const CLOSE_RE = new RegExp(String.raw`</${TAG_NAME}>`, "gi")
const MAX_PASSES = 8

/**
 * The prefix comparison runs a lowercase + Unicode fold on both halves of a message on every pass;
 * the same halves recur when the filter is applied to streamed/duplicated reasoning. `probe` is pure,
 * so a bounded memo keyed by the raw half turns a repeat into one lookup.
 */
/** Bounded memo ceiling: the fold is pure, so capping the cache trades a recompute for bounded memory. */
const PROBE_MEMO_LIMIT = 2048
const probe = memoizeBounded((value: string): string => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""), PROBE_MEMO_LIMIT)

/**
 * Remove balanced paired blocks depth-aware: each closer completes the span of its matching opener
 * on a stack, so a block nested inside another ends at the outer closer, not the first one. Every
 * completed span is recorded; stack pairs never cross, so the spans are nested or disjoint and
 * keeping the outermost covers every inner one (including a balanced inner pair inside an
 * unterminated outer block). A stray closer (empty stack) and an unterminated opener stay in place
 * for the later passes, which own their meaning.
 */
function removePairedBlocks(text: string): string {
  const spans: Array<readonly [number, number]> = []
  const openStack: number[] = []
  for (const match of text.matchAll(TAG_RE)) {
    if (match[0].startsWith("</")) {
      const spanStart = openStack.pop()
      if (spanStart !== undefined) spans.push([spanStart, match.index + match[0].length])
    } else {
      openStack.push(match.index)
    }
  }
  if (spans.length === 0) return text
  spans.sort((left, right) => left[0] - right[0] || right[1] - left[1])
  let keptText = ""
  let keptFrom = 0
  let mergedEnd = -1
  for (const [start, end] of spans) {
    // Sorted by start and never crossing, a span that starts inside the kept interval is nested in
    // it: its text already left with the outer span. Only a span past mergedEnd extends the cut.
    if (start < mergedEnd) continue
    keptText += text.slice(keptFrom, start)
    keptFrom = end
    mergedEnd = end
  }
  return keptText + text.slice(keptFrom)
}

export function stripReasoningControl(text: string): string {
  // Every reasoning tag starts with '<'. Clean model output (the common case) cannot match any of the
  // three passes, so skip the regex work entirely and return the same result the filter would reach.
  if (text.indexOf("<") < 0) return text.trim()
  let current = text
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const paired = removePairedBlocks(current)
    if (paired !== current) {
      current = paired
      continue
    }
    const closes = [...current.matchAll(CLOSE_RE)]
    if (closes.length > 0) {
      const first = closes[0]!
      const before = current.slice(0, first.index)
      const after = current.slice(first.index + first[0].length)
      const beforeProbe = probe(before)
      const afterProbe = probe(after)
      if (afterProbe.length === 0) current = before
      else if (beforeProbe.length === 0) current = after
      else if (beforeProbe.startsWith(afterProbe)) current = before
      else current = after
      continue
    }
    const opens = [...current.matchAll(OPEN_RE)]
    if (opens.length > 0) {
      // Unterminated reasoning tail: drop from the first unmatched opener to end-of-text.
      current = current.slice(0, opens[0]!.index)
      continue
    }
    return current.trim()
  }
  return current.replace(OPEN_RE, "").replace(CLOSE_RE, "").trim()
}
