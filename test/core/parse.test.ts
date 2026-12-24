import { describe, expect, test } from "bun:test"
import { deriveTabTitle, parseBool, parseTabDirective, parseWorkTrigger, TAB_TITLE_MAX_CHARS } from "../../src/core/parse.ts"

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

describe("parseTabDirective", () => {
  test("a leading @tab hands the rest of the prompt to the new tab, title derived from it", () => {
    expect(parseTabDirective("@tab fix the parser bug")).toEqual({ prompt: "fix the parser bug", title: "fix the parser bug" })
    expect(parseTabDirective("  @TAB: fix the parser bug")).toEqual({ prompt: "fix the parser bug", title: "fix the parser bug" })
    expect(parseTabDirective("@tab\nfix it\nand add a test")).toEqual({ prompt: "fix it\nand add a test", title: "fix it" })
  })

  test("a bare @tab is the empty directive, never an ordinary prompt", () => {
    expect(parseTabDirective("@tab")).toBe("empty")
    expect(parseTabDirective("  @tab:  ")).toBe("empty")
  })

  test("ordinary text mentioning @tab later, or a longer @word, passes through untouched", () => {
    for (const text of ["", "hello", "please @tab this later", "see @table docs", "@table flip the schema", "mail me @tabby"]) {
      expect(parseTabDirective(text)).toBeUndefined()
    }
  })

  test("the derived title is one collapsed line capped at the title limit", () => {
    expect(deriveTabTitle("fix   the  thing")).toBe("fix the thing")
    expect(deriveTabTitle("first line\nsecond line")).toBe("first line")
    const long = "x".repeat(TAB_TITLE_MAX_CHARS + 20)
    const title = deriveTabTitle(long)
    expect(title.length).toBe(TAB_TITLE_MAX_CHARS)
    expect(title.endsWith("…")).toBe(true)
    expect(parseTabDirective(`@tab ${long}`)).toEqual({ prompt: long, title })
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
