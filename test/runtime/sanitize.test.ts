/**
 * Retirement guard for reasoning-control sanitizing.
 *
 * `src/core/ui/sanitize.ts` stripped reasoning-control markers from model text before it was
 * shown. The judge-driven goal runtime's TUI surfaces were retired when `/goal` became the
 * host's native command, so the module was deleted with the goal-era UI helpers. The specifier
 * is held in a variable so neither the bundler nor the type checker resolves it at build time:
 * the check is the runtime resolution itself, so restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("reasoning-control sanitizing is retired", () => {
  test("sanitize can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "ui", "sanitize.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})
