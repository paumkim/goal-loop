/**
 * SSE-level sponsored-block filter for streamed model responses.
 *
 * Some providers splice a sponsored block into the first text deltas of a stream, before any of
 * the model's own words. Catching it here keeps it out of the stored transcript entirely, which
 * the text-level stripper applied later (context hook, session reports) cannot do for the
 * already-rendered reply. The filter holds events only until the first text line is decided:
 * a plausible sponsor start keeps holding until the block end is known, anything else flushes
 * the held events byte-identical and passes the rest of the stream through untouched. Shapes it
 * does not recognize fail open the same way, and a held-bytes cap bounds the wait.
 */
import { isArray, isRecord } from "../foundation/record.ts"
import { leadingSponsoredBlockEnd } from "../parse/sponsored-block.ts"
import { leadingSponsoredProgressReportEnd } from "../parse/sponsored-progress-report.ts"

/** First matching leading sponsored shape, across the marker-led and progress-report ad rules. */
const leadingSponsoredEnd = (text: string, final: boolean): number | null | undefined => {
  const blockEnd = leadingSponsoredBlockEnd(text, final)
  if (blockEnd !== null) return blockEnd
  return leadingSponsoredProgressReportEnd(text, final)
}

/** Bound on events held while the first text line is undecided; past it the stream passes through. */
const MAX_HELD_CHARS = 65_536
const EVENT_SEPARATOR_RE = /\r?\n\r?\n/

interface TextRef {
  /** The fragment as received; offsets into the accumulated initial text are measured on it. */
  readonly value: string
  /** The parsed event object carrying the fragment, for re-serialization after an edit. */
  readonly owner: Record<string, unknown>
  setValue(next: string): void
}

interface HeldEvent {
  /** Raw event text including its blank-line separator, emitted verbatim unless edited. */
  readonly raw: string
  readonly separator: string
  ref?: TextRef
}

/** The first text delta of a parsed SSE payload, across the wire shapes providers send. */
function textRefOf(payload: unknown): TextRef | undefined {
  if (!isRecord(payload)) return undefined
  const from = (owner: Record<string, unknown>, key: string): TextRef | undefined => {
    const fragment = owner[key]
    if (typeof fragment !== "string") return undefined
    return { value: fragment, owner: payload, setValue: (next) => void (owner[key] = next) }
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
  /** Forward everything still held, stripping a sponsored block that runs to the stream end. */
  flush(): string[]
}

export function createSponsoredSseFilter(): SponsoredSseFilter {
  let pending = ""
  let held: HeldEvent[] = []
  let heldChars = 0
  let initialText = ""
  let decided = false

  const decidePassthrough = (): string[] => {
    decided = true
    const out = held.map((event) => event.raw)
    held = []
    heldChars = 0
    initialText = ""
    return out
  }

  const renderStripped = (end: number): string[] => {
    decided = true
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
    held = []
    heldChars = 0
    initialText = ""
    return out
  }

  const hold = (event: HeldEvent): string[] => {
    held.push(event)
    heldChars += event.raw.length
    return heldChars > MAX_HELD_CHARS ? decidePassthrough() : []
  }

  const entry = (raw: string, separator: string): string[] => {
    if (decided) return [raw]
    const event: HeldEvent = { raw, separator }
    const ref = textRefFromEventBody(raw.slice(0, raw.length - separator.length))
    if (ref === undefined) return hold(event)
    event.ref = ref
    initialText += ref.value
    held.push(event)
    heldChars += raw.length
    const end = leadingSponsoredEnd(initialText, false)
    if (end === null) return decidePassthrough()
    if (typeof end === "number") return renderStripped(end)
    return heldChars > MAX_HELD_CHARS ? decidePassthrough() : []
  }

  return {
    push(chunk: string): string[] {
      if (decided) return [chunk]
      pending += chunk
      const out: string[] = []
      for (;;) {
        const match = EVENT_SEPARATOR_RE.exec(pending)
        if (match === null || match.index === undefined) break
        const separator = match[0]
        const raw = pending.slice(0, match.index + separator.length)
        pending = pending.slice(match.index + separator.length)
        out.push(...entry(raw, separator))
      }
      if (decided && pending.length > 0) {
        out.push(pending)
        pending = ""
      }
      return out
    },
    flush(): string[] {
      if (decided) {
        const out = [...held.map((event) => event.raw)]
        held = []
        if (pending.length > 0) {
          out.push(pending)
          pending = ""
        }
        return out
      }
      if (pending.length > 0) {
        const event: HeldEvent = { raw: pending, separator: "" }
        const ref = textRefFromEventBody(pending)
        pending = ""
        if (ref !== undefined) {
          event.ref = ref
          initialText += ref.value
        }
        held.push(event)
      }
      const end = leadingSponsoredEnd(initialText, true)
      if (end === null || end === undefined) return decidePassthrough()
      return renderStripped(end)
    },
  }
}
