/**
 * Retirement guard for the goal snapshot cache.
 *
 * `src/core/telemetry/entries.ts` held the cached goal snapshot entries: received-at bumping,
 * carried-field preservation, pruning, terminal stamps, session drops and the planning-pull
 * placeholder logic. The judge-driven goal runtime and its planner were retired when `/goal`
 * became the host's native command, so the module was deleted with the rest of the goal
 * telemetry. The specifier is held in a variable so neither the bundler nor the type checker
 * resolves it at build time: the check is the runtime resolution itself, so restoring the
 * module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("goal snapshot cache is retired", () => {
  test("entries can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "telemetry", "entries.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})
