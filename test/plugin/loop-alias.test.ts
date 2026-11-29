/**
 * Functional guard: /loop is the one registered loop command, bound to the
 * loop handler. The old /goal-loop name is retired, so no second name may be
 * registered. This exercises registerCommands with a fake context and checks
 * the actual registered names, not source text.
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
  test("registers /loop as the only loop command", async () => {
    const cmds = await capture()
    const loop = cmds.find((c) => c.name === "loop")
    expect(loop).toBeDefined()
    expect(cmds.find((c) => c.name === "goal-loop")).toBeUndefined()
    expect(typeof loop!.execute).toBe("function")
  })

  test("keeps /goal and /reset-context registered alongside /loop", async () => {
    const names = (await capture()).map((c) => c.name)
    expect(names).toEqual(["goal", "loop", "reset-context"])
  })
})
