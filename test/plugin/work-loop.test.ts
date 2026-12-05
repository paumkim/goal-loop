import { describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { CARE_PROMPT, parseWorkTrigger } from "../../src/core/parse.ts"
import { WORK_RECAP, WORK_WAKE_PROMPT, handleWorkDirective } from "../../src/plugin/goal-loop/work-directive.ts"
import { repository, context } from "./helpers"

describe("parseWorkTrigger (exact typed trigger)", () => {
  test("bare work starts and bare stop stops, forgiving trim and case", () => {
    expect(parseWorkTrigger("work")).toBe("start")
    expect(parseWorkTrigger("  Work\n")).toBe("start")
    expect(parseWorkTrigger("STOP")).toBe("stop")
  })

  test("ordinary sentences containing the words are not triggers", () => {
    expect(parseWorkTrigger("work on the parser")).toBeUndefined()
    expect(parseWorkTrigger("please stop that")).toBeUndefined()
    expect(parseWorkTrigger("workshop")).toBeUndefined()
    expect(parseWorkTrigger("")).toBeUndefined()
  })

  test("CARE_PROMPT is the careful-agent cycle, verbatim at the seams", () => {
    expect(CARE_PROMPT.startsWith("You are a careful coding agent working in the current repository.")).toBe(true)
    expect(CARE_PROMPT).toContain("find one safe, high-value improvement yourself")
    expect(CARE_PROMPT).toContain("Clearly distinguish verified facts from assumptions.")
  })

  test("the reset recap fits the goal_reset_context cap (10 lines / 600 chars)", () => {
    expect(WORK_RECAP.split("\n").length).toBeLessThanOrEqual(10)
    expect([...WORK_RECAP].length).toBeLessThanOrEqual(600)
  })

  test("the wake prompt carries the idle gate, the reset step, and the full cycle", () => {
    expect(WORK_WAKE_PROMPT).toContain("every 1 minute")
    expect(WORK_WAKE_PROMPT).toContain("less than 1 minute ago, end the turn")
    expect(WORK_WAKE_PROMPT).toContain("goal_reset_context")
    expect(WORK_WAKE_PROMPT).toContain(CARE_PROMPT)
  })
})

describe("handleWorkDirective", () => {
  test("a nested headless worker never arms its own loop", async () => {
    const event: any = { sessionID: "ses_child", prompt: { text: "work" } }
    expect(await handleWorkDirective(event, { nestedHeadless: true })).toBe(false)
    expect(event.prompt.text).toBe("work")
  })

  test("non-trigger prompts pass through untouched", async () => {
    const event: any = { sessionID: "ses_1", prompt: { text: "work harder" } }
    expect(await handleWorkDirective(event, { nestedHeadless: false })).toBe(false)
    expect(event.prompt.text).toBe("work harder")
  })
})

describe("the prompt hook triggers on bare `work`", () => {
  const withPromptHook = async (fn: (hooks: any) => Promise<void>) => {
    const { ctx, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      await fn(hooks)
    } finally {
      await dispose?.()
    }
  }

  test("`work` is rewritten to arm the automation, reset, and end the turn", async () => {
    await withPromptHook(async (hooks) => {
      const event: any = { sessionID: "ses_1", prompt: { text: "work" } }
      await hooks.prompt(event)
      expect(event.prompt.text).toContain("Work Loop")
      expect(event.prompt.text).toContain("every 1 minute")
      expect(event.prompt.text).toContain("ses_1")
      expect(event.prompt.text).toContain("goal_reset_context")
      expect(event.prompt.text).toContain("End the turn immediately")
      // The cycle prompt rides inside the wake automation text the agent is told to create.
      expect(event.prompt.text).toContain("careful coding agent")
    })
  })

  test("`stop` is rewritten to delete the wake automation", async () => {
    await withPromptHook(async (hooks) => {
      const event: any = { sessionID: "ses_1", prompt: { text: "stop" } }
      await hooks.prompt(event)
      expect(event.prompt.text).toContain("delete any named \"Work Loop\"")
      expect(event.prompt.text).toContain("ses_1")
    })
  })

  test("an ordinary prompt is left alone", async () => {
    await withPromptHook(async (hooks) => {
      const event: any = { sessionID: "ses_1", prompt: { text: "work on the parser" } }
      await hooks.prompt(event)
      expect(event.prompt.text).toBe("work on the parser")
    })
  })
})
