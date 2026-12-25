import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin from "../../index.ts"
import { adShapeRule } from "../../src/core/prompts/policy.ts"
import { coordinatorRepository, context, cleanupRepositories } from "./helpers"
/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = []
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true })
})
afterAll(cleanupRepositories)

describe("the standing coordinator activation rule", () => {
  test("a worker in a coordinator repo gets the claim-before-edit flow with no goal and the reminder off", async () => {
    const directory = coordinatorRepository()
    const { ctx, hooks } = context(directory) // no /goal armed, systemReminder defaults off
    const dispose = await (plugin as any).setup(ctx)
    try {
      const activate = async (sessionID: string) => {
        const event = { sessionID, agent: "build", model: {}, system: [] as any[], messages: [], tools: {}, options: {} }
        await hooks.context!(event)
        return event.system.map((part: any) => part.text).join("\n")
      }
      const first = await activate("ses_w1")
      expect(first).toContain("Coordinator repo. Claim only when you are about to change files in the repo")
      expect(first).toContain("A greeting, question or read-only check needs no claim")
      expect(first).toContain("coordinator claim <goal-slug>")
      expect(first).toContain("work only there")
      expect(first).toContain("submit")
      expect(first).toContain("Never commit to dev/main directly.")
      // Not a one-shot: the same standing rule rides every later activation of the worker.
      expect(await activate("ses_w1")).toBe(first)
    } finally {
      await dispose?.()
    }
  })

  test("a directory with no git repository gets no lease rule", async () => {
    const directory = mkdtempSync(join(tmpdir(), "goal-nogit-"))
    scratchDirs.push(directory)
    // The workspace generator now creates a repository by default: this case is the
    // explicit opt-out that keeps the runtime-only startup.
    const previous = process.env.GOAL_LOOP_NO_GIT_INIT
    process.env.GOAL_LOOP_NO_GIT_INIT = "1"
    try {
      const { ctx, hooks } = context(directory)
      const dispose = await (plugin as any).setup(ctx)
      try {
        const event = { sessionID: "ses_w", agent: "build", model: {}, system: [] as any[], messages: [], tools: {}, options: {} }
        await hooks.context!(event)
        // No lease rule outside a coordinator repo, and no interpretation rule without a message
        // in context; the standing ad-shape output rule is the only injected entry.
        expect(event.system.map((entry: { text: string }) => entry.text)).toEqual([adShapeRule()])
      } finally {
        await dispose?.()
      }
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_NO_GIT_INIT
      else process.env.GOAL_LOOP_NO_GIT_INIT = previous
    }
  })
})
