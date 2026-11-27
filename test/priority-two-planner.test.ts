import { describe, expect, test } from "bun:test"
import { parsePlan } from "../src/core/planner.ts"

const plan = '{"condition":"Reply briefly.","scope":"trivial"}'

describe("parsePlan balanced object spans", () => {
  test("a balanced brace in prose does not swallow the following plan", () => {
    expect(parsePlan(`Sure {here is the plan}: ${plan}`)).toEqual({ condition: "Reply briefly.", scope: "trivial" })
  })

  test("two objects: the first valid one wins and an unusable first object is skipped", () => {
    expect(parsePlan(`${plan}\n{"condition":"Second plan.","scope":"code"}`)?.condition).toBe("Reply briefly.")
    expect(parsePlan('{"note":"draft"}\n{"condition":"Second plan.","scope":"code"}')).toEqual({
      condition: "Second plan.",
      scope: "code",
    })
  })

  test("a fenced code block yields the object inside the fence", () => {
    const fenced = "intro\n```json\n" + plan + "\n```\noutro"
    expect(parsePlan(fenced)?.condition).toBe("Reply briefly.")
  })
})
