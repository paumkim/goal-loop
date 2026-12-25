/**
 * Functional guard: only /reset-context and /sandbox are registered. /goal and /loop are retired in
 * favor of the host's native /goal, so neither name may come back. This exercises registerCommands
 * with a fake context and checks the actual registered names, not source text.
 */
import { describe, expect, test } from "bun:test"
import { registerCommands } from "../../src/plugin/commands.ts"
import type { CommandDeps } from "../../src/plugin/commands/shared.ts"

interface Registered { name: string; description: string; execute: unknown }

async function capture(options: Record<string, unknown> = {}): Promise<Registered[]> {
  const added: Registered[] = []
  const ctx = {
    options,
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

describe("command registration", () => {
  test("registers /reset-context and /sandbox only", async () => {
    const cmds = await capture()
    expect(cmds.map((c) => c.name)).toEqual(["reset-context", "sandbox"])
    expect(cmds.every((c) => typeof c.execute === "function")).toBe(true)
  })

  test("does not shadow the host's /goal or bring back /loop", async () => {
    const names = (await capture()).map((c) => c.name)
    expect(names).not.toContain("goal")
    expect(names).not.toContain("loop")
    expect(names).not.toContain("goal-loop")
  })

  test("the retired /goal command is gone, not hidden behind an option", async () => {
    const names = (await capture({ legacyCommands: true })).map((c) => c.name)
    expect(names).toEqual(["reset-context", "sandbox"])
  })
})
