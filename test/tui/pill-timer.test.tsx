/**
 * Retirement guard: the ambient goal pill's timer frames.
 *
 * pillModel and the breath helpers were removed from src/core/ui/hud.ts, and the controller/store
 * that produced the snapshots they rendered (src/runtime/controller.ts, src/runtime/store.ts) were
 * deleted with the goal runtime. The composer-top stripe's work idle timer is covered by the
 * work-idle tests, so the two-session pill frames and the verdict-boundary timer continuity this
 * suite pinned have no producer left.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/**
 * Assert that a module retired with the goal machinery can no longer be imported. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time: the
 * check is the runtime resolution itself, so restoring the module turns the guard red.
 */
const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("the ambient goal pill timer is retired", () => {
  test("the pill model and the controller timer that drove it can no longer be imported", async () => {
    await retired("../../src/runtime/controller.ts")
    await retired("../../src/runtime/store.ts")
    expect(Object.keys(Hud)).not.toContain("pillModel")
  })
})
