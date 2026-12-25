/**
 * Prompt-side `@tab <task>` handling: the server-plugin half of the manual
 * live-tab trigger.
 *
 * Typing `@tab <task>` in any client starts a new live tab with the task
 * queued as its first prompt, while the user stays in this session. The
 * directive is consumed in the prompt hook before the host persists the
 * prompt, so the task text never enters this session's context — only a
 * one-line notice naming the new tab replaces it, and the agent is told to
 * confirm briefly instead of working on the task here. The TUI intercepts
 * the same prefix before submit (see `src/tui/work-stop.ts`) so the common
 * path costs no model turn at all; this hook is the fallback for every
 * client without that intercept. A failed start rewrites to a failure notice
 * rather than throwing, so the prompt turn still lands with an honest answer.
 */
import { parseTabDirective } from "../../core/parse.ts"
import { errorSignature } from "../../core/errors/index.ts"
import type { Logger } from "../../runtime/ports.ts"

export interface TabPromptEvent {
  readonly sessionID: string
  prompt: { text?: string }
}

export interface TabDirectiveDeps {
  /** Start the live tab (model + directory inherited from the calling session). */
  readonly startTab: (input: { readonly sessionID: string; readonly title: string; readonly prompt: string }) => Promise<{ readonly id: string; readonly title: string }>
  /** Probe mode is read-only: `@tab` is consumed and refused, never created. */
  readonly probe?: boolean
  readonly log?: Logger
}

const TAB_USAGE_NOTICE =
  "[goal-loop] @tab needs a task: type `@tab <task>` and the task runs in a new live tab while you stay in this session. Nothing was created."

/** Returns true when the prompt carried an `@tab` directive and was rewritten. */
export async function handleTabDirective(event: TabPromptEvent, deps: TabDirectiveDeps): Promise<boolean> {
  const text = event.prompt?.text
  if (typeof text !== "string") return false
  const parsed = parseTabDirective(text)
  if (parsed === undefined) return false
  if (parsed === "empty") {
    event.prompt.text = TAB_USAGE_NOTICE
    return true
  }
  if (deps.probe) {
    event.prompt.text = "[goal-loop] @tab is unavailable in probe (read-only) mode; no tab was created."
    return true
  }
  try {
    const created = await deps.startTab({ sessionID: event.sessionID, title: parsed.title, prompt: parsed.prompt })
    event.prompt.text =
      `[goal-loop] Started live tab "${created.title}" (${created.id}) with that task in the background; ` +
      "it runs independently and is not this session. Confirm in one short line; do not work on the task here."
  } catch (error) {
    try {
      deps.log?.warn("@tab directive failed; no tab was created", { sessionID: event.sessionID, error: errorSignature(error) })
    } catch {
      // Reporting runs in a failure handler; a throwing logger must not take the turn down.
    }
    event.prompt.text = `[goal-loop] @tab could not start a live tab (${errorSignature(error)}); nothing was created — please retype the task.`
  }
  return true
}
