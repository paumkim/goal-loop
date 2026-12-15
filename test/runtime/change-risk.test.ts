/**
 * Retirement guard for change risk.
 *
 * `src/core/coordinator/change-risk.ts` classified a change set's risk and rendered the strict
 * gate notice, delegating path collection to the shared changed-paths collector. The
 * judge-driven goal runtime's strict gate was retired when `/goal` became the host's native
 * command, so the module was deleted; `src/core/coordinator/changed-paths.ts` survives and is
 * covered by its own suite. The specifier is held in a variable so neither the bundler nor the
 * type checker resolves it at build time: the check is the runtime resolution itself, so
 * restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("change risk is retired", () => {
  test("change-risk can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "coordinator", "change-risk.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})
