import { describe, expect, test } from "bun:test"
import { handleTabDirective } from "../../src/plugin/goal-loop/tab-directive.ts"

describe("@tab prompt directive (server fallback)", () => {
  const fakeLog = { info() {}, warn() {}, error() {}, debug() {} }

  test("hands the task to the new tab and rewrites the prompt to a one-line notice without the task text", async () => {
    const seen: Array<{ sessionID: string; title: string; prompt: string }> = []
    const event = { sessionID: "ses_caller", prompt: { text: "@tab fix the parser bug\nand add a regression test" } }
    const handled = await handleTabDirective(event, {
      log: fakeLog,
      startTab: async (input) => {
        seen.push(input)
        return { id: "ses_new_tab", title: input.title }
      },
    })
    expect(handled).toBe(true)
    expect(seen).toEqual([{ sessionID: "ses_caller", title: "fix the parser bug", prompt: "fix the parser bug\nand add a regression test" }])
    // The task itself must not enter this session's context: only the notice naming the tab remains.
    expect(event.prompt.text).toContain("ses_new_tab")
    expect(event.prompt.text).toContain("fix the parser bug")
    expect(event.prompt.text).not.toContain("regression test")
    expect(event.prompt.text).toContain("do not work on the task here")
  })

  test("ordinary prompts are left untouched and no tab is started", async () => {
    let calls = 0
    for (const text of ["fix the parser bug", "please @tab this later", "@table docs"]) {
      const event = { sessionID: "ses_caller", prompt: { text } }
      expect(await handleTabDirective(event, { startTab: async () => { calls++; return { id: "ses_x", title: "x" } } })).toBe(false)
      expect(event.prompt.text).toBe(text)
    }
    expect(calls).toBe(0)
  })

  test("a bare @tab rewrites to usage and creates nothing", async () => {
    let calls = 0
    const event = { sessionID: "ses_caller", prompt: { text: "@tab" } }
    expect(await handleTabDirective(event, { startTab: async () => { calls++; return { id: "ses_x", title: "x" } } })).toBe(true)
    expect(calls).toBe(0)
    expect(event.prompt.text).toContain("@tab needs a task")
  })

  test("probe (read-only) mode consumes the directive and creates nothing", async () => {
    let calls = 0
    const event = { sessionID: "ses_caller", prompt: { text: "@tab fix it" } }
    expect(await handleTabDirective(event, { probe: true, startTab: async () => { calls++; return { id: "ses_x", title: "x" } } })).toBe(true)
    expect(calls).toBe(0)
    expect(event.prompt.text).toContain("probe")
    expect(event.prompt.text).not.toContain("fix it")
  })

  test("a failed start rewrites to a failure notice instead of throwing, without echoing the task", async () => {
    const warnings: string[] = []
    const event = { sessionID: "ses_caller", prompt: { text: "@tab secret multi step task" } }
    const handled = await handleTabDirective(event, {
      log: { info() {}, warn(message: string) { warnings.push(message) }, error() {}, debug() {} },
      startTab: async () => { throw new Error("host busy") },
    })
    expect(handled).toBe(true)
    expect(event.prompt.text).toContain("could not start a live tab")
    expect(event.prompt.text).toContain("host busy")
    expect(event.prompt.text).not.toContain("secret multi step task")
    expect(warnings.some((line) => line.includes("@tab directive failed"))).toBe(true)
  })
})
