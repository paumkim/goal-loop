import { describe, expect, test } from "bun:test"
import { PLAN_SKIP_MAX_CHARS, PLANNED_CONDITION_MAX_CHARS, needsDistillation, parsePlanReply, planGoalRequest, provenanceLine } from "../../src/core/judging/planner.ts"
import { directive, DELEGATE_VERDICT } from "../../src/core/prompts.ts"
import type { CommitPolicy } from "../../src/core/foundation/types.ts"

describe("arm-time planner", () => {
  const coord: CommitPolicy = { required: true, branch: "dev", mode: "coordinator", reason: "test", coordinatorBin: "packages/coordinator/bin/coordinator", worktreeDir: "worktree" }

  test("the request carries its own role contract plus the raw body", () => {
    const raw = "simple reply back."
    const text = planGoalRequest(raw)
    expect(text).toContain(raw)
    expect(text).toContain("<raw>")
    // The arm-time plan runs on the shared evaluator child, so the generation itself must carry the planner role.
    expect(text).toContain("You convert a raw goal request into one concise, self-contained condition")
    expect(text).toContain("Reply with exactly two lines and nothing else. Line 1 is the condition. Line 2 is the scope:")
    expect(text).toContain("SCOPE: trivial or code")
    expect(text).not.toContain('{"condition":')
    expect(text.length).toBeLessThan(2_000)
  })

  test("parsePlanReply reads a plain condition plus a trailing scope line", () => {
    expect(parsePlanReply("Give a short reply.\nSCOPE: trivial")).toEqual({ text: "Give a short reply.", scope: "trivial" })
    expect(parsePlanReply("Fix the tests.\nSCOPE: code")).toEqual({ text: "Fix the tests.", scope: "code" })
    // A missing scope is code, not trivial: the judge must not accept a direct answer for a goal that needed work.
    expect(parsePlanReply("Give a short reply.")).toEqual({ text: "Give a short reply.", scope: "code" })
    expect(parsePlanReply("Fix the tests.\nscope: CODE")).toEqual({ text: "Fix the tests.", scope: "code" })
  })

  test("parsePlanReply tolerates a fence and rejects an empty condition", () => {
    expect(parsePlanReply("```\nReply briefly.\nSCOPE: trivial\n```")).toEqual({ text: "Reply briefly.", scope: "trivial" })
    expect(parsePlanReply("   \nSCOPE: code")).toBeUndefined()
    expect(parsePlanReply("SCOPE: code")).toBeUndefined()
    expect(parsePlanReply("")).toBeUndefined()
  })

  test("parsePlanReply bounds a runaway condition", () => {
    const huge = "x".repeat(5_000)
    expect(parsePlanReply(`${huge}\nSCOPE: code`)?.text.length).toBe(PLANNED_CONDITION_MAX_CHARS)
  })

  test("the planner caps never split a surrogate pair", () => {
    const condition = "x".repeat(PLANNED_CONDITION_MAX_CHARS - 1) + "\u{1F600}" + "tail"
    expect(parsePlanReply(`${condition}\nSCOPE: code`)?.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    const line = provenanceLine("fix it", "x".repeat(499) + "\u{1F600}" + "tail")
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  test("needsDistillation skips short unstructured goals and forces pasted bodies", () => {
    expect(needsDistillation("fix the parser")).toBe(false)
    expect(needsDistillation("   ")).toBe(false)
    expect(needsDistillation("x".repeat(PLAN_SKIP_MAX_CHARS))).toBe(false)
    expect(needsDistillation("x".repeat(PLAN_SKIP_MAX_CHARS + 1))).toBe(true)
    expect(needsDistillation("line one\nline two")).toBe(true)
    expect(needsDistillation("```\nconst x = 1\n```")).toBe(true)
    expect(needsDistillation("<raw>pasted context</raw>")).toBe(true)
  })

  test("provenanceLine keeps only one bounded line when the words differ", () => {
    const prefix = "Original request (provenance only): "
    expect(provenanceLine("fix the parser", "fix the parser")).toBe("")
    expect(provenanceLine("fix the parser", "  fix the parser  ")).toBe("")
    expect(provenanceLine("fix the parser", "  ")).toBe("")
    expect(provenanceLine("fix the parser", "pasted\n notes   for the parser")).toBe(`${prefix}pasted notes for the parser`)
    expect(provenanceLine("fix the parser", "x".repeat(5_000))).toBe(`${prefix}${"x".repeat(500)}`)
    expect(provenanceLine("fix the parser", "x".repeat(5_000)).split("\n")).toHaveLength(1)
  })

  test("a planned directive drops the fuzzy SPEC and coordinator essays", () => {
    const text = directive("simple reply back.", coord, true)
    expect(text).toContain("<goal>")
    expect(text).toContain("simple reply back.")
    expect(text).toContain(DELEGATE_VERDICT)
    expect(text).not.toContain("Fuzzy request")
    expect(text).not.toContain("SPEC.md")
    expect(text).not.toContain("Coordinator repo. Before editing")
    expect(text).not.toContain("wt/<slug>")
    expect(text).not.toContain("`dev` branch")
    expect(text.length).toBeLessThan(1_000)
  })

  test("an unplanned directive keeps the old heuristics", () => {
    const text = directive("simple reply back.", coord)
    expect(text).toContain("Fuzzy request")
    expect(text).toContain("Coordinator repo. Before editing")
  })
})
