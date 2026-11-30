/**
 * Failure-first remediation: failed, impossible, retry streaks and paused causes.
 */
import { verdicts, hudGoal as plainGoal } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { remediationFor } from "../../src/core/ui/hud.ts"

describe("remediationFor", () => {
  test("failed goal renders an error remediation with the reset hint", () => {
    const fix = remediationFor(plainGoal({ status: "failed", reason: "provider exploded" }))
    expect(fix?.tone).toBe("error")
    expect(fix?.text).toContain("/goal clear")
  })

  test("an impossible verdict renders a rephrase-or-clear remediation", () => {
    const fix = remediationFor(plainGoal({ status: "impossible", reason: "no feasible path" }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("rephrase")
    expect(fix?.text).toContain("/goal clear")
  })

  test("a 3x not_met streak renders the verifyCommand suggestion", () => {
    const fix = remediationFor(plainGoal({ history: verdicts(["met", "not_met", "not_met", "not_met"]) }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("3x not_met in a row")
    expect(fix?.text).toContain("evaluator.verifyCommand")
  })

  test("nominal goal renders no remediation", () => {
    expect(remediationFor(plainGoal())).toBeUndefined()
  })

  test("an unrecoverable failure outranks a verdict streak", () => {
    const fix = remediationFor(plainGoal({ status: "failed", history: verdicts(["not_met", "not_met", "not_met"]) }))
    expect(fix?.tone).toBe("error")
  })

  test("3 failed turns in a row render the check-provider remediation", () => {
    const fix = remediationFor(plainGoal({ retries: 4 }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("4 failed turns in a row")
    expect(fix?.text).toContain("provider")
    expect(fix?.text).toContain("/goal clear")
  })

  test("two failed turns are not remediation-worthy yet", () => {
    expect(remediationFor(plainGoal({ retries: 2 }))).toBeUndefined()
  })

  test("an impossible verdict outranks a stuck retry loop", () => {
    const fix = remediationFor(plainGoal({ status: "impossible", retries: 5 }))
    expect(fix?.text).toContain("rephrase")
  })

  test("a stuck retry outranks a verdict streak", () => {
    const fix = remediationFor(plainGoal({ retries: 3, history: verdicts(["not_met", "not_met", "not_met"]) }))
    expect(fix?.text).toContain("failed turns")
  })
})

describe("remediationFor paused", () => {
  test("a cap-paused goal gets the cap remedy, never a resume hint", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "cap" }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("turn cap reached")
    expect(fix?.text).toContain("will not extend it")
    expect(fix?.text).not.toContain("message to resume")
  })

  test("a stall-paused goal gets the nudge remedy with the stall count", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "stall", stall: 4 }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("no tool use for 4 turns")
    expect(fix?.text).toContain("send a message to resume")
  })

  test("a non-finite stall counter renders 0 turns, never NaN/Infinity", () => {
    for (const stall of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "stall", stall }))
      expect(fix?.text).toContain("no tool use for 0 turns")
      expect(fix?.text).not.toMatch(/NaN|Infinity/)
    }
  })

  test("a user-interrupted pause gets the resume remedy", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "user" }))
    expect(fix?.text).toBe("interrupted · send a message to resume")
  })

  test("a usage-limit pause names the separate-model escape hatch and the resume remedy", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "usage_limit" }))
    expect(fix?.tone).toBe("warning")
    expect(fix?.text).toContain("free usage limit")
    expect(fix?.text).toContain("evaluator.model")
    expect(fix?.text).toContain("send a message to resume")
  })

  test("a paused record persisted before pauseCause falls back to the generic remedy", () => {
    const fix = remediationFor(plainGoal({ status: "paused" }))
    expect(fix?.text).toBe("paused · send a message to resume, or /goal clear")
  })

  test("a paused goal outranks a stuck retry loop", () => {
    const fix = remediationFor(plainGoal({ status: "paused", pauseCause: "user", retries: 6 }))
    expect(fix?.text).toContain("interrupted")
  })
})

describe("remediationFor failed", () => {
  test("a failed goal with a classifier label names the cause, not just the state", () => {
    const fix = remediationFor(plainGoal({ status: "failed", failureLabel: "authentication failure" }))
    expect(fix?.tone).toBe("error")
    expect(fix?.text).toBe("authentication failure - /goal clear to reset")
  })

  test("a failed record persisted before failureLabel falls back to the generic remedy", () => {
    const fix = remediationFor(plainGoal({ status: "failed" }))
    expect(fix?.text).toBe("goal failed - /goal clear to reset")
  })
})
