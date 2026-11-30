import { describe, expect, test } from "bun:test"
import { parseVerdict } from "../../src/core/judging/verdict.ts"

describe("lenient verdict keeps scanning after an unrecognized value", () => {
  test("an unrecognized first value does not hide a later met key", () => {
    expect(parseVerdict('{"verdict":"maybe","met":"met"}')?.verdict).toBe("met")
  })

  test("no recognized value in any key still yields undefined", () => {
    expect(parseVerdict('{"verdict":"maybe","met":"unclear"}')).toBeUndefined()
    expect(parseVerdict('{"verdict":"maybe","status":"unclear","result":"undecided"}')).toBeUndefined()
  })
})
