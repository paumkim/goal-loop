/**
 * Retirement guard for the OpenCode CLI guide.
 *
 * `src/core/ui/opencode-cli.ts` detected OpenCode CLI conditions and rendered the CLI guide.
 * The judge-driven goal runtime's TUI surfaces were retired when `/goal` became the host's
 * native command, so the module was deleted with the goal-era UI helpers. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time:
 * the check is the runtime resolution itself, so restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"

describe("OpenCode CLI guide is retired", () => {
  test("opencode-cli can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "ui", "opencode-cli.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})
