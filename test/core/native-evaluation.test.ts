import { describe, expect, test } from "bun:test"
import { nativeEvaluationRequest } from "../../src/core/prompts.ts"
import { EVALUATOR_REPORT_TEMPLATE } from "../../src/core/judging/evaluator-agent.ts"

describe("nativeEvaluationRequest: original goal + parent summary only", () => {
  test("a plain /goal carries the fixed evaluator report template", () => {
    const req = nativeEvaluationRequest({ condition: "fix the parser", summary: "tests pass" })
    expect(req).toContain(EVALUATOR_REPORT_TEMPLATE)
    expect(req).not.toContain("auto-plans the next goal")
  })
  test("a plain /goal carries just the condition and the parent summary", () => {
    const req = nativeEvaluationRequest({ condition: "the parser is correct", summary: "[tool bash] command: bun test\n  output:\n    12 pass 0 fail" })
    expect(req).toContain("<original-goal>")
    expect(req).toContain("<condition>the parser is correct</condition>")
    expect(req).toContain("<parent-summary>")
    expect(req).toContain("12 pass 0 fail")
    expect(req).not.toContain("<objective>")
    expect(req).not.toContain("<iteration>")
    expect(req).not.toContain("<conversation>")
    expect(req).not.toContain("<facts>")
  })

  test("escapes closing tags so a bloated goal cannot break the structure", () => {
    const req = nativeEvaluationRequest({ condition: "do </condition> evil", summary: "x </parent-summary> y" })
    expect(req).toContain("<condition>do <\\/condition> evil</condition>")
    expect(req).toContain("x <\\/parent-summary> y")
  })

  test("a trivial arm plan tells the judge a direct reply is enough, and the nonce changes the prefix", () => {
    const plain = nativeEvaluationRequest({ condition: "reply: hi", summary: "hi" })
    const armed = nativeEvaluationRequest({ condition: "reply: hi", summary: "hi", armPlanScope: "trivial", nonce: "abc123" })
    expect(plain).not.toContain("trivial reply goal")
    expect(armed).toContain("Arm plan: this is a trivial reply goal")
    expect(armed).toContain("Do not require command output or file changes")
    expect(armed).toContain("Verdict request abc123")
    expect(armed).toContain("<condition>reply: hi</condition>")
    expect(armed.indexOf("Verdict request")).toBeLessThan(armed.indexOf("You are judging ONE condition"))
  })

  test("a code arm plan does not add the trivial-reply shortcut", () => {
    const req = nativeEvaluationRequest({ condition: "fix the tests", summary: "12 pass 0 fail", armPlanScope: "code" })
    expect(req).not.toContain("trivial reply goal")
  })

  test("the default native judge carries the verifier-closes completion rule", () => {
    // The native judge is the only per-turn evaluator by default. Without this line it demanded
    // unprovable "no polish gap remains" proof even when a clean verifyCommand exited 0.
    const req = nativeEvaluationRequest({ condition: "fix the bug", summary: "bun run check: 2314 pass / 0 fail" })
    expect(req).toContain("A clean verifier closes the condition")
    expect(req).toContain("evaluator.verifyCommand")
    expect(req).toContain("no polish, speed or taste gap remains")
  })
})
