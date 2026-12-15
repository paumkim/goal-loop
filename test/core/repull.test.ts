/**
 * Retirement guard for goal refresh.
 *
 * `src/core/ui/repull.ts` built the goal refresh that re-pulled a snapshot into the UI. The
 * judge-driven goal runtime and its TUI surfaces were retired when `/goal` became the host's
 * native command, so the module was deleted with the goal-era UI helpers. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time:
 * the check is the runtime resolution itself, so restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("goal refresh is retired", () => {
  test("repull can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "ui", "repull.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})
