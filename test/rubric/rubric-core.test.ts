/**
 * Focused behavior pins for the rubric fixes in src/core that survive the goal-machinery
 * retirement. Each case exercises the rendered or returned value, not the source text, so a
 * rewrite that keeps the behavior still passes. The verify-matrix scope policy and the goal
 * mirror retired with the goal runtime and judging, so their cases are gone.
 */
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { classifyFailure } from "../../src/core/errors/index.ts"
import { classifyTodoCandidates, type ScannedTextFile } from "../../src/core/telemetry/todo-candidates.ts"
import * as bootstrap from "../../src/core/foundation/bootstrap.ts"
import { appendLearningEntry, buildGoalTerminalLearningEntry } from "../../src/core/telemetry/learning-log.ts"
import type { GoalSnapshot, UsageSnapshot } from "../../src/core/foundation/types.ts"

const now = 1_800_000_000_000
const zero: UsageSnapshot = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goal = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal-rubric",
  sessionID: "ses_rubric",
  directory: "/tmp/rubric",
  condition: "the rubric behavior holds",
  status: "active",
  setAt: now,
  startedAt: now,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [],
  elapsedMs: 0,
  evaluating: false,
  waiting: false,
  ...overrides,
})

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


/** Capture console.warn for the duration of `run`, always restoring the original sink. */
function warningsDuring(run: () => void): string[] {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]): void => {
    warnings.push(args.map(String).join(" "))
  }
  try {
    run()
  } finally {
    console.warn = original
  }
  return warnings
}

describe("best-effort write failures are logged", () => {
  test("appendLearningEntry reports a failed write through console.warn", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubric-learning-"))
    try {
      const blocked = join(dir, "blocked.jsonl")
      mkdirSync(blocked) // a directory at the target makes appendFileSync fail (EISDIR)
      const entry = buildGoalTerminalLearningEntry(goal({ status: "cleared" }))
      const warnings = warningsDuring(() => expect(() => appendLearningEntry(blocked, entry)).not.toThrow())
      expect(warnings.some((line) => line.includes("learning log append failed"))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

})
