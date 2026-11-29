/**
 * The standalone render scripts paint the shipped goal TUI for manual review. They used to carry
 * fixtures for the loop rail, iteration pips and the "copy summary" affordance; those fixtures must
 * not creep back now that the loop sections are gone. This is a fixture-source guard, complementary to
 * the render smoke tests which assert the frames still paint.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const RENDER_DIR = join(ROOT, "script", "render")
const scripts = readdirSync(RENDER_DIR).filter((name) => name.endsWith(".tsx"))
const sourceOf = (name: string): string => readFileSync(join(RENDER_DIR, name), "utf8")

const RETIRED_FIXTURES = ["loopEnabled", "loopHistory", "LoopSection", "onCopySummary", "loopCompact"] as const

describe("render scripts carry no retired loop fixtures", () => {
  test("the scan covers every render script and each is still a real render harness", () => {
    expect(scripts.length).toBeGreaterThanOrEqual(5)
    for (const name of scripts) {
      const source = sourceOf(name)
      expect(source.length, `${name} must be readable`).toBeGreaterThan(100)
      expect(source, `${name} must still mount a component`).toContain("testRender")
      expect(source.toLowerCase(), `${name} must still paint goal surfaces`).toContain("goal")
    }
  })

  test("no render script mentions a retired loop fixture or component", () => {
    for (const name of scripts) {
      const source = sourceOf(name)
      for (const token of RETIRED_FIXTURES) {
        expect(source.includes(token), `${name} still carries ${token}`).toBe(false)
      }
    }
  })
})
