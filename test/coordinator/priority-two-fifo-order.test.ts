import { describe, expect, test } from "bun:test"
import { fifoHead, isMergeTurn, type CoordinatorState } from "../../src/core/coordinator/coordinator-wait.ts"

describe("coordinator FIFO head follows jq byte order", () => {
  test("timestamps whose ICU and byte order disagree pick the byte-order head", () => {
    const lower = "2026-11-26T00:00:00z"
    const upper = "2026-11-26T00:00:00Z"
    // This pair exists precisely because ICU ranks lowercase z before uppercase Z, while jq's
    // sort_by compares bytes (Z = 0x5A < z = 0x7A).
    expect(lower.localeCompare(upper)).toBeLessThan(0)
    const state: CoordinatorState = {
      leases: {
        lowercase: { status: "submitted", submittedAt: lower },
        uppercase: { status: "submitted", submittedAt: upper },
      },
      mergeLock: { kind: "free" },
    }
    expect(fifoHead(state)).toBe("uppercase")
    expect(isMergeTurn(state, "uppercase")).toBe(true)
    expect(isMergeTurn(state, "lowercase")).toBe(false)
  })
})
