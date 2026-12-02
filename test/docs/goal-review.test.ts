/** Pin the /goal review artifact so the hidden-failure analysis cannot silently disappear. */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const reviewPath = join(ROOT, "GOAL-REVIEW.md")

describe("GOAL-REVIEW.md /goal review", () => {
  test("exists and records flow, hidden failures, hygiene and verification", () => {
    expect(existsSync(reviewPath)).toBe(true)
    const text = readFileSync(reviewPath, "utf8")
    for (const section of ["/goal flow", "Hidden failures", "Code hygiene", "Verification"]) {
      expect(text, section).toContain(section)
    }
    // The concrete hidden failure found, and the fix landed, are named.
    expect(text).toContain("executeArming")
    expect(text).toContain("needsDistillation")
    expect(text).toContain("queued")
    expect(text).toContain("bf07cf25")
  })
})
