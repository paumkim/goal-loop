import { describe, expect, test } from "bun:test"
import { TRUNCATION_MARKER, safeCutIndex, truncateChars } from "../src/limits.ts"

/** True when text carries an unpaired UTF-16 surrogate: the corruption a raw code-unit slice can create. */
const hasLoneSurrogate = (text: string): boolean =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

describe("safeCutIndex", () => {
  test("backs off one unit when the cut falls inside a surrogate pair", () => {
    const text = "a😀b" // a=0, high=1, low=2, b=3
    expect(safeCutIndex(text, 1)).toBe(1) // before the pair
    expect(safeCutIndex(text, 2)).toBe(1) // between the halves: drop the high half too
    expect(safeCutIndex(text, 3)).toBe(3) // after the pair
  })

  test("clamps to the string and leaves every other index alone", () => {
    expect(safeCutIndex("abc", -3)).toBe(0)
    expect(safeCutIndex("abc", 99)).toBe(3)
    expect(safeCutIndex("abc", 1)).toBe(1)
    expect(safeCutIndex("", 5)).toBe(0)
  })
})

describe("truncateChars", () => {
  test("keeps short text and marks a long cut within the cap", () => {
    expect(truncateChars("short", 10)).toBe("short")
    const out = truncateChars("x".repeat(20), 10)
    expect(out).toBe(`${"x".repeat(9)}${TRUNCATION_MARKER}`)
    expect(out.length).toBe(10)
  })

  test("never splits a surrogate pair at any budget", () => {
    const text = `😀🚀🧪${"a".repeat(10)}`
    for (let max = 1; max <= text.length + 2; max++) {
      const out = truncateChars(text, max)
      expect(hasLoneSurrogate(out)).toBe(false)
      expect(out.length).toBeLessThanOrEqual(max)
      if (max >= text.length) expect(out).toBe(text)
    }
  })

  test("a cut that would land inside a pair backs off to the marker", () => {
    // max 2 leaves one unit for content: it is the high half, so nothing is kept.
    expect(truncateChars("😀😀😀", 2)).toBe(TRUNCATION_MARKER)
    // max 3 fits the whole first pair.
    expect(truncateChars("😀😀😀", 3)).toBe(`😀${TRUNCATION_MARKER}`)
  })
})
