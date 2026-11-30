import { describe, expect, test } from "bun:test"
import { PLANNED_CONDITION_MAX_CHARS, needsDistillation, parsePlanReply } from "../../src/core/judging/planner.ts"

const plan = "Reply briefly.\nSCOPE: trivial"

describe("parsePlanReply plain-line replies", () => {
  test("braces inside a plain condition are kept verbatim, never scanned as a JSON plan", () => {
    expect(parsePlanReply(`Sure {here is the plan}:\n${plan}`)).toEqual({
      text: "Sure {here is the plan}:\nReply briefly.",
      scope: "trivial",
    })
  })

  test("the last SCOPE line is the only structured part and wins on duplicates", () => {
    expect(parsePlanReply(`${plan}\nReply briefly again.\nSCOPE: code`)).toEqual({
      text: "Reply briefly.\nSCOPE: trivial\nReply briefly again.",
      scope: "code",
    })
    // The scope line is extracted from anywhere in the reply, leaving only the condition text.
    expect(parsePlanReply("SCOPE: code\nReply briefly.")).toEqual({ text: "Reply briefly.", scope: "code" })
  })

  test("a fenced condition yields the text inside the fence", () => {
    expect(parsePlanReply("```\nReply briefly.\n```\nSCOPE: code")).toEqual({ text: "Reply briefly.", scope: "code" })
  })

  test("a runaway condition is bounded", () => {
    const huge = "x".repeat(5_000)
    const parsed = parsePlanReply(`${huge}\nSCOPE: code`)
    expect(parsed?.text.length).toBe(PLANNED_CONDITION_MAX_CHARS)
    expect(parsed?.scope).toBe("code")
  })
})

describe("needsDistillation", () => {
  test("a single-line goal under the skip ceiling needs no child", () => {
    expect(needsDistillation("Reply briefly.")).toBe(false)
  })

  test("pasted structure forces distillation even on a short body", () => {
    expect(needsDistillation("Reply briefly.\r\nwith a second line")).toBe(true)
    expect(needsDistillation("```\nReply briefly.\n```")).toBe(true)
    expect(needsDistillation("<raw>Reply briefly.</raw>")).toBe(true)
    expect(needsDistillation("x".repeat(241))).toBe(true)
  })
})
