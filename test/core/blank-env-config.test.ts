import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"

const OPTIONS = { requireCommit: false, commitBranch: "release", coordinator: true }

describe("blank env vars do not shadow configured values", () => {
  test("empty env vars preserve the configured commit settings", () => {
    const config = resolveConfig(OPTIONS, {
      GOAL_LOOP_REQUIRE_COMMIT: "",
      GOAL_LOOP_COMMIT_BRANCH: "",
      GOAL_LOOP_COORDINATOR: "",
    })
    expect(config.commit.enabled).toBe(false)
    expect(config.commit.branch).toBe("release")
    expect(config.commit.coordinator).toBe(true)
  })

  test("whitespace-only env vars are blank too", () => {
    const config = resolveConfig(OPTIONS, {
      GOAL_LOOP_REQUIRE_COMMIT: " \t ",
      GOAL_LOOP_COMMIT_BRANCH: " \n ",
    })
    expect(config.commit.enabled).toBe(false)
    expect(config.commit.branch).toBe("release")
  })

  test("a non-empty env var still wins over the configured value", () => {
    const config = resolveConfig(OPTIONS, {
      GOAL_LOOP_REQUIRE_COMMIT: "1",
      GOAL_LOOP_COMMIT_BRANCH: "main",
      GOAL_LOOP_COORDINATOR: "0",
    })
    expect(config.commit.enabled).toBe(true)
    expect(config.commit.branch).toBe("main")
    expect(config.commit.coordinator).toBe(false)
  })

  test("an unrecognized env flag falls back to the configured value, not the default", () => {
    expect(resolveConfig(OPTIONS, { GOAL_LOOP_REQUIRE_COMMIT: "nonsense" }).commit.enabled).toBe(false)
    expect(resolveConfig(OPTIONS, { GOAL_LOOP_REQUIRE_COMMIT: "0" }).commit.enabled).toBe(false)
  })
})
