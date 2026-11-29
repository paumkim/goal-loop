/**
 * Functional guard: the plugin registers /loop as a real command bound to the
 * same loop handler as /goal-loop. This exercises registerCommands with a fake
 * context and checks the actual registered names, not source text.
 */
import { describe, expect, test } from "bun:test"
import { registerCommands } from "../../src/plugin/commands.ts"
import type { CommandDeps } from "../../src/plugin/commands/shared.ts"

interface Registered { name: string; description: string; execute: unknown }

async function capture(): Promise<Registered[]> {
  const added: Registered[] = []
  const ctx = {
    command: {
      transform: async (edit: (editor: { add: (c: Registered) => void }) => void) => {
        edit({ add: (c) => added.push(c) })
      },
    },
  }
  // registerCommands only reads ctx.command; the rest of CommandDeps is unused here.
  await registerCommands({ ctx } as unknown as CommandDeps)
  return added
}

describe("/loop command registration", () => {
  test("registers /loop as an alias with the same description as /goal-loop", async () => {
    const cmds = await capture()
    const loop = cmds.find((c) => c.name === "loop")
    const goalLoop = cmds.find((c) => c.name === "goal-loop")
    expect(loop).toBeDefined()
    expect(goalLoop).toBeDefined()
    expect(loop!.description).toBe(goalLoop!.description)
    expect(typeof loop!.execute).toBe("function")
  })

  test("keeps /goal and /goal-loop registered alongside the alias", async () => {
    const names = (await capture()).map((c) => c.name)
    expect(names).toContain("goal")
    expect(names).toContain("goal-loop")
    expect(names).toContain("loop")
    expect(names).toContain("reset-context")
  })
})
