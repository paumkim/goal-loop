/**
 * Retirement guard for the evaluator/judge pipeline. The judge agent and its shipped system prompt, the
 * harness-owned judge child, the consensus vote and the verdict parsing are all deleted; goal-loop no
 * longer evaluates a goal at all, so setup must register no judge agent and no judge tool, and the
 * harness child module must be gone rather than merely unwired.
 */
import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { context, repository, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

describe("the evaluator/judge pipeline is retired", () => {
  test("setup registers no judge agent or tool", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(calls.agents).toEqual([])
      expect(calls.tools.map((tool: any) => tool.name)).not.toContain("goal_evaluate")
    } finally {
      await dispose?.()
    }
  })

  test("the harness child module cannot be imported", async () => {
    const retired = ["..", "..", "src", "harness.ts"].join("/")
    const loaded = await import(retired).then(() => true, () => false)
    expect(loaded).toBe(false)
  })
})
