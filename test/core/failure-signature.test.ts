/**
 * The failure-signature machinery (signature building, repeat detection, strategy rotation and the
 * diagnostic artifact) was retired with the goal runtime and judge agents. `normalizeConditionText`
 * survives in the UI formatter, so its byte-for-byte fold stays covered here.
 */
import { describe, expect, test } from "bun:test"
import { normalizeConditionText } from "../../src/core/ui/format.ts"

describe("normalizeConditionText", () => {
  test("matches the canonical fold byte-for-byte, including no-op collapse removal", () => {
    // Independent implementation of the documented fold as it existed in both call sites: the extra
    // whitespace collapse is retained here to prove removing it changed no output.
    const oracle = (value: string) =>
      value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ")
    const cases = [
      "",
      "   ",
      "Iteration 3: ship the thing — verify /check 3! (v2)",
      "a\tb\nc",
      "Café — 日本語 🚀",
      "a  b   c",
      "\u00a0x\u00a0",
      "—",
    ]
    for (const value of cases) expect(normalizeConditionText(value)).toBe(oracle(value))
  })
})
