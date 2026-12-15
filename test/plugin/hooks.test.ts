/**
 * Retirement guard for the goal runtime's context shaping. The controller-owned context hook used to
 * strip terminal `<goal-note>` lines, drop the evaluator's own `<goal-evaluation>` self-echo, keep or
 * discard subagent reports depending on a session's goal state, and repair a stripped trailing user
 * turn. That hook is deleted: context now carries only the work-wake slice, the post-reset checkpoint
 * trim, the standing policy/approvals, the tool-availability nudge and the messaging hints. So a
 * goal-grammar message is ordinary history now: the hook must pass it through untouched instead of
 * rewriting it.
 */
import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { context, repository, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

describe("goal context shaping is retired", () => {
  test("goal notes and evaluator echoes stay in context untouched", async () => {
    const { ctx, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const note = { role: "user", content: [{ type: "text", text: "<goal-note final>\nGoal achieved (turn 1).\ndone\n</goal-note>" }] }
      const echo = { role: "user", content: [{ type: "text", text: "<goal-evaluation>\nthe parser is correct\nmet\n</goal-evaluation>" }] }
      const plain = { role: "assistant", content: [{ type: "text", text: "ordinary answer" }] }
      const event: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [note, echo, plain], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages).toEqual([note, echo, plain])
    } finally {
      await dispose?.()
    }
  })
})
