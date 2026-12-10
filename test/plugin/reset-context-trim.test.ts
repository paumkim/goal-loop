import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { repository, context, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

const recent = "[User]: earlier question\n\n[Assistant]: earlier answer"
const checkpointMessage = (): any => ({
  role: "user",
  content: [
    {
      type: "text",
      text:
        `<conversation-checkpoint>\nTreat it as historical context.\n\n<summary>\nrecap line\n</summary>\n\n` +
        `<recent-context>\n${recent}\n</recent-context>\n</conversation-checkpoint>`,
    },
  ],
})

describe("context hook minimizes a reset checkpoint", () => {
  test("on the first turn after reset, checkpoint loses verbatim <recent-context>, keeps <summary>, stays a valid user checkpoint", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Mark the session via the agent-callable reset tool, then run the reset compaction.
      const tool = calls.tools.find((t: any) => t.name === "goal_reset_context")
      await tool.execute({ recap: "recap line" }, { sessionID: "ses_1" })
      const compaction: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(compaction)
      expect(compaction.result.metadata).toEqual({ recent: "" })

      const event: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [checkpointMessage()], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages.length).toBe(1)
      const text = event.messages[0].content[0].text
      expect(text).toContain("<summary>\nrecap line\n</summary>")
      expect(text).toContain("<conversation-checkpoint>")
      expect(text).toContain("</conversation-checkpoint>")
      expect(text).not.toContain("earlier question")
      expect(text).not.toContain("earlier answer")
      expect(event.messages[event.messages.length - 1].role).toBe("user")

      // One-shot: a later ordinary turn keeps checkpoint history untouched.
      const later: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [checkpointMessage()], tools: {}, options: {} }
      await hooks.context!(later)
      expect(later.messages[0].content[0].text).toContain("earlier question")
    } finally {
      await dispose?.()
    }
  })

  test("an ordinary turn without reset never trims checkpoint recent-context", async () => {
    const { ctx, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [checkpointMessage()], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages[0].content[0].text).toContain("earlier question")
    } finally {
      await dispose?.()
    }
  })
})
