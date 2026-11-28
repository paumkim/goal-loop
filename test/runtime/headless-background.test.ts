import { describe, expect, test } from "bun:test"
import { BackgroundTracker, headlessReportName, headlessReportNameFromText, headlessToolSignal, type HeadlessToolEvent } from "../../src/runtime/background.ts"

const toolEvent = (over: Partial<HeadlessToolEvent> = {}): HeadlessToolEvent => ({
  tool: "headless_run",
  sessionID: "ses_owner",
  input: { name: "rubric-core", background: true },
  status: "completed",
  ...over,
})

describe("headless background tool recognition", () => {
  test("a completed background dispatch starts a pending worker for every dispatch tool", () => {
    expect(headlessToolSignal(toolEvent())).toEqual({ sessionID: "ses_owner", name: "rubric-core", started: true })
    for (const tool of ["headless_prompt", "headless_wait"]) {
      expect(headlessToolSignal(toolEvent({ tool }))).toEqual({ sessionID: "ses_owner", name: "rubric-core", started: true })
    }
  })

  test("foreground calls, failed calls, other tools and nameless calls are not workers", () => {
    expect(headlessToolSignal(toolEvent({ input: { name: "rubric-core" } }))).toBeUndefined()
    expect(headlessToolSignal(toolEvent({ status: "error" }))).toBeUndefined()
    expect(headlessToolSignal(toolEvent({ tool: "headless_start" }))).toBeUndefined()
    expect(headlessToolSignal(toolEvent({ tool: "headless_status" }))).toBeUndefined()
    expect(headlessToolSignal(toolEvent({ input: { background: true } }))).toBeUndefined()
    expect(headlessToolSignal(toolEvent({ input: "name=rubric-core" }))).toBeUndefined()
  })

  test("a completed stop settles the named worker", () => {
    expect(headlessToolSignal(toolEvent({ tool: "headless_stop", input: { name: "rubric-core" } }))).toEqual({
      sessionID: "ses_owner",
      name: "rubric-core",
      started: false,
    })
    expect(headlessToolSignal(toolEvent({ tool: "headless_stop", input: { name: "rubric-core", background: true } }))?.started).toBe(false)
  })

  test("a settled report name is read from either prompt-hook metadata shape", () => {
    const metadata = { headless: "rubric-core", status: "idle" }
    expect(headlessReportName(metadata)).toBe("rubric-core")
    expect(headlessReportName({ status: "idle" })).toBeUndefined()
    expect(headlessReportName({ headless: 42 })).toBeUndefined()
    expect(headlessReportName(undefined)).toBeUndefined()
  })

  test("the injected report header settles a child when metadata is not surfaced", () => {
    const header = 'Headless instance "rubric-core" finished with status idle (elapsedMs: 1234, tools: none).'
    expect(headlessReportNameFromText(header + "\n\nfinal text")).toBe("rubric-core")
    expect(headlessReportNameFromText(`agent quoted: ${header}`)).toBeUndefined()
    expect(headlessReportNameFromText("Headless instance \"rubric-core\" is still running")).toBeUndefined()
    expect(headlessReportNameFromText(undefined)).toBeUndefined()
  })
})

describe("headless work in the background tracker", () => {
  test("pending headless children count as workers for the dispatching session only", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined })
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })

    tracker.noteHeadless("ses_owner", "rubric-core")
    tracker.noteHeadless("ses_owner", "rubric-tui")
    tracker.noteHeadless("ses_other", "rubric-other")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 2, shells: 0 })
    expect(await tracker.busy("ses_other")).toEqual({ subagents: 1, shells: 0 })
    expect(tracker.headlessCount("ses_owner")).toBe(2)

    tracker.settleHeadless("ses_owner", "rubric-core")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 1, shells: 0 })
    tracker.settleHeadless("ses_owner", "rubric-tui")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })
    // A replayed or late report cannot make the count negative or affect another session.
    tracker.settleHeadless("ses_owner", "rubric-tui")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })
    expect(await tracker.busy("ses_other")).toEqual({ subagents: 1, shells: 0 })
  })

  test("headless work adds to local subagents and shells, and a stop drops only the stopped child", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined })
    tracker.executionStarted("ses_worker")
    tracker.sessionCreated("ses_worker", "ses_owner")
    tracker.shellCreated("sh-1", "running", "ses_owner")
    tracker.noteHeadless("ses_owner", "rubric-core")
    tracker.noteHeadless("ses_owner", "rubric-tui")
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 3, shells: 1 })

    const stop = headlessToolSignal(toolEvent({ tool: "headless_stop", input: { name: "rubric-core" } }))
    expect(stop).toBeDefined()
    tracker.settleHeadless(stop!.sessionID, stop!.name)
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 2, shells: 1 })
  })

  test("deleting the owner session forgets its headless children", async () => {
    const tracker = new BackgroundTracker({ parentOf: async () => undefined })
    tracker.noteHeadless("ses_owner", "rubric-core")
    tracker.sessionDeleted("ses_owner")
    expect(tracker.headlessCount("ses_owner")).toBe(0)
    expect(await tracker.busy("ses_owner")).toEqual({ subagents: 0, shells: 0 })
  })
})
