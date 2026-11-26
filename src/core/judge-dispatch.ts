/**
 * The single dispatch point for judge text. One native subagent child emits text; exactly one classifier
 * decides what that text means. See docs/judge-flow.md (source of truth).
 *
 * A verdict request may only yield a verdict, a message request may only yield a chat reply, and anything
 * unreadable is one explicit outcome. Keeping this decision pure makes the two outcomes impossible to mix up
 * at the call sites and cheap to pin in tests.
 */
import { errorMessage } from "./errors.ts"
import { verdictFromNativeReport } from "./evaluator-agent.ts"
import type { Verdict } from "./types.ts"

export type JudgeRequest =
  | { readonly kind: "verdict"; readonly condition?: string }
  | { readonly kind: "message"; readonly to: string }

export type JudgeDispatch =
  | { readonly kind: "verdict"; readonly verdict: Verdict; readonly reason: string }
  | { readonly kind: "reply"; readonly to: string; readonly text: string }
  /** Unreadable or cross-purpose text. Never changes goal state; the caller posts one notice. */
  | { readonly kind: "unreadable"; readonly reason: string }

/** Only an authoritative verdict field counts. `status`/`result` alone belong to a foreign rubric. */
const AUTHORITATIVE_VERDICT = /(?:"verdict"|"met"|\bverdict\b)\s*:/i

/**
 * Classify one judge generation.
 *
 * - `verdict` request: the text must carry a real verdict field and, when a condition was armed, an echo that
 *   matches it. A chat reply, a foreign contract or an empty body is unreadable — never a fallback `not_met`.
 * - `message` request: any non-empty text is the reply to `to`. A verdict field here is unreadable: a judge
 *   that answers a message with a verdict has followed the wrong contract.
 */
export function classifyJudgeText(request: JudgeRequest, text: string): JudgeDispatch {
  const body = text.trim()
  if (!body) return { kind: "unreadable", reason: "judge returned no text" }

  if (request.kind === "message") {
    if (AUTHORITATIVE_VERDICT.test(body)) return { kind: "unreadable", reason: "judge answered a message with a verdict" }
    return { kind: "reply", to: request.to, text: body }
  }

  // One parser: verdictFromNativeReport owns the authoritative-field, foreign-contract, stale-echo and
  // unreadable checks so the classifier cannot drift from the contract the rest of the codebase tests. A text
  // with no authoritative field still goes through it, to preserve its exact "no authoritative verdict/met" reason.
  try {
    const parsed = verdictFromNativeReport({ key: "judge", body, state: "completed" }, request.condition)
    return { kind: "verdict", verdict: parsed.verdict, reason: parsed.reason }
  } catch (error) {
    return { kind: "unreadable", reason: errorMessage(error) }
  }
}
