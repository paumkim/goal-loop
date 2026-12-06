/**
 * Direct behavioral pins for `verifyMet` (src/runtime/controller/verify.ts), replacing the
 * former `verify-indentation.test.ts` source-text pins (exact 2-space signature/JSDoc strings).
 * Calling the exported function with its real argument order pins the signature far better than
 * substring matches: a param reorder/removal breaks typecheck and this suite, while a comment
 * or indent change no longer can. The no-checks passthrough is the fail-open edge the matrix
 * gate relies on: with no applicable checks, a met verdict passes through untouched.
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { GoalRecord } from "../../src/core/foundation/types.ts"
import type { EvaluationResult } from "../../src/runtime/ports.ts"
import { verifyMet, type VerifyHost } from "../../src/runtime/controller/verify.ts"
import type { Runtime } from "../../src/runtime/controller/state.ts"
import { silentLog } from "./controller-harness.ts"

const host = (verifyChecks: unknown[]): VerifyHost =>
  ({
    deps: {
      config: resolveConfig({ learning: { enabled: false }, evaluator: { verifyChecks } }),
      log: silentLog,
    },
    directoryFor: () => "/repo",
    notify: () => {},
    startEvaluating: () => ({}),
    finishEvaluating: () => {},
    emit: () => {},
  }) as unknown as VerifyHost

const record = (condition: string): GoalRecord =>
  ({ sessionID: "ses_1", condition, turns: 1 }) as unknown as GoalRecord

const runtime = {} as Runtime

describe("verifyMet — direct call contract", () => {
  test("with no configured checks a met verdict passes through untouched (no matrix)", async () => {
    const result: EvaluationResult = { verdict: "met", reason: "judged met" }
    const out = await verifyMet(host([]), record("ship the thing"), runtime, result)
    expect(out.result).toBe(result)
    expect(out.matrix).toBeUndefined()
  })

  test("a malformed goal-declared directive alone creates no matrix and still passes through", async () => {
    const result: EvaluationResult = { verdict: "not_met", reason: "judged not met" }
    const out = await verifyMet(host([]), record('ship it\nverify: type=bogus cmd="x"'), runtime, result)
    expect(out.result).toBe(result)
    expect(out.matrix).toBeUndefined()
  })
})
