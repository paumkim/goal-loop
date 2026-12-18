/**
 * The bare `stop` control word for the TUI: a keymap command that joins the host's
 * `input.submit` chain ahead of the edit-buffer submit. On exactly `stop` in the main session
 * composer it clears the draft, calls the `stop` RPC (which disarms the wake loop plugin-side)
 * and consumes the submit, so the word never becomes a model turn and costs no tokens or
 * compute. Every other submit returns false and falls through to the host unchanged.
 */
import { parseWorkTrigger } from "../core/parse.ts"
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
  readonly toast: (options: ToastOptions) => void
  readonly toastError: (title: string, error: unknown, sessionID?: string) => void
}

/** Named command the host's return-key binding dispatches; no binding of its own. */
export const WORK_STOP_COMMAND_ID = "input.submit"
/** Host command that clears text, extmarks and the prompt store. */
export const PROMPT_CLEAR_COMMAND_ID = "prompt.clear"

export const createWorkStopCommand = (deps: WorkStopDeps) => ({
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
    if (parseWorkTrigger(editor.plainText) !== "stop") return false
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
  },
})
