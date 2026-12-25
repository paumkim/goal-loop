/**
 * CONVENTIONS.md carries the contract-surface preflight checklist. It is process, not code:
 * the habits that keep a shared-contract change from burning a full-suite cycle on a
 * predictable failure (exact-set pins, the doc parity parser, cap headroom, claim scope,
 * feedback order). Pin the section so a later trim does not silently drop a habit.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const conventions = readFileSync(join(import.meta.dir, "..", "..", "CONVENTIONS.md"), "utf8")

describe("contract-surface preflight", () => {
  test("CONVENTIONS.md keeps the preflight section and its habits", () => {
    expect(conventions).toContain("## Contract-surface preflight")
    for (const habit of ["exact-set pins", "doc parity parser", "budgets before writing", "whole surface up front", "cheapest-first"]) {
      expect(conventions).toContain(habit)
    }
  })
})
