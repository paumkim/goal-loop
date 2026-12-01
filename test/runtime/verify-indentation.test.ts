import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const source = readFileSync(join(import.meta.dir, "..", "..", "src", "runtime", "controller", "verify.ts"), "utf8")

describe("verify.ts indentation", () => {
  test("verifyMet signature uses 2-space indentation", () => {
    expect(source).toContain(
      "export async function verifyMet(\n" +
        "  host: VerifyHost,\n" +
        "  record: GoalRecord,\n" +
        "  runtime: Runtime,\n" +
        "  result: EvaluationResult,\n" +
        "): Promise<{ result: EvaluationResult; matrix?: VerdictVerificationMatrix }> {",
    )
  })

  test("verifyMet body uses 2-space base indentation, not 4-space", () => {
    expect(source).toContain("\n  const { config, log } = host.deps\n  const sessionID = record.sessionID\n")
    expect(source).not.toContain("\n    const { config, log } = host.deps\n")
  })

  test("top-level JSDoc comments are not indented", () => {
    expect(source).toContain("\n/**\n * Runs the applicable verification matrix")
    expect(source).not.toContain("\n  /**\n   * Runs the applicable verification matrix")
    expect(source).toContain("\n/**\n * Gather fresh evidence")
    expect(source).not.toContain("\n  /**\n   * Gather fresh evidence")
    expect(source).toContain("\n/** Build the verdict trail")
    expect(source).not.toContain("\n  /** Build the verdict trail")
    expect(source).toContain("\n/** Assemble the downgrade reason")
    expect(source).not.toContain("\n  /** Assemble the downgrade reason")
  })

  test("gatherVerifyEvidence signature uses 2-space parameter indentation", () => {
    expect(source).toContain(
      "async function gatherVerifyEvidence(host: VerifyHost, args: {\n" +
        "  record: GoalRecord\n" +
        "  runtime: Runtime\n" +
        "  applicable: readonly ApplicableVerifyCheck[]\n" +
        "  head: string | undefined\n" +
        "  transcriptText: string\n" +
        "}): Promise<{ evidence: VerifyCheckEvidence[]; startedAt: number }> {",
    )
  })

  test("recordVerificationOutcome signature uses 2-space parameter indentation", () => {
    expect(source).toContain(
      "function recordVerificationOutcome(host: VerifyHost, args: {\n" +
        "  record: GoalRecord\n" +
        "  evidence: readonly VerifyCheckEvidence[]\n" +
        "  startedAt: number\n" +
        "  coverageReasons: readonly string[]\n" +
        "  profile: string\n" +
        "  broadGoal: boolean\n" +
        "  malformed: readonly { raw: string; reason: string }[]\n" +
        "}): { matrix: VerdictVerificationMatrix; missing: string[] } {",
    )
  })

  test("verificationDowngradeReason signature uses 2-space parameter indentation", () => {
    expect(source).toContain(
      "function verificationDowngradeReason(_host: VerifyHost, args: {\n" +
        "  evidence: readonly VerifyCheckEvidence[]\n" +
        "  missing: readonly string[]\n" +
        "  broadGoal: boolean\n" +
        "  profile: string\n" +
        "  malformed: readonly { raw: string; reason: string }[]\n" +
        "}): string {",
    )
  })
})
