/**
 * The bare `stop` control word and the `@tab <task>` trigger for the TUI: a keymap command that
 * joins the host's `input.submit` chain ahead of the edit-buffer submit. On exactly `stop` in the
 * main session composer it clears the draft, calls the `stop` RPC (which disarms the wake loop
 * plugin-side) and consumes the submit, so the word never becomes a model turn and costs no tokens
 * or compute. On `@tab <task>` it calls the `newTab` RPC, which starts a live tab with the task
 * queued and opens it unfocused: the draft clears only on success, the user stays in this session,
 * and the task never becomes a model turn here either. Every other submit returns false and falls
 * through to the host unchanged (clients without this intercept reach the server prompt hook,
 * which handles `@tab` there). Both words ride this one command because the host dispatches the
 * return key by the single `input.submit` id.
 */
import { parseTabDirective, parseWorkTrigger } from "../core/parse.ts"
import type { ToastOptions } from "./app-helpers.ts"

/**
 * The focused editor fields this command reads. The host marks its main prompt textarea with
 * `traits.role: "prompt"`; hosts before that mark left its id empty instead.
 */
export interface FocusedEditor {
  readonly id: string
  readonly plainText: string
  readonly traits?: { readonly status?: string; readonly role?: string }
}

export interface WorkStopDeps {
  /** The session on screen, or undefined outside a session route. */
  readonly sessionID: () => string | undefined
  readonly focusedEditor: () => FocusedEditor | null | undefined
  /** Host command that resets the composer without submitting it. */
  readonly clearPrompt: () => void
  readonly stopWork: (sessionID: string) => Promise<{ stopped: boolean }>
  /** Starts a live tab for `@tab <task>` over RPC; absent leaves `@tab` to the host submit. */
  readonly startTab?: (sessionID: string, prompt: string) => Promise<{ tabID: string | null; title: string }>
  readonly toast: (options: ToastOptions) => void
  readonly toastError: (title: string, error: unknown, sessionID?: string) => void
}

/** Named command the host's return-key binding dispatches; no binding of its own. */
export const WORK_STOP_COMMAND_ID = "input.submit"
/** Host command that clears text, extmarks and the prompt store. */
export const PROMPT_CLEAR_COMMAND_ID = "prompt.clear"

export const createWorkStopCommand = (deps: WorkStopDeps) => {
  // One `@tab` start at a time: the draft stays visible until the RPC answers, so a second
  // enter during that window must be consumed without starting a duplicate tab.
  let tabStartInFlight = false
  const runTabDirective = (sessionID: string, prompt: string): void => {
    tabStartInFlight = true
    void deps.startTab!(sessionID, prompt).then(
      (result) => {
        tabStartInFlight = false
        if (!result.tabID) {
          deps.toastError("Could not start a live tab", new Error("the server did not create a tab"), sessionID)
          return
        }
        deps.clearPrompt()
        deps.toast({
          title: "Live tab",
          message: `Started "${result.title}" in the background — you stayed in this session.`,
          variant: "success",
          sessionID,
        })
      },
      (error) => {
        tabStartInFlight = false
        deps.toastError("Could not start a live tab", error, sessionID)
      },
    )
  }
  return {
    id: WORK_STOP_COMMAND_ID,
    bind: false as const,
    run: (): void | false => {
      const sessionID = deps.sessionID()
      if (!sessionID) return false
      const editor = deps.focusedEditor()
      // The main session prompt is the only base-mode managed textarea the host marks with role
      // "prompt" (current hosts also give it an auto id like "textarea-1"; older hosts left the
      // id empty and set no role, so either shape counts). The permission editor names itself
      // (id "session.permission.reject.message", status "REJECT"), and Find, forms, dialogs and
      // the composer run in their own keymap modes. Anything else is not the control word's home.
      if (!editor || (editor.traits?.role !== "prompt" && (editor.id !== "" || editor.traits?.role !== undefined))) return false
      // Shell mode runs a command, not a prompt: a line that happens to read `stop` is not the trigger.
      if (editor.traits?.status === "SHELL") return false
      if (parseWorkTrigger(editor.plainText) === "stop") {
        deps.clearPrompt()
        void deps.stopWork(sessionID).then(
          (result) =>
            deps.toast({
              title: "Work loop",
              message: result.stopped ? "Stopped. No further wakes." : "Not running.",
              variant: result.stopped ? "success" : "info",
              sessionID,
            }),
          (error) => deps.toastError("Could not stop the work loop", error, sessionID),
        )
        // Consume the submit: `stop` never reaches the model.
        return
      }
      // `@tab <task>`: consume the submit and start the live tab over RPC. The draft clears only
      // on success, so a failed start keeps the typed task for a retry; a bare `@tab` toasts the
      // usage and keeps the draft to complete. Without a wired starter, fall through to the host
      // submit and let the server prompt hook handle it.
      const tab = parseTabDirective(editor.plainText)
      if (tab === undefined || !deps.startTab) return false
      if (tab === "empty") {
        deps.toast({ title: "Live tab", message: "Usage: @tab <task> — the task runs in a new live tab.", variant: "info", sessionID })
        return
      }
      if (tabStartInFlight) return
      runTabDirective(sessionID, tab.prompt)
      return
    },
  }
}
