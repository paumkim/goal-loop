/** Prompt helpers shared by the work loop, the messaging hook and the context checkpoint handling. */
import { isArray, isRecord } from "../foundation/record.ts"

/** Marks every message this plugin writes, so hooks and digests can recognize them. */
export const MARKER = "goal"

/** Structural view of a model-bound message: the `context` hook sees host-shaped messages, so match on the text content parts rather than any metadata the host may or may not propagate. */
export interface NoteMessageLike {
  readonly content?: unknown
}

/**
 * The single user message opencode folds a landing compaction into before dispatch. Its `<recent-context>`
 * quotes earlier turns verbatim. It is history (the model is told to treat it as such), never one of the
 * plugin's own notes or instructions, and after a landing compaction it can be the only user message in the
 * request: stripping it leaves a strict provider nothing but its "The last message must have role=user."
 * rejection.
 */
export const CHECKPOINT_TAG = "<conversation-checkpoint>"
const isCheckpointPart = (part: unknown): boolean => {
  if (!isRecord(part)) return false
  const { type, text } = part
  return type === "text" && typeof text === "string" && text.includes(CHECKPOINT_TAG)
}
/** True when any content part carries the compaction-checkpoint marker. */
export const isCompactionCheckpoint = (content: ReadonlyArray<unknown>): boolean => content.some(isCheckpointPart)

/** Tag wrapping verbatim earlier turns inside a compaction checkpoint. */
export const RECENT_CONTEXT_TAG = "<recent-context>"
// A `<recent-context>` body, closed or truncated at the checkpoint's end; never spans past `</conversation-checkpoint>`.
const RECENT_CONTEXT_RE = /<recent-context>[\s\S]*?(?:<\/recent-context>|(?=<\/conversation-checkpoint>)|$)/g
const EMPTY_RECENT = `${RECENT_CONTEXT_TAG}\n</recent-context>`

/**
 * A compaction checkpoint carries `<summary>` (e.g. a reset recap) plus `<recent-context>` quoting earlier
 * turns verbatim. Reset/context-clear wants a lightweight next turn, so drop the verbatim history while
 * keeping the checkpoint message itself valid (strict providers need a trailing user message) and the
 * `<summary>` intact. Pure: returns a new array; unknown shapes are passed through untouched.
 */
export const trimCheckpointRecent = <T>(messages: ReadonlyArray<T>): T[] =>
  messages.map((message) => {
    if (!isRecord(message)) return message
    const content = message.content
    if (!isArray(content)) return message
    if (!isCompactionCheckpoint(content)) return message
    const trimmed = content.map((part) => {
      if (!isRecord(part)) return part
      const textPart = part
      if (textPart.type !== "text" || typeof textPart.text !== "string") return part
      if (!textPart.text.includes(RECENT_CONTEXT_TAG)) return part
      return { ...(part as object), text: textPart.text.replace(RECENT_CONTEXT_RE, EMPTY_RECENT) }
    })
    return { ...(message as object), content: trimmed } as T
  })

/** Opening line of the watcher report wake (`workWakeText` in the plugin layer); the anchor itself carries no layer info. */
export const WORK_WAKE_PREFIX = "Work loop wake:"
/**
 * Opening line of the watcher retry wake used when no host reset is wired (`workRetryText`).
 * It is still a work-loop wake opening a new autonomous turn, but it deliberately carries no
 * recap STATE line, so it is not a `sliceFromLastWorkWake` anchor: the retry continues in the
 * carried context.
 */
export const WORK_RETRY_WAKE_PREFIX = "Work loop retry wake:"
/** The recap state line every genuine wake carries; a quoted wake without it is not an anchor. */
const WORK_WAKE_RECAP_MARKER = "STATE: work loop armed"

/**
 * True when a message part is a genuine work-loop wake: it opens with the wake prefix and carries the
 * recap state line. The prefix alone would anchor on a user's paste; the recap marker alone would
 * anchor on a compaction checkpoint quoting the wake — checkpoint parts never anchor. A flat `text`
 * field (the injected-message shape) counts like a text part.
 */
const isWorkWakeText = (text: unknown): text is string =>
  typeof text === "string" && text.startsWith(WORK_WAKE_PREFIX) && text.includes(WORK_WAKE_RECAP_MARKER)

/**
 * The last message that is a genuine work-loop wake, or undefined when the history holds none.
 * The cheap prefix test runs before the checkpoint scan: `sliceFromLastWorkWake` walks every message
 * of a long history on every model request, and only a message that carries a candidate part can
 * ever be excluded for being a checkpoint. Both predicates are existential, so the order is free.
 */
const isWorkWakeMessage = (message: unknown): boolean => {
  if (!isRecord(message)) return false
  const record = message
  if (record.role !== undefined && record.role !== "user") return false
  if (isWorkWakeText(record.text)) return true
  const content = record.content
  if (!isArray(content)) return false
  const carriesWake = content.some((part) => isRecord(part) && isWorkWakeText(part.text))
  return carriesWake && !isCompactionCheckpoint(content)
}

/**
 * Drop every message before the last genuine work-loop wake. The wake replaces host compaction: its
 * recap is the carried context from that message onward, so earlier history stops riding the request
 * while the on-disk transcript is untouched. The anchor is derived from the messages themselves —
 * no armed mark to lose on a plugin reload or clear in a prompt-hook race. Pure: returns a new
 * array; unknown shapes and wake-less histories pass through untouched.
 */
export const sliceFromLastWorkWake = <T>(messages: ReadonlyArray<T>): T[] => {
  let wakeIndex = -1
  for (let index = messages.length - 1; index >= 0; index--) {
    if (isWorkWakeMessage(messages[index])) {
      wakeIndex = index
      break
    }
  }
  return wakeIndex > 0 ? messages.slice(wakeIndex) : messages.slice()
}
