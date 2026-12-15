/**
 * Retirement guard: the verdict -> entries-store -> pill intake pipeline.
 *
 * src/core/telemetry/entries.ts (the goal snapshot cache and its applySnapshot transition) and the
 * HUD pillModel that read it were deleted with the goal machinery. The wire narrow that fed the
 * pipeline survives and is pinned by wire.test.ts, so only the store side of the regression this
 * suite covered ("stuck on checking" after a committed verdict) is guarded here.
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

describe("the verdict intake pipeline is retired", () => {
  test("the entries store and the pill model it fed can no longer be imported", async () => {
    await retired("../../src/core/telemetry/entries.ts")
    expect(Object.keys(Hud)).not.toContain("pillModel")
  })
})
