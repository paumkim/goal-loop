/**
 * Focused behavior pins for the rubric fixes in src/core that survive the goal-machinery
 * retirement. Each case exercises the rendered or returned value, not the source text, so a
 * rewrite that keeps the behavior still passes. The verify-matrix scope policy and the goal
 * mirror retired with the goal runtime and judging, so their cases are gone.
 */
import { describe, expect, test } from "bun:test"

import { classifyFailure } from "../../src/core/errors/index.ts"
import { classifyTodoCandidates, type ScannedTextFile } from "../../src/core/telemetry/todo-candidates.ts"
import * as bootstrap from "../../src/core/foundation/bootstrap.ts"

describe("classifyFailure label fallback", () => {
  test("an empty or whitespace message is absent: fall through to type, then to unknown error", () => {
    expect(classifyFailure({ message: "   ", type: "weird_type" }).label).toBe("weird_type")
    expect(classifyFailure({ message: "" }).label).toBe("unknown error")
    expect(classifyFailure({ message: " \n\t " }).label).toBe("unknown error")
    expect(classifyFailure({ message: "real failure" }).label).toBe("real failure")
  })
})

describe("todo candidate before count", () => {
  test("raw markers in excluded files count; only non-excluded paths yield candidates", () => {
    const files: ScannedTextFile[] = [
      { path: "src/a.ts", text: "// TODO: do the real work here" },
      { path: "SPEC.md", text: "// TODO: historical note FIXME: old" },
    ]
    const result = classifyTodoCandidates(files)
    expect(result.beforeCount).toBe(3)
    expect(result.candidates.map((candidate) => candidate.path)).toEqual(["src/a.ts"])
  })
})

describe("dead bootstrap export", () => {
  test("ensureCoordinatorLayout is gone while the live scaffold remains", () => {
    const exports = bootstrap as unknown as Record<string, unknown>
    expect(exports.ensureCoordinatorLayout).toBeUndefined()
    expect(typeof exports.ensureStartupScaffold).toBe("function")
  })
})
