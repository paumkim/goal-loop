import { describe, expect, test } from "bun:test"
import { BOUNDARY_DROP_FACTOR, BOUNDARY_MIN_TOKENS, COMPACT_COOLDOWN_MS } from "../../src/core/foundation/constants.ts"

// The boundary-compaction constants are the single source of truth shared by the controller
// (evidence checks) and the compactor (request cooldown, minimum size).
// These tests pin the exact values and the relationships the two sides rely on, so an
// edit to one side cannot silently desynchronize the other.

describe("boundary-compaction constants", () => {
  test("pinned values", () => {
    expect(BOUNDARY_MIN_TOKENS).toBe(10_000)
    expect(BOUNDARY_DROP_FACTOR).toBe(0.9)
    expect(COMPACT_COOLDOWN_MS).toBe(120_000)
  })

  test("drop factor is a fraction the landing check can compare against", () => {
    expect(BOUNDARY_DROP_FACTOR).toBeGreaterThan(0)
    expect(BOUNDARY_DROP_FACTOR).toBeLessThan(1)
  })

  test("minimum size is a positive token count", () => {
    expect(Number.isInteger(BOUNDARY_MIN_TOKENS)).toBe(true)
    expect(BOUNDARY_MIN_TOKENS).toBeGreaterThan(0)
  })
})

describe("retired constants", () => {
  test("the compaction-miss retry allowance is not exported", async () => {
    // The miss machinery it tuned is gone; a leftover export would read as a live policy knob.
    const constants = await import("../../src/core/foundation/constants.ts")
    expect("COMPACT_MISS_RETRY" in constants).toBe(false)
  })
})
