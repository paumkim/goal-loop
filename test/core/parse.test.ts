import { describe, expect, test } from "bun:test"
import { parseGoalCommand, parseGoalLoopDirective } from "../../src/core/parse.ts"

describe("parseGoalCommand", () => {
  test("no arguments shows status", () => {
    expect(parseGoalCommand("", 4000)).toEqual({ type: "status" })
    expect(parseGoalCommand("   \n ", 4000)).toEqual({ type: "status" })
  })
  test("clear aliases, case-insensitive", () => {
    for (const word of ["clear", "stop", "off", "reset", "none", "cancel", "CLEAR", " Stop "])
      expect(parseGoalCommand(word, 4000)).toEqual({ type: "clear" })
  })
  test("anything else sets the goal, unquoted and trimmed", () => {
    expect(parseGoalCommand("  all tests pass  ", 4000)).toEqual({ type: "set", condition: "all tests pass" })
    expect(parseGoalCommand('"npm test exits 0"', 4000)).toEqual({ type: "set", condition: "npm test exits 0" })
    expect(parseGoalCommand("stop the server and lint is clean", 4000).type).toBe("set")
  })
  test("a lone unmatched quote is status, not a one-character condition", () => {
    // An unterminated opener (`/goal "`) used to set the condition to the bare quote character.
    for (const quote of ['"', "'", "`"]) expect(parseGoalCommand(quote, 4000)).toEqual({ type: "status" })
  })
  test("enforces the length limit", () => {
    const result = parseGoalCommand("x".repeat(4001), 4000)
    expect(result.type).toBe("invalid")
  })
})

describe("parseGoalLoopDirective", () => {
  test("plain /loop keeps the default (no override)", () => {
    expect(parseGoalLoopDirective("/loop fix the auth tests")).toEqual({ objective: "fix the auth tests" })
    expect(parseGoalLoopDirective("/loop investigate the 12 failing tests")).toEqual({ objective: "investigate the 12 failing tests" })
  })
  test("-<N> and =<N> set a per-run override", () => {
    expect(parseGoalLoopDirective("/loop-188 fix the whole release pipeline")).toEqual({ objective: "fix the whole release pipeline", maxLoops: 188 })
    expect(parseGoalLoopDirective("/loop=3 audit the TUI")).toEqual({ objective: "audit the TUI", maxLoops: 3 })
    expect(parseGoalLoopDirective("/loop-1 x")).toEqual({ objective: "x", maxLoops: 1 })
    expect(parseGoalLoopDirective("/loop-1000 x")).toEqual({ objective: "x", maxLoops: 1000 })
  })
  test("the count is never part of the objective", () => {
    expect(parseGoalLoopDirective("/loop-188 objective 12 things")?.objective).toBe("objective 12 things")
  })
  test("invalid counts are reported, never guessed: abc, 0, 1001, 1.5, -3, empty", () => {
    for (const raw of ["/loop-abc fix it", "/loop-0 fix it", "/loop-1001 fix it", "/loop-1.5 fix it", "/loop--3 fix it", "/loop- fix it", "/loop= fix it"]) {
      const parsed = parseGoalLoopDirective(raw)
      expect(parsed).toBeDefined()
      expect(parsed?.maxLoops).toBeUndefined()
      expect(typeof parsed?.invalidCount).toBe("string")
      expect(parsed?.objective).toBe("fix it")
    }
    expect(parseGoalLoopDirective("/loop-abc fix it")?.invalidCount).toBe("abc")
  })
  test("zero-padded counts are integers in range", () => {
    expect(parseGoalLoopDirective("/loop-007 x")?.maxLoops).toBe(7)
  })
  test("a bare directive parses with an empty objective (status behavior upstream)", () => {
    expect(parseGoalLoopDirective("/loop")).toEqual({ objective: "" })
    expect(parseGoalLoopDirective("/loop   ")).toEqual({ objective: "" })
    expect(parseGoalLoopDirective("/loop-12")).toEqual({ objective: "", maxLoops: 12 })
  })
  test("leading whitespace is tolerated; the directive must otherwise be first", () => {
    expect(parseGoalLoopDirective("  /loop-5 x")?.maxLoops).toBe(5)
    expect(parseGoalLoopDirective("please /loop-5 x")).toBeUndefined()
    expect(parseGoalLoopDirective("/loopy thing")).toBeUndefined()
    expect(parseGoalLoopDirective("/loops thing")).toBeUndefined()
    expect(parseGoalLoopDirective("/goal fix it")).toBeUndefined()
  })
  test("tab after the token still bounds it", () => {
    expect(parseGoalLoopDirective("/loop-12\tfix it")).toEqual({ objective: "fix it", maxLoops: 12 })
  })
})
