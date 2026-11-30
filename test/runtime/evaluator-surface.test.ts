/**
 * The evaluator's public surface after the loop removal: `evaluate` and `isEvaluating` remain, the
 * next-condition planner (`nextGoal`) and context summariser (`summarize`) do not. The minimal native
 * verdict path below uses the same deps shape as test/runtime/evaluator.test.ts, so this also proves
 * the surviving method still constructs and runs — not just that two names vanished from a class.
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { CommitPolicy } from "../../src/core/foundation/types.ts"
import type { EvaluationRequest } from "../../src/runtime/ports.ts"
import { Evaluator } from "../../src/runtime/evaluator.ts"

const SID = "ses_surface"
const COMMIT: CommitPolicy = { required: false, branch: "dev", mode: "direct", reason: "test" }
const silentLog = { info() {}, warn() {}, error() {} }
const config = resolveConfig({ evaluator: { mode: "session" } }, {}).evaluator

const request = (): EvaluationRequest => ({
  sessionID: SID,
  condition: "all tests pass",
  turn: 3,
  elapsedMs: 12_000,
  ownerInFlight: false,
  signal: new AbortController().signal,
})

describe("Evaluator surface", () => {
  test("the class exposes only the evaluating contract, not loop planning or summarising", () => {
    const methods = Object.getOwnPropertyNames(Evaluator.prototype)
    expect(methods).toContain("evaluate")
    expect(methods).toContain("isEvaluating")
    expect(methods).not.toContain("nextGoal")
    expect(methods).not.toContain("summarize")
  })

  test("a native met verdict still lands through evaluate() with no generation", async () => {
    const evaluator = new Evaluator(
      {
        nativeVerdict: async () => ({ verdict: "met" as const, reason: "verified at HEAD" }),
        modelGenerate: async () => "",
        context: async () => [],
      },
      config,
      COMMIT,
      silentLog,
    )
    const result = await evaluator.evaluate(request())
    expect(result).toEqual({ verdict: "met", reason: "verified at HEAD" })
    expect(evaluator.isEvaluating(SID)).toBe(false)
  })

  test("with no verdict child the surviving path fails closed to not_met instead of planning", async () => {
    const evaluator = new Evaluator(
      { modelGenerate: async () => "", context: async () => [] },
      config,
      COMMIT,
      silentLog,
    )
    const result = await evaluator.evaluate(request())
    expect(result.verdict).toBe("not_met")
    expect(result.reason).toContain("no usable verdict")
    expect(evaluator.isEvaluating(SID)).toBe(false)
  })
})
