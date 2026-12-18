/**
 * The bare `stop` control word: only exactly `stop` in the main session composer (an unnamed
 * base-mode textarea, not shell mode) clears the draft and calls the stop RPC; every other
 * submit falls through to the host and no model turn is ever created for the control word.
 */
import { describe, expect, test } from "bun:test"
import { createWorkStopCommand, PROMPT_CLEAR_COMMAND_ID, WORK_STOP_COMMAND_ID, type FocusedEditor, type WorkStopDeps } from "../../src/tui/work-stop.ts"

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const setup = (overrides: Partial<WorkStopDeps> & { editor?: FocusedEditor | null; session?: string } = {}) => {
  const cleared: string[] = []
  const stopped: string[] = []
  const toasts: Array<{ title: string; message: string; variant?: string; sessionID?: string }> = []
  const errors: Array<{ title: string; error: unknown; sessionID?: string }> = []
  const command = createWorkStopCommand({
    sessionID: () => ("session" in overrides ? overrides.session : "ses_1"),
    focusedEditor: () => ("editor" in overrides ? overrides.editor : { id: "", plainText: "stop" }),
    clearPrompt: () => cleared.push("clear"),
    stopWork: async (sessionID) => {
      stopped.push(sessionID)
      return { stopped: true }
    },
    toast: (options) => toasts.push(options),
    toastError: (title, error, sessionID) => errors.push({ title, error, sessionID }),
    ...overrides,
  })
  return { command, cleared, stopped, toasts, errors }
}

describe("the TUI stop control word", () => {
  test("the host command ids are named once and pinned as the host contract", () => {
    // The layer joins `input.submit` and clears the composer through `prompt.clear`; both call
    // sites import these constants so a host rename is one edit, never a silent drift.
    expect(WORK_STOP_COMMAND_ID).toBe("input.submit")
    expect(PROMPT_CLEAR_COMMAND_ID).toBe("prompt.clear")
    expect(setup().command.id).toBe(WORK_STOP_COMMAND_ID)
  })

  test("exactly stop in the main prompt clears the draft, stops over RPC and consumes the submit", async () => {
    const { command, cleared, stopped, toasts } = setup()
    expect(command.run()).toBeUndefined()
    expect(cleared).toEqual(["clear"])
    expect(stopped).toEqual(["ses_1"])
    await flush()
    expect(toasts).toEqual([{ title: "Work loop", message: "Stopped. No further wakes.", variant: "success", sessionID: "ses_1" }])
  })

  test("the current host prompt shape (auto id, role prompt trait) intercepts too", async () => {
    // Hosts since the textarea auto-id change stamp the main prompt "textarea-1" with
    // traits.role "prompt"; the legacy empty-id shape alone would fall through to the model.
    const { command, cleared, stopped, toasts } = setup({ editor: { id: "textarea-1", plainText: "stop", traits: { role: "prompt" } } })
    expect(command.run()).toBeUndefined()
    expect(cleared).toEqual(["clear"])
    expect(stopped).toEqual(["ses_1"])
    await flush()
    expect(toasts).toEqual([{ title: "Work loop", message: "Stopped. No further wakes.", variant: "success", sessionID: "ses_1" }])
  })

  test("an auto-id textarea without the prompt role, the permission reject box, and shell mode fall through", () => {
    const cases = [
      setup({ editor: { id: "textarea-1", plainText: "stop" } }),
      setup({ editor: { id: "session.permission.reject.message", plainText: "stop", traits: { status: "REJECT" } } }),
      setup({ editor: { id: "textarea-1", plainText: "stop", traits: { role: "prompt", status: "SHELL" } } }),
    ]
    for (const { command, cleared, stopped } of cases) {
      expect(command.run()).toBe(false)
      expect(cleared).toEqual([])
      expect(stopped).toEqual([])
    }
  })

  test("trim and case are forgiven like the server trigger", () => {
    const { command, cleared } = setup({ editor: { id: "", plainText: "  STOP\n" } })
    expect(command.run()).toBeUndefined()
    expect(cleared).toEqual(["clear"])
  })

  test("ordinary text falls through to the host submit untouched", () => {
    for (const text of ["work", "stop now", "please stop", ""]) {
      const { command, cleared, stopped } = setup({ editor: { id: "", plainText: text } })
      expect(command.run()).toBe(false)
      expect(cleared).toEqual([])
      expect(stopped).toEqual([])
    }
  })

  test("outside a session route, in another editor, or in shell mode it does nothing", () => {
    const cases = [
      setup({ session: undefined }),
      setup({ editor: { id: "session.permission.reject.message", plainText: "stop" } }),
      setup({ editor: { id: "", plainText: "stop", traits: { status: "SHELL" } } }),
      setup({ editor: null }),
    ]
    for (const { command, cleared, stopped } of cases) {
      expect(command.run()).toBe(false)
      expect(cleared).toEqual([])
      expect(stopped).toEqual([])
    }
  })

  test("an unarmed loop still clears the word and toasts the honest result", async () => {
    const { command, toasts } = setup({ stopWork: async () => ({ stopped: false }) })
    expect(command.run()).toBeUndefined()
    await flush()
    expect(toasts).toEqual([{ title: "Work loop", message: "Not running.", variant: "info", sessionID: "ses_1" }])
  })

  test("a failed stop is reported as an error toast", async () => {
    const failure = new Error("rpc down")
    const { command, cleared, errors } = setup({ stopWork: async () => Promise.reject(failure) })
    expect(command.run()).toBeUndefined()
    expect(cleared).toEqual(["clear"])
    await flush()
    expect(errors).toEqual([{ title: "Could not stop the work loop", error: failure, sessionID: "ses_1" }])
  })
})
