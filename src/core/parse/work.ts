/**
 * The `work` trigger word.
 *
 * Exact-match only (trimmed, case-insensitive): an ordinary sentence that merely contains
 * "work" or "stop" is normal prompt text and must pass through untouched. The forgiving
 * trim/case exists because the trigger is typed by hand, not pasted from a spec.
 *
 * The careful-agent cycle a `work` start runs is distilled into `workRecap()` in
 * `src/plugin/goal-loop/work-directive.ts` — the post-reset handoff cap (900 chars) leaves
 * no room for a verbatim cycle prompt, and no wake automation carries one anymore (it fired
 * while the session was still active; see that module's header).
 */

export type WorkTrigger = "start" | "stop"

/** Returns the trigger a prompt carries, or undefined when the prompt is ordinary text. */
export function parseWorkTrigger(text: string): WorkTrigger | undefined {
  const normalized = text.trim().toLowerCase()
  if (normalized === "work") return "start"
  if (normalized === "stop") return "stop"
  return undefined
}
