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
  const started: Array<{ sessionID: string; prompt: string }> = []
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
    startTab: async (sessionID, prompt) => {
      started.push({ sessionID, prompt })
      return { tabID: "ses_new_tab", title: "fix the parser bug" }
    },
    toast: (options) => toasts.push(options),
    toastError: (title, error, sessionID) => errors.push({ title, error, sessionID }),
    ...overrides,
  })
  return { command, cleared, stopped, started, toasts, errors }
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

describe("the TUI @tab trigger", () => {
  const tabEditor = (plainText: string): FocusedEditor => ({ id: "textarea-1", plainText, traits: { role: "prompt" } })

  test("@tab <task> in the main prompt starts a live tab over RPC, clears the draft on success and consumes the submit", async () => {
    const { command, cleared, started, stopped, toasts } = setup({ editor: tabEditor("@tab fix the parser bug") })
    expect(command.run()).toBeUndefined()
    expect(started).toEqual([{ sessionID: "ses_1", prompt: "fix the parser bug" }])
    expect(stopped).toEqual([])
    await flush()
    expect(cleared).toEqual(["clear"])
    expect(toasts).toEqual([{ title: "Live tab", message: 'Started "fix the parser bug" in the background — you stayed in this session.', variant: "success", sessionID: "ses_1" }])
  })

  test("a failed @tab start keeps the draft for a retry and reports an error toast", async () => {
    const failure = new Error("rpc down")
    const { command, cleared, errors } = setup({
      editor: tabEditor("@tab fix the parser bug"),
      startTab: async () => Promise.reject(failure),
    })
    expect(command.run()).toBeUndefined()
    await flush()
    expect(cleared).toEqual([])
    expect(errors).toEqual([{ title: "Could not start a live tab", error: failure, sessionID: "ses_1" }])
  })

  test("a null tab result is a failed start: draft kept, error toast, no clear", async () => {
    const { command, cleared, errors } = setup({
      editor: tabEditor("@tab fix the parser bug"),
      startTab: async () => ({ tabID: null, title: "" }),
    })
    expect(command.run()).toBeUndefined()
    await flush()
    expect(cleared).toEqual([])
    expect(errors).toHaveLength(1)
    expect(errors[0]?.title).toBe("Could not start a live tab")
  })

  test("a bare @tab toasts usage, keeps the draft and consumes the submit without starting a tab", async () => {
    const { command, cleared, started, toasts } = setup({ editor: tabEditor("@tab") })
    expect(command.run()).toBeUndefined()
    expect(started).toEqual([])
    expect(cleared).toEqual([])
    expect(toasts).toEqual([{ title: "Live tab", message: "Usage: @tab <task> — the task runs in a new live tab.", variant: "info", sessionID: "ses_1" }])
  })

  test("a second enter while a start is in flight is consumed without a duplicate tab", async () => {
    let release: ((result: { tabID: string | null; title: string }) => void) | undefined
    const startedPrompts: string[] = []
    const { command } = setup({
      editor: tabEditor("@tab fix the parser bug"),
      startTab: (_sessionID, prompt) => {
        startedPrompts.push(prompt)
        return new Promise((resolve) => { release = resolve })
      },
    })
    expect(command.run()).toBeUndefined()
    expect(command.run()).toBeUndefined()
    expect(startedPrompts).toEqual(["fix the parser bug"])
    release?.({ tabID: "ses_new_tab", title: "fix the parser bug" })
    await flush()
  })

  test("without a wired starter, @tab falls through to the host submit for the server prompt hook", () => {
    const { command, cleared, started } = setup({ editor: tabEditor("@tab fix the parser bug"), startTab: undefined })
    expect(command.run()).toBe(false)
    expect(cleared).toEqual([])
    expect(started).toEqual([])
  })

  test("@tab outside the main prompt, in shell mode, or outside a session route falls through", () => {
    for (const overrides of [
      { editor: { id: "session.permission.reject.message", plainText: "@tab fix it", traits: { status: "REJECT" } } as FocusedEditor },
      { editor: { id: "textarea-1", plainText: "@tab fix it", traits: { role: "prompt", status: "SHELL" } } as FocusedEditor },
      { editor: tabEditor("@tab fix it"), session: undefined },
      { editor: null },
    ]) {
      const { command, cleared, started } = setup(overrides)
      expect(command.run()).toBe(false)
      expect(cleared).toEqual([])
      expect(started).toEqual([])
    }
  })

  test("ordinary text mentioning @tab mid-prompt still submits normally", () => {
    const { command, cleared, started } = setup({ editor: tabEditor("please @tab this later") })
    expect(command.run()).toBe(false)
    expect(cleared).toEqual([])
    expect(started).toEqual([])
  })
})
