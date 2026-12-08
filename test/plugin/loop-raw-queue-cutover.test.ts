/** The raw `/loop` directive now starts the same bounded queue loop as the registered command. */
import { describe, expect, test } from "bun:test"
import { handleGoalLoopDirective } from "../../src/plugin/goal-loop/raw-directive.ts"
import type { RawDirectiveDeps } from "../../src/plugin/goal-loop/raw-directive.ts"
import type { QueueStartInput } from "../../src/plugin/goal-loop/queue-adapter.ts"

function harness(nestedHeadless = false, onUserPrompt: () => Promise<void> | void = () => {}, configOverrides: { maxLoops?: number; maxConditionChars?: number } = {}) {
  const starts: QueueStartInput[] = []
  const cleared: string[] = []
  const stopped: string[] = []
  const notes: Array<{ invalid?: string; tooLong?: [number, number] }> = []
  const deps = {
    nestedHeadless,
    config: { maxLoops: 5, maxConditionChars: 2000, ...configOverrides },
    controller: {
      clear: (id: string) => cleared.push(id),
      onUserPrompt,
      noteConditionTooLong: (_id: string, length: number, limit: number) => notes.push({ tooLong: [length, limit] }),
      noteInvalidLoopCount: (_id: string, count: string) => notes.push({ invalid: count }),
    },
    handleBareLoop: async () => "update" as const,
    stopQueueLoop: (id: string) => { stopped.push(id); return true },
    ctx: { location: { directory: "/repo" } },
    startQueueLoop: (input: QueueStartInput) => {
      starts.push(input)
      return { id: "beef1234", decision: { action: "work" as const, reason: "dispatched beef1234" } }
    },
  } as unknown as RawDirectiveDeps
  const run = (text: string) => {
    const event = { sessionID: "ses_parent", prompt: { text } }
    return handleGoalLoopDirective(event, deps).then((handled) => ({ handled, text: event.prompt.text }))
  }
  return { starts, cleared, stopped, notes, run }
}

describe("raw /loop directive queue cutover", () => {
  test("starts a bounded queue loop and strips the directive", async () => {
    const { starts, run } = harness()
    const { handled, text } = await run("/loop-3 build it")
    expect(handled).toBe(true)
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ sessionID: "ses_parent", objective: "build it", cwd: "/repo", maxLoops: 3 })
    expect(text).toContain("Queue loop started")
    expect(text).not.toContain("/loop-3")
  });

  test("clear is a control word, not a loop objective", async () => {
    const { starts, cleared, stopped, run } = harness()
    const { handled } = await run("/loop clear")
    expect(handled).toBe(true)
    expect(cleared).toEqual(["ses_parent"])
    expect(stopped).toEqual(["ses_parent"])
    expect(starts).toHaveLength(0)
  });

  test("nested headless still strips the directive without starting a loop", async () => {
    const { starts, run } = harness(true)
    const { handled, text } = await run("/loop build it")
    expect(handled).toBe(true)
    expect(starts).toHaveLength(0)
    expect(text).toBe("build it")
  });

  test("nested headless clear is recognized, not rewritten to the work text 'clear'", async () => {
    const { starts, cleared, stopped, run } = harness(true)
    const { handled, text } = await run("/loop clear")
    expect(handled).toBe(true)
    expect(starts).toHaveLength(0)
    // A nested worker does not own the loop: it acknowledges but does not clear/stop the owner's queue.
    expect(cleared).toHaveLength(0)
    expect(stopped).toHaveLength(0)
    expect(text).not.toBe("clear")
    expect(text).toContain("acknowledged")
  });

  test("every early-return /loop branch awaits the onUserPrompt durable commit", async () => {
    // The host awaits the prompt hook before admitting the prompt: a fire-and-forget resume commit
    // can land after admission. Each branch returns early, so each must await it itself.
    for (const text of ["/loop clear", "/loop", `/loop ${"x".repeat(2100)}`]) {
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const { run } = harness(false, () => gate)
      const pending = run(text)
      const raced = await Promise.race([
        pending.then(() => "settled" as const),
        new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), 30)),
      ])
      expect(raced).toBe("pending")
      release()
      expect((await pending).handled).toBe(true)
    }
  })

  test("a throwing bridge is reported, not swallowed as a start", async () => {
    const deps = {
      nestedHeadless: false,
      config: { maxLoops: 5, maxConditionChars: 2000 },
      controller: { clear: () => {}, onUserPrompt: () => {}, noteConditionTooLong: () => {}, noteInvalidLoopCount: () => {} },
      handleBareLoop: async () => "update" as const,
      stopQueueLoop: () => true,
      ctx: { location: { directory: "/repo" } },
      startQueueLoop: () => { throw new Error("bridge down") },
    } as unknown as RawDirectiveDeps
    const event = { sessionID: "ses_parent", prompt: { text: "/loop do work" } }
    expect(await handleGoalLoopDirective(event, deps)).toBe(true)
    expect(event.prompt.text).toContain("Could not start")
    expect(event.prompt.text).toContain("bridge down")
  });

  test("an invalid loop count is forwarded and the loop still starts with the default cap", async () => {
    const { starts, notes, run } = harness()
    const { text } = await run("/loop-abc build it")
    expect(notes).toEqual([{ invalid: "abc" }])
    expect(starts).toHaveLength(1)
    expect(starts[0]).toMatchObject({ objective: "build it", maxLoops: 5 })
    expect(text).toContain("Queue loop started")
  });

  test("an invalid loop count on a bare directive is forwarded before the status action", async () => {
    const { starts, notes, run } = harness()
    const { text } = await run("/loop-abc")
    expect(notes).toEqual([{ invalid: "abc" }])
    expect(starts).toHaveLength(0)
    expect(text).toContain("update check")
  });

  test("the condition limit counts code points, not UTF-16 units", async () => {
    // Four astral characters: four code points, eight UTF-16 units. At a limit of five the
    // objective is admitted; a unit-counting check would have refused it at eight.
    const admitted = harness(false, () => {}, { maxConditionChars: 5 })
    await admitted.run("/loop 😀😀😀😀")
    expect(admitted.notes).toEqual([])
    expect(admitted.starts).toHaveLength(1)
  });

  test("an over-long objective is refused with its exact count and leaves the prompt untouched", async () => {
    const { starts, notes, run } = harness(false, () => {}, { maxConditionChars: 3 })
    const { handled, text } = await run("/loop 😀😀😀😀")
    expect(handled).toBe(true)
    expect(notes).toEqual([{ tooLong: [4, 3] }])
    expect(starts).toHaveLength(0)
    expect(text).toBe("/loop 😀😀😀😀")
  });
});
