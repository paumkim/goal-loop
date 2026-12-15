/**
 * Retirement guard: the TUI's lazy first-view goal snapshot cache.
 *
 * createSessionCache (src/tui/session-cache.ts) was the TUI's per-session goal-snapshot cache and lazy first-view pull. The stripped TUI polls the surviving `work` RPC method through the setup-scope work timer and no longer caches goal snapshots, so the rejecting-RPC fallback contract this suite drove has no implementation left.
 */
import { describe, expect, test } from "bun:test"

/**
 * Assert that a module retired with the goal machinery can no longer be imported. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time: the
 * check is the runtime resolution itself, so restoring the module turns the guard red.
 */
const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("the TUI's lazy first-view goal snapshot cache is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/tui/session-cache.ts")
  })
})
