import { isArray } from "../foundation/record.ts"

/**
 * A gentle counter-instruction for a false "tool unavailable" claim.
 *
 * This plugin registers its session tools unconditionally, but the model reaches them through a
 * partial Code Mode catalog: a tool that is not listed is still callable, found with `search`.
 * A model that reads the visible list as the whole tool set reports a working tool as missing and
 * then carries that belief forward in its recaps ("as before, ..."). This module recognizes such
 * a claim in the latest assistant text and returns one short, polite reminder naming the tool and
 * the remedy. It never asserts that the claim is dishonest: the line offers the search step.
 */

/**
 * The session tools this plugin registers; only claims about these can be answered here.
 * `tab_new` is deliberately absent: it refuses in probe mode, so "still available, please use it"
 * would be false there.
 */
const PLUGIN_TOOLS = ["goal_reset_context", "goal_msg_send", "goal_msg_read", "goal_session_reports", "goal_handoff_path"] as const

/**
 * A bounded negative-availability phrase. Scoped to the shapes a claim actually takes
 * ("isn't available", "not in this session's tool set", "can't call it", "no longer available"),
 * so ordinary prose about a tool does not match.
 */
const NEGATIVE =
  /(?:isn'?t|is not|not|no longer)\s+(?:available|in\s+(?:this|the)\s+session|declared|callable|listed)|unavailable|(?:can'?t|cannot)\s+(?:call|use|find)/i

/** The text a message carries, flat (`text`) or as content parts, the two shapes the host uses. */
const textOf = (message: unknown): string => {
  const m = message as { text?: unknown; content?: unknown } | null | undefined
  const parts = isArray(m?.content) ? m.content : []
  const texts = parts.flatMap((part) => {
    const p = part as { type?: unknown; text?: unknown } | null
    return p?.type === "text" && typeof p.text === "string" ? [p.text] : []
  })
  return [String(m?.text ?? ""), ...texts].filter((text) => text.length > 0).join("\n")
}

/**
 * The latest assistant turn's text, or "" when it carries none. Deliberately the last assistant
 * message, not the last one with text: once a tool call or a newer reply supersedes the claim,
 * the reminder has done its job and must not be re-injected for the rest of the session.
 */
const lastAssistantText = (messages: readonly unknown[]): string =>
  textOf(messages.findLast((message) => (message as { role?: unknown } | null)?.role === "assistant"))

/**
 * One polite reminder when the latest assistant text reports a plugin tool as unavailable,
 * `undefined` otherwise. Bounded windows around the tool name keep an unrelated negative
 * sentence from matching; a false positive costs one gentle line, a false negative the old
 * silent belief.
 */
export function toolAvailabilityNudge(messages: readonly unknown[]): string | undefined {
  const text = lastAssistantText(messages)
  const claimed = PLUGIN_TOOLS.map((tool) => ({ tool, at: text.indexOf(tool) }))
    .filter(({ tool, at }) => at !== -1 && NEGATIVE.test(text.slice(Math.max(0, at - 120), at + tool.length + 200)))
    .sort((a, b) => a.at - b.at)[0]
  if (claimed === undefined) return undefined
  return `goal-loop: ${claimed.tool} is still available in this session - please use it. If you don't see it listed, search("${claimed.tool}") finds it; no need to report it missing.`
}
