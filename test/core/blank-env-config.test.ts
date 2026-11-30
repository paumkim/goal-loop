import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"

const OPTIONS = {
  evaluator: {
    mode: "independent",
    verifyCommand: "bun run check",
    verifyTimeoutMs: 123_000,
    verifyProfile: "broad",
    verifyConcurrency: 4,
  },
  learning: { path: "custom/learnings.jsonl" },
}

describe("blank env vars do not shadow configured values", () => {
  test("empty env vars preserve configured verify settings and learning path", () => {
    const config = resolveConfig(OPTIONS, {
      OPENCODE_GOAL_VERIFY_COMMAND: "",
      OPENCODE_GOAL_VERIFY_TIMEOUT_MS: "",
      OPENCODE_GOAL_VERIFY_PROFILE: "",
      OPENCODE_GOAL_VERIFY_CONCURRENCY: "",
      OPENCODE_GOAL_LEARNING_LOG_PATH: "",
    })
    expect(config.evaluator.verifyCommand).toBe("bun run check")
    expect(config.evaluator.verifyTimeoutMs).toBe(123_000)
    expect(config.evaluator.verifyProfile).toBe("broad")
    expect(config.evaluator.verifyConcurrency).toBe(4)
    expect(config.learning.path).toBe("custom/learnings.jsonl")
  })

  test("whitespace-only env vars are blank too", () => {
    const config = resolveConfig(OPTIONS, {
      OPENCODE_GOAL_VERIFY_COMMAND: "   ",
      OPENCODE_GOAL_VERIFY_PROFILE: "\t",
      OPENCODE_GOAL_LEARNING_LOG_PATH: " \n ",
    })
    expect(config.evaluator.verifyCommand).toBe("bun run check")
    expect(config.evaluator.verifyProfile).toBe("broad")
    expect(config.learning.path).toBe("custom/learnings.jsonl")
  })

  test("a non-empty env var still wins over the configured value", () => {
    const config = resolveConfig(OPTIONS, {
      OPENCODE_GOAL_VERIFY_COMMAND: "bun run overridden",
      OPENCODE_GOAL_VERIFY_TIMEOUT_MS: "90000",
    })
    expect(config.evaluator.verifyCommand).toBe("bun run overridden")
    expect(config.evaluator.verifyTimeoutMs).toBe(90_000)
  })
})
