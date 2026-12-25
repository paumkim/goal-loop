/**
 * SSE-level sponsored-block filter for streamed model responses.
 *
 * Some providers splice a sponsored block into a stream, before or after the model's own words.
 * Catching it here keeps it out of the stored transcript entirely, which the text-level stripper
 * applied later (context hook, session reports) cannot do for the already-rendered reply.
 *
 * Two modes. While the start is undecided the filter holds events until the first text line is
 * classified: a plausible sponsor start keeps holding until the block end is known, anything
 * else flushes the held events byte-identical. From then on it keeps a tail hold: the trailing
 * run of ad-shaped lines stays buffered while it is anchored or could still grow into an ad,
 * and is emitted untouched as soon as a genuine line ends it. Shapes it does not recognize fail
 * open the same way, and a held-bytes cap bounds each wait.
 */
import { isArray, isRecord } from "../foundation/record.ts"
import { gatewayTagCarry, leadingGatewayTagLength, unwrapGatewayTags } from "../parse/gateway-tags.ts"
import { leadingSponsoredBlockEnd } from "../parse/sponsored-block.ts"
import {
  leadingSponsoredProgressReportEnd,
  sponsoredAdSuffixStart,
  sponsoredProgressReportStart,
} from "../parse/sponsored-progress-report.ts"

/** First matching leading sponsored shape, across the marker-led and progress-report ad rules. */
const leadingSponsoredEnd = (text: string, final: boolean): number | null | undefined => {
  const blockEnd = leadingSponsoredBlockEnd(text, final)
  if (blockEnd !== null) return blockEnd
  return leadingSponsoredProgressReportEnd(text, final)
}

/**
 * The leading decision as one explicit state: `end` is a proved ad region to strip, `no` is a
 * proved non-ad start, and `maybe` means the stream can still grow into one.
 */
type LeadingDecision =
  | { readonly kind: "end"; readonly at: number }
  | { readonly kind: "no" }
  | { readonly kind: "maybe" }

const leadingDecision = (text: string, final: boolean): LeadingDecision => {
  const end = leadingSponsoredEnd(text, final)
  if (typeof end === "number") return { kind: "end", at: end }
  return end === null ? { kind: "no" } : { kind: "maybe" }
}

/** Bound on events held while a region is undecided; past it the stream passes through. */
const MAX_HELD_CHARS = 65_536
const EVENT_SEPARATOR_RE = /\r?\n\r?\n/

interface TextRef {
  /** The fragment as currently emitted; offsets into the accumulated initial text are measured on it. */
  value: string
  /** The parsed event object carrying the fragment, for re-serialization after an edit. */
  readonly owner: Record<string, unknown>
  setValue(next: string): void
}

interface HeldEvent {
  /** Raw event text including its blank-line separator, emitted verbatim unless edited. */
  raw: string
  readonly separator: string
  ref?: TextRef
}

/** The first text delta of a parsed SSE payload, across the wire shapes providers send. */
function textRefOf(payload: unknown): TextRef | undefined {
  if (!isRecord(payload)) return undefined
  const from = (owner: Record<string, unknown>, key: string): TextRef | undefined => {
    const fragment = owner[key]
    if (typeof fragment !== "string") return undefined
    const ref: TextRef = { value: fragment, owner: payload, setValue: (next) => {
      ref.value = next
      owner[key] = next
    } }
    return ref
  }
  if (isArray(payload.choices)) {
    for (const choice of payload.choices) {
      if (!isRecord(choice) || !isRecord(choice.delta)) continue
      const ref = from(choice.delta, "content") ?? from(choice.delta, "text")
      if (ref) return ref
    }
  }
  if (payload.type === "content_block_delta" && isRecord(payload.delta)) return from(payload.delta, "text")
  if (payload.type === "response.output_text.delta") return from(payload, "delta")
  return undefined
}

/** The text delta carried by one raw SSE event body, if its data payload parses to a known shape. */
function textRefFromEventBody(body: string): TextRef | undefined {
  const dataLines = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).replace(/^ /, ""))
  if (dataLines.length === 0) return undefined
  const payload = dataLines.join("\n")
  if (payload === "[DONE]") return undefined
  try {
    return textRefOf(JSON.parse(payload) as unknown)
  } catch {
    return undefined
  }
}

/** Rebuild an event whose text fragment was shortened, keeping its non-data lines and separator. */
function serializeEdited(event: HeldEvent): string {
  const ref = event.ref!
  const body = event.raw.slice(0, event.raw.length - event.separator.length)
  const kept = body.split(/\r?\n/).filter((line) => !line.startsWith("data:"))
  kept.push(`data: ${JSON.stringify(ref.owner)}`)
  return kept.join("\n") + event.separator
}

export interface SponsoredSseFilter {
  /** Feed decoded stream text; returns the text to forward now (possibly nothing while holding). */
  push(chunk: string): string[]
  /** Forward everything still held, stripping an ad region that runs to the stream end. */
  flush(): string[]
}

export function createSponsoredSseFilter(): SponsoredSseFilter {
  let pending = ""
  let held: HeldEvent[] = []
  let heldChars = 0
  let initialText = ""
  let mode: "leading" | "tail" = "leading"
  /** Trailing partial gateway tag held in the last text event, and that event. */
  let carry = ""
  let carryEvent: HeldEvent | null = null

  const clear = (): void => {
    held = []
    heldChars = 0
    initialText = ""
    carry = ""
    carryEvent = null
  }

  const emitAll = (): string[] => {
    const out = held.map((event) => event.raw)
    clear()
    return out
  }

  /** Hold the ad-shaped tail; a genuine line ends it and the whole buffer goes out untouched. */
  const tailHold = (): string[] => {
    if (initialText === "") return emitAll()
    return sponsoredAdSuffixStart(initialText) < initialText.length ? [] : emitAll()
  }

  /** Leave the leading decision; from here on only the tail is filtered. */
  const enterTail = (): string[] => {
    mode = "tail"
    return tailHold()
  }

  const failOpen = (): string[] => {
    mode = "tail"
    carry = ""
    carryEvent = null
    return emitAll()
  }

  /** Emit the held events with the leading ad region removed, then continue in tail mode. */
  const renderStripped = (end: number): string[] => {
    const out: string[] = []
    let offset = 0
    for (const event of held) {
      const ref = event.ref
      if (ref === undefined) {
        out.push(event.raw)
        continue
      }
      const fragmentEnd = offset + ref.value.length
      if (fragmentEnd <= end) {
        offset = fragmentEnd
        continue
      }
      if (offset < end) {
        ref.setValue(ref.value.slice(end - offset))
        out.push(serializeEdited(event))
      } else {
        out.push(event.raw)
      }
      offset = fragmentEnd
    }
    clear()
    mode = "tail"
    return out
  }

  /**
   * Unwrap gateway wrapper tags in one text fragment, carrying a tag split across events: while
   * the fragment ends in a partial tag its event is held, and when the next fragment completes
   * the tag the earlier part is trimmed from the held event. The narration inside is kept.
   */
  const unwrapEvent = (event: HeldEvent): void => {
    const ref = event.ref
    if (ref === undefined) return
    let value = ref.value
    if (carry !== "") {
      const combined = carry + value
      const tagLength = leadingGatewayTagLength(combined)
      const previousRef = carryEvent?.ref
      if (previousRef !== undefined) {
        const previous = carryEvent!
        const before = previous.raw.length
        previousRef.setValue(previousRef.value.slice(0, -carry.length))
        previous.raw = serializeEdited(previous)
        heldChars -= before - previous.raw.length
        initialText = initialText.slice(0, -carry.length)
      }
      value = tagLength > 0 ? combined.slice(tagLength) : combined
      carry = ""
      carryEvent = null
    }
    const nextCarry = gatewayTagCarry(value)
    const visible = unwrapGatewayTags(value)
    if (nextCarry !== "") {
      carry = nextCarry
      carryEvent = event
    }
    if (visible === ref.value) return
    const before = event.raw.length
    ref.setValue(visible)
    event.raw = serializeEdited(event)
    heldChars -= before - event.raw.length
  }

  /**
   * One owner for held accounting: unwrap the fragment, append it, and enforce the cap. Both the
   * streaming path and the final partial event go through it, so a held byte is counted once and
   * the cap cannot apply on one path only.
   */
  const hold = (event: HeldEvent): boolean => {
    unwrapEvent(event)
    held.push(event)
    heldChars += event.raw.length
    if (event.ref !== undefined) initialText += event.ref.value
    return heldChars <= MAX_HELD_CHARS
  }

  const pushEvent = (event: HeldEvent): string[] => {
    if (!hold(event)) return failOpen()
    if (carry !== "") return []
    if (mode === "tail") return tailHold()
    const decision = leadingDecision(initialText, false)
    if (decision.kind === "end") return renderStripped(decision.at)
    if (decision.kind === "no") return enterTail()
    return []
  }

  const eventOf = (raw: string, separator: string): HeldEvent => {
    const event: HeldEvent = { raw, separator }
    const ref = textRefFromEventBody(raw.slice(0, raw.length - separator.length))
    if (ref !== undefined) event.ref = ref
    return event
  }

  /** Emit text before `end` (editing a straddling event), drop text after it, keep other events. */
  const dropFrom = (end: number): string[] => {
    const out: string[] = []
    let offset = 0
    for (const event of held) {
      const ref = event.ref
      if (ref === undefined) {
        out.push(event.raw)
        continue
      }
      const fragmentEnd = offset + ref.value.length
      if (fragmentEnd <= end) out.push(event.raw)
      else if (offset < end) {
        ref.setValue(ref.value.slice(0, end - offset))
        out.push(serializeEdited(event))
      }
      offset = fragmentEnd
    }
    clear()
    return out
  }

  /** Drop the anchored ad suffix at stream end. */
  const flushTail = (): string[] => {
    const start = sponsoredProgressReportStart(initialText)
    return start === null ? emitAll() : dropFrom(start)
  }

  return {
    push(chunk: string): string[] {
      pending += chunk
      const out: string[] = []
      for (;;) {
        const match = EVENT_SEPARATOR_RE.exec(pending)
        if (match === null || match.index === undefined) break
        const separator = match[0]
        const raw = pending.slice(0, match.index + separator.length)
        pending = pending.slice(match.index + separator.length)
        out.push(...pushEvent(eventOf(raw, separator)))
      }
      return out
    },
    flush(): string[] {
      if (pending.length > 0) {
        const event = eventOf(pending, "")
        pending = ""
        if (!hold(event)) return failOpen()
      }
      if (mode === "leading") {
        const decision = leadingDecision(initialText, true)
        if (decision.kind === "end") return renderStripped(decision.at)
        // `no` and `maybe` are the same at the stream end: pass through, dropping an anchored ad suffix.
        mode = "tail"
        return flushTail()
      }
      return flushTail()
    },
  }
}
