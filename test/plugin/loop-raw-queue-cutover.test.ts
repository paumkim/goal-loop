/**
 * Retirement guard for the raw `/loop` directive: the prompt hook no longer rewrites it
 * or starts anything, so it reaches the model as the plain text the user typed.
 */
import { describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { context, repository } from "./helpers"

describe("raw /loop is plain text", () => {
  test("the prompt hook leaves the directive untouched and arms nothing", async () => {
    const { ctx, hooks, storage, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event = { sessionID: "ses_1", messageID: "msg_1", prompt: { text: "/loop inspect the parser" }, metadata: {}, delivery: "steer" }
      await hooks.prompt!(event)
      expect(event.prompt.text).toBe("/loop inspect the parser")
      expect(storage.has("goal/v1/ses_1")).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      await dispose?.()
    }
  })
})
