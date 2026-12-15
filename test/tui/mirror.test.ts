/**
 * Retirement guard: the goal snapshot mirror.
 *
 * createGoalMirror and mirrorEnabledForEnv (src/core/judging/mirror.ts) were deleted with the goal machinery: the mirror file bridged a dead RPC bus to the HUD pill, and the stripped TUI has neither the pill nor the mirror. The surviving wire parsers and pill helpers are pinned by their own tests.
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

describe("the goal snapshot mirror is retired", () => {
  test("the deleted modules can no longer be imported", async () => {
    await retired("../../src/core/judging/mirror.ts")
  })
})
