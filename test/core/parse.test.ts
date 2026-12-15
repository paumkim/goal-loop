import { describe, expect, test } from "bun:test"
import { parseBool, parseWorkTrigger } from "../../src/core/parse.ts"

describe("parseWorkTrigger", () => {
  test("matches only the bare trigger words, trimmed and case-insensitive", () => {
    expect(parseWorkTrigger("work")).toBe("start")
    expect(parseWorkTrigger("  WORK \n")).toBe("start")
    expect(parseWorkTrigger("stop")).toBe("stop")
    expect(parseWorkTrigger("Stop")).toBe("stop")
  })

  test("ordinary text containing the words passes through untouched", () => {
    for (const text of ["", "   ", "keep working on the parser", "stop the server", "work on this", "network"]) {
      expect(parseWorkTrigger(text)).toBeUndefined()
    }
  })
})

describe("parseBool", () => {
  test("accepts the canonical spellings, trimmed and case-insensitive", () => {
    for (const value of ["1", "true", "yes", "on", " TRUE "]) expect(parseBool(value)).toBe(true)
    for (const value of ["0", "false", "no", "off", " Off "]) expect(parseBool(value)).toBe(false)
    expect(parseBool(true)).toBe(true)
    expect(parseBool(false)).toBe(false)
  })

  test("unrecognized values are undefined, never a guess", () => {
    for (const value of [undefined, null, 1, 0, {}, [], "", "   ", "maybe", "2"]) expect(parseBool(value)).toBeUndefined()
  })
})
