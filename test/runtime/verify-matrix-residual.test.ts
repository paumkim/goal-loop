/**
 * Residual branches of the verification matrix (`src/runtime/controller/verify.ts`) that the main
 * `verify.test.ts` suite never reaches: the coverage-fail fallback evidence, the "nothing required
 * now" pass-through matrix, per-check skips inside a mixed matrix, a transcript read failure during
 * artifact-mode checks, and the malformed-directive line of the downgrade reason. Each case drives
 * the real controller with the smallest configuration that selects the branch and asserts the
 * recorded matrix, so the pins are behavior, not source text.
 */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { Notice, UsageSnapshot } from "../../src/core/foundation/types.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import type { EvaluationResult, VerifyRequest, VerifyResult } from "../../src/runtime/ports.ts"
import { GoalStore } from "../../src/runtime/store.ts"
import { DIR, FakeClock, MemoryStorage, SID, flush, met } from "./controller-harness.ts"

interface HarnessOptions {
  /** Wired as the controller's context reader; pass a throwing reader to exercise the failure arm. */
  readonly context?: () => Promise<readonly unknown[]>
}

const harness = (options: Record<string, unknown>, { context }: HarnessOptions = {}) => {
  const clock = new FakeClock()
  const verdicts: EvaluationResult[] = []
  const verifyCalls: VerifyRequest[] = []
  const verifyResults: Array<VerifyResult | Error> = []
  const notices: Notice[] = []
  const warnings: Array<{ message: string; extra?: Record<string, unknown> }> = []
  const controller = new GoalController({
    config: resolveConfig({ learning: { enabled: false }, ...options }),
    directory: DIR,
    commit: { required: false, branch: "dev", reason: "test" },
    clock,
    log: {
      info: () => {},
      warn: (message, extra) => void warnings.push({ message, extra }),
      error: () => {},
    },
    store: new GoalStore(new MemoryStorage(), () => {}),
    session: {
      prompt: async () => {},
      synthetic: async () => {},
      usage: async (): Promise<UsageSnapshot | undefined> => ({ cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }),
      compact: async () => {},
    },
    evaluator: {
      evaluate: async () => {
        const next = verdicts.shift()
        if (!next) throw new Error("no verdict queued")
        return next
      },
    },
    background: { busy: async () => ({ subagents: 0, shells: 0 }) },
    emitter: { changed: () => {}, notice: (n) => void notices.push(n) },
    ...(context ? { context } : {}),
    verifier: {
      verify: async (request: VerifyRequest): Promise<VerifyResult> => {
        verifyCalls.push(request)
        const next = verifyResults.shift()
        if (next === undefined) return { code: 0, output: "ok", timedOut: false }
        if (next instanceof Error) throw next
        return next
      },
    },
  })
  const turn = async (tools = 1) => {
    controller.onExecutionStarted(SID)
    for (let call = 0; call < tools; call++) controller.onToolCalled(SID)
    await controller.onExecutionSucceeded(SID)
    await flush()
  }
  return {
    controller,
    verdicts,
    verifyCalls,
    verifyResults,
    notices,
    warnings,
    turn,
    set: (condition = "all tests pass") => controller.command({ sessionID: SID, text: condition, delivery: "steer" }),
  }
}

describe("verify matrix residual branches", () => {
  test("a transcript read failure leaves artifact evidence unavailable and still gates the verdict", async () => {
    const run = harness(
      { evaluator: { verifyChecks: [{ id: "lint", type: "lint", command: "bun run lint", evidence: "artifact", artifactPatterns: ["lint ok"] }] } },
      { context: async () => { throw new Error("transcript unreadable") } },
    )
    await run.set("fix the parser bug")
    run.verdicts.push(met())
    await run.turn(1)
    expect(run.warnings.some((w) => w.message === "goal verification transcript read failed; artifact evidence unavailable")).toBe(true)
    expect(run.verifyCalls).toEqual([])
    const record = run.controller.get(SID)!
    expect(record.verdict).toBe("not_met")
    const check = record.history.at(-1)!.verification!.checks[0]!
    expect(check.executionMode).toBe("artifact")
    expect(check.pass).toBe(false)
    expect(check.artifactMissing).toEqual(["lint ok"])
  })

  test("a broad goal with no required checks fails coverage and still records applicability evidence", async () => {
    const run = harness({ evaluator: { verifyProfile: "broad", verifyChecks: [{ id: "opt", type: "tests", command: "bun test", required: false }] } })
    await run.set("fix the parser bug")
    run.verdicts.push(met())
    await run.turn(1)
    expect(run.verifyCalls).toEqual([])
    const record = run.controller.get(SID)!
    expect(record.status).toBe("active")
    expect(record.verdict).toBe("not_met")
    expect(record.reason).toMatch(/coverage not satisfied/i)
    const matrix = record.history.at(-1)!.verification!
    expect(matrix.pass).toBe(false)
    expect(matrix.broadGoal).toBe(true)
    expect(matrix.missing).toEqual([])
    expect(matrix.coverageReasons).toContain("broad goal has no required verification checks in scope")
    expect(matrix.checks).toHaveLength(1)
    expect(matrix.checks[0]).toMatchObject({
      id: "opt",
      type: "tests",
      required: false,
      scoped: false,
      scopeDecision: "coverage policy not satisfied",
      pass: false,
      skipped: true,
      reason: "broad goal has no required verification checks in scope",
    })
    expect(record.lastVerification?.checks).toHaveLength(1)
  })

  test("a scoped goal whose only check applies to broad goals passes with a skipped matrix and runs nothing", async () => {
    const run = harness({ evaluator: { verifyChecks: [{ id: "broad-only", type: "tests", command: "bun test", when: "broad" }] } })
    await run.set("fix the parser bug")
    run.verdicts.push(met())
    await run.turn(1)
    expect(run.verifyCalls).toEqual([])
    const record = run.controller.get(SID)!
    expect(record.status).toBe("achieved")
    const matrix = record.history.at(-1)!.verification!
    expect(matrix.pass).toBe(true)
    expect(matrix.broadGoal).toBe(false)
    expect(matrix.missing).toEqual([])
    expect(matrix.checks).toHaveLength(1)
    expect(matrix.checks[0]).toMatchObject({
      id: "broad-only",
      required: false,
      scoped: false,
      scopeDecision: "not applicable for this scope",
      runState: "skipped",
      executionMode: "skipped",
      pass: true,
      reason: "not applicable",
    })
    expect(matrix.timing!.skipped).toBe(1)
    expect(matrix.timing!.executed).toBe(0)
  })

  test("optional and out-of-scope checks are recorded as skipped inside a mixed matrix", async () => {
    const run = harness({
      evaluator: {
        verifyChecks: [
          { id: "core", type: "tests", command: "bun test core" },
          { id: "opt", type: "lint", command: "bun run lint", required: false },
          { id: "broad-only", type: "build", command: "bun run build", when: "broad" },
        ],
      },
    })
    await run.set("fix the parser bug")
    run.verdicts.push(met())
    run.verifyResults.push({ code: 0, output: "core pass", timedOut: false })
    await run.turn(1)
    expect(run.verifyCalls.map((c) => c.command)).toEqual(["bun test core"])
    const record = run.controller.get(SID)!
    expect(record.status).toBe("achieved")
    const matrix = record.history.at(-1)!.verification!
    expect(matrix.checks.map((c) => c.id)).toEqual(["core", "opt", "broad-only"])
    expect(matrix.checks[0]).toMatchObject({ pass: true, executionMode: "command" })
    expect(matrix.checks[1]).toMatchObject({
      required: false,
      scoped: true,
      scopeDecision: "not required for this scope",
      pass: true,
      skipped: true,
      reason: "not required",
    })
    expect(matrix.checks[2]).toMatchObject({
      required: false,
      scoped: false,
      scopeDecision: "not applicable (when/profile)",
      pass: true,
      skipped: true,
      reason: "not applicable",
    })
    expect(matrix.timing!.executed).toBe(1)
    expect(matrix.timing!.skipped).toBe(2)
  })

  test("malformed goal-declared directives are listed in the downgrade reason of a failing matrix", async () => {
    const run = harness({})
    await run.set([
      "fix the parser bug",
      'verify: type=tests cmd="bun test" id=t',
      'verify: type=bogus cmd="echo hi" id=bad',
    ].join("\n"))
    run.verdicts.push(met())
    run.verifyResults.push({ code: 1, output: "1 fail", timedOut: false })
    await run.turn(1)
    const record = run.controller.get(SID)!
    expect(record.verdict).toBe("not_met")
    expect(record.reason).toMatch(/malformed goal-declared verify directives ignored/)
    expect(record.reason).toContain("type=bogus")
    const matrix = record.history.at(-1)!.verification!
    expect(matrix.malformedGoalChecks).toHaveLength(1)
    expect(matrix.missing).toEqual(["t"])
  })
})
