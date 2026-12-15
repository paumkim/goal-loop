/**
 * Retirement guard for the two `/loop` admission paths: neither the command surface nor
 * the legacy test seam can arm a goal from a `/loop` prompt any more.
 */
import { describe, expect, test } from "bun:test"
import { registerCommands } from "../../src/plugin/commands.ts"
import type { CommandDeps } from "../../src/plugin/commands/shared.ts"

async function registered(options: Record<string, unknown>): Promise<string[]> {
  const names: string[] = []
  const ctx = {
    options,
    command: { transform: async (edit: (editor: { add: (c: { name: string }) => void }) => void) => edit({ add: (c) => names.push(c.name) }) },
  }
  await registerCommands({ ctx } as unknown as CommandDeps)
  return names
}

describe("/loop admits nothing", () => {
  test("no /loop command is registered, not even behind the legacy seam", async () => {
    expect(await registered({})).toEqual(["reset-context"])
    expect(await registered({ legacyCommands: true })).toEqual(["goal", "reset-context"])
  })
})
