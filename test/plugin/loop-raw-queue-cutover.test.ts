/** The raw `/loop` directive now starts the same bounded queue loop as the registered command. */
import { describe, expect, test } from "bun:test"
import { handleGoalLoopDirective } from "../../src/plugin/goal-loop/raw-directive.ts"
import type { RawDirectiveDeps } from "../../src/plugin/goal-loop/raw-directive.ts"
import type { QueueStartInput } from "../../src/plugin/goal-loop/queue-adapter.ts"

function harness(nestedHeadless = false) {
  const starts: QueueStartInput[] = []
  const cleared: string[] = []
  const deps = {
    nestedHeadless,
    config: { maxLoops: 5, maxConditionChars: 2000 },
    controller: {
      clear: (id: string) => cleared.push(id),
      onUserPrompt: () => {},
      noteConditionTooLong: () => {},
      noteInvalidLoopCount: () => {},
    },
    handleBareLoop: async () => "update" as const,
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
  return { starts, cleared, run }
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
    const { starts, cleared, run } = harness()
    const { handled } = await run("/loop clear")
    expect(handled).toBe(true)
    expect(cleared).toEqual(["ses_parent"])
    expect(starts).toHaveLength(0)
  });

  test("nested headless still strips the directive without starting a loop", async () => {
    const { starts, run } = harness(true)
    const { handled, text } = await run("/loop build it")
    expect(handled).toBe(true)
    expect(starts).toHaveLength(0)
    expect(text).toBe("build it")
  });
});
