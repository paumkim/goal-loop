/**
 * Gateway wrapper markup around genuine narration.
 *
 * The freeapi gateway wraps a model's own progress narration in made-up tags
 * (`<free>…</free>`, `<free_plan>…</free_plan>`). The tags are not model output the user asked
 * for, and left in place they show in the transcript and are re-read on every later turn. Only
 * the tags are markup; the narration inside them is genuine, so unwrapping keeps the text and
 * removes the decoration. A stream can split a tag across deltas, so `gatewayTagCarry` reports
 * the trailing fragment a streaming caller must hold until the tag completes.
 */

const TAG = /<\/?free(?:_plan)?>/g
const TAG_ANYWHERE = /<\/?free(?:_plan)?>/
const TAG_AT_START = /^<\/?free(?:_plan)?>/
/** A trailing fragment that is still growing into a tag: an opener and any proper prefix of a name. */
const TAG_CARRY = /<(?:\/?(?:f(?:r(?:e(?:e(?:_(?:p(?:l(?:a(?:n)?)?)?)?)?)?)?)?)?)?$/

/** Remove the gateway's wrapper tags, keeping the narration they wrap. */
export function unwrapGatewayTags(text: string): string {
  return text.replace(TAG, "")
}

/** True when `text` carries at least one complete wrapper tag. */
export function containsGatewayTag(text: string): boolean {
  return TAG_ANYWHERE.test(text)
}

/** Longest suffix of `text` that is a proper prefix of a wrapper tag, or "" when none could grow. */
export function gatewayTagCarry(text: string): string {
  return TAG_CARRY.exec(text)?.[0] ?? ""
}

/** Length of a wrapper tag at the start of `text`, or 0 when none starts there. */
export function leadingGatewayTagLength(text: string): number {
  return TAG_AT_START.exec(text)?.[0].length ?? 0
}
