/**
 * Retirement guard for the `/goal` command surface: the command module that routed status / clear /
 * invalid bodies around arming is gone, and no option brings it back. `/goal` is the host's native
 * command now, so goal-loop must not register it.
 */
import { describe, expect, test } from "bun:test"
import { registerCommands } from "../../src/plugin/commands.ts"
import type { CommandDeps } from "../../src/plugin/commands/shared.ts"

describe("/goal is not a goal-loop command", () => {
  test("the command module is gone", async () => {
    // Dynamic import through a joined path: a bare specifier would fail the type-check, and reading
    // src/ as text would need a src-read allowlist entry for an absence a real import proves anyway.
    const retired = ["..", "..", "src", "plugin", "goal", "command.ts"].join("/")
    const loaded = await import(retired).then(() => true, () => false)
    expect(loaded).toBe(false)
  })

  test("no option registers /goal or /loop", async () => {
    for (const options of [{}, { legacyCommands: true }]) {
      const names: string[] = []
      const ctx = { options, command: { transform: async (edit: (editor: { add: (c: { name: string }) => void }) => void) => edit({ add: (c) => names.push(c.name) }) } }
      await registerCommands({ ctx } as unknown as CommandDeps)
      expect(names, JSON.stringify(options)).toEqual(["reset-context", "sandbox"])
    }
  })
})
