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

const host = (verifyChecks: unknown[], log: typeof silentLog = silentLog): VerifyHost =>
  ({
    deps: {
      config: resolveConfig({ learning: { enabled: false }, evaluator: { verifyChecks } }),
      log,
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

const warnLog = () => {
  const warns: unknown[][] = []
  const log = { info() {}, error() {}, warn(...args: unknown[]) { warns.push(args) } } as typeof silentLog
  return { warns, log }
}

describe("verifyMet — direct call contract", () => {
  test("with no configured checks a met verdict passes through untouched (no matrix, no warn)", async () => {
    const { warns, log } = warnLog()
    const result: EvaluationResult = { verdict: "met", reason: "judged met" }
    const out = await verifyMet(host([], log), record("ship the thing"), runtime, result)
    expect(out.result).toBe(result)
    expect(out.matrix).toBeUndefined()
    expect(warns).toHaveLength(0)
  })

  test("a malformed goal-declared directive alone creates no matrix, still passes through, but warns (never silent)", async () => {
    const { warns, log } = warnLog()
    const result: EvaluationResult = { verdict: "not_met", reason: "judged not met" }
    const out = await verifyMet(host([], log), record('ship it\nverify: type=bogus cmd="x"'), runtime, result)
    expect(out.result).toBe(result)
    expect(out.matrix).toBeUndefined()
    expect(warns).toHaveLength(1)
    expect(String(warns[0]?.[0])).toContain("malformed")
    expect(JSON.stringify(warns[0]?.[1] ?? "")).toContain("bogus")
  })
})
