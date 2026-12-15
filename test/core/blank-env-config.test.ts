import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"

const OPTIONS = { learning: { enabled: false, path: "custom/learnings.jsonl" } }

describe("blank env vars do not shadow configured values", () => {
  test("empty env vars preserve the configured learning settings", () => {
    const config = resolveConfig(OPTIONS, {
      GOAL_LOOP_LEARNING_LOG: "",
      GOAL_LOOP_LEARNING_LOG_PATH: "",
    })
    expect(config.learning.enabled).toBe(false)
    expect(config.learning.path).toBe("custom/learnings.jsonl")
  })

  test("whitespace-only env vars are blank too", () => {
    const config = resolveConfig(OPTIONS, {
      GOAL_LOOP_LEARNING_LOG: " \t ",
      GOAL_LOOP_LEARNING_LOG_PATH: " \n ",
    })
    expect(config.learning.enabled).toBe(false)
    expect(config.learning.path).toBe("custom/learnings.jsonl")
  })

  test("a non-empty env var still wins over the configured value", () => {
    const config = resolveConfig(OPTIONS, {
      GOAL_LOOP_LEARNING_LOG: "1",
      GOAL_LOOP_LEARNING_LOG_PATH: "env/learnings.jsonl",
    })
    expect(config.learning.enabled).toBe(true)
    expect(config.learning.path).toBe("env/learnings.jsonl")
  })

  test("an unrecognized env flag falls back to the configured value, not the default", () => {
    expect(resolveConfig(OPTIONS, { GOAL_LOOP_LEARNING_LOG: "nonsense" }).learning.enabled).toBe(false)
    expect(resolveConfig(OPTIONS, { GOAL_LOOP_LEARNING_LOG: "0" }).learning.enabled).toBe(false)
  })
})
