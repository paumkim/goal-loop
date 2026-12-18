/**
 * Surviving coverage from the retired goal history helpers, plus their retirement guard.
 *
 * `src/core/telemetry/history.ts` rendered the goal verdict trail: context meter, last verdict,
 * relative time, trail window, verdict counts, entry glyphs, verdict glyphs and streak. The
 * judge-driven goal runtime and its TUI surfaces were retired when `/goal` became the host's
 * native command, so the module was deleted. The one helper pinned here still lives: the
 * `nonNegative` clamp was imported from `src/core/ui/format.ts` and is exercised against its
 * former inline oracle. The history specifier is held in a variable so neither the bundler nor
 * the type checker resolves it at build time: the check is the runtime resolution itself, so
 * restoring the module turns the guard red.
 */
import { describe, expect, test } from "bun:test"
import { nonNegative } from "../../src/core/ui/format.ts"

describe("nonNegative", () => {
  test("matches the former inline clamp for finite, negative, non-finite and boundary inputs", () => {
    const oracle = (n: number) => (Number.isFinite(n) ? Math.max(0, n) : 0)
    const cases = [0, -0, 1, -1, 0.5, -0.5, Number.MAX_VALUE, Number.MIN_VALUE, NaN, Infinity, -Infinity]
    for (const n of cases) expect(nonNegative(n)).toBe(oracle(n))
  })
})

describe("goal history is retired", () => {
  test("history can no longer be imported", async () => {
    const specifier = ["..", "..", "src", "core", "telemetry", "history.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow(/Cannot find module/)
  })
})
