/**
 * Retirement guard for /goal planning. The planner agent, its prompt, the shared harness child it ran on
 * and the whole "plan then arm the goal" pipeline are deleted: `/goal` is the host's native command, so
 * the plugin's prompt hook must treat a `/goal ...` body as ordinary text and spawn no child session for
 * it. The host-child module must be gone rather than merely unwired.
 */
import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { context, repository, settle, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

describe("/goal planning is retired", () => {
  test("a /goal prompt spawns no planner child and sends no prompt", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const event: any = { sessionID: "ses_1", messageID: "msg_1", prompt: { text: "/goal make the parser correct" }, metadata: {}, delivery: "steer" }
      await hooks.prompt!(event)
      await settle()
      expect(event.prompt.text).toBe("/goal make the parser correct")
      expect(calls.creates).toEqual([])
      expect(calls.prompts).toEqual([])
    } finally {
      await dispose?.()
    }
  })

  test("the host-child module cannot be imported", async () => {
    const retired = ["..", "..", "src", "plugin", "host-child.ts"].join("/")
    const loaded = await import(retired).then(() => true, () => false)
    expect(loaded).toBe(false)
  })
})
