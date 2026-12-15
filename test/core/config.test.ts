import { describe, expect, test } from "bun:test"
import { parseModelRef, resolveConfig } from "../../src/core/foundation/config.ts"

describe("config", () => {
  test("model refs", () => {
    expect(parseModelRef("opencode/big-pickle")).toEqual({ providerID: "opencode", id: "big-pickle" })
    expect(parseModelRef("openrouter/anthropic/claude#high")).toEqual({ providerID: "openrouter", id: "anthropic/claude", variant: "high" })
    expect(parseModelRef("nope")).toBeUndefined()
    expect(parseModelRef("/x")).toBeUndefined()
    // An array is not a record even when it carries model-shaped properties.
    expect(parseModelRef(Object.assign([], { providerID: "opencode", id: "big-pickle" }))).toBeUndefined()
  })
  test("work-loop model allowlist", () => {
    const traced: string[] = []
    const parsed = resolveConfig(
      { workModels: ["p1/m1", { providerID: "p2", id: "m2", variant: "high" }, " ", 42] },
      {},
      (error) => traced.push(String(error)),
    )
    expect(parsed.workModels).toEqual([
      { providerID: "p1", id: "m1" },
      { providerID: "p2", id: "m2", variant: "high" },
    ])
    expect(traced).toHaveLength(1)
    expect(traced[0]).toContain("workModels")
    // One string is one model; absent reads as no restriction.
    expect(resolveConfig({ workModels: "p1/m1" }).workModels).toEqual([{ providerID: "p1", id: "m1" }])
    expect(resolveConfig({}).workModels).toEqual([])
  })
  test("learning defaults and overrides", () => {
    expect(resolveConfig({}).learning).toEqual({ enabled: true, path: ".goal-loop/learnings.jsonl" })
    expect(resolveConfig({ learning: { enabled: false, path: "custom.jsonl" } }).learning).toEqual({ enabled: false, path: "custom.jsonl" })
    expect(resolveConfig({}, { GOAL_LOOP_LEARNING_LOG: "off", GOAL_LOOP_LEARNING_LOG_PATH: "env.jsonl" }).learning).toEqual({
      enabled: false,
      path: "env.jsonl",
    })
  })
  test("commit options", () => {
    expect(resolveConfig({}).commit).toEqual({ enabled: true, branch: "dev", coordinator: "auto" })
    expect(resolveConfig({ requireCommit: false }).commit.enabled).toBe(false)
    expect(resolveConfig({ commitBranch: "main" }).commit.branch).toBe("main")
    expect(resolveConfig({}, { GOAL_LOOP_COMMIT_BRANCH: "release" }).commit.branch).toBe("release")
    expect(resolveConfig({}, { GOAL_LOOP_REQUIRE_COMMIT: "0" }).commit.enabled).toBe(false)
    expect(resolveConfig({}, { GOAL_LOOP_REQUIRE_COMMIT: "yes" }).commit.enabled).toBe(true)
    // env override wins over an explicitly set boolean option
    expect(resolveConfig({ requireCommit: true }, { GOAL_LOOP_REQUIRE_COMMIT: "0" }).commit.enabled).toBe(false)
    expect(resolveConfig({ requireCommit: false }, { GOAL_LOOP_REQUIRE_COMMIT: "1" }).commit.enabled).toBe(true)
    // unparseable env value falls back to the option, not the default
    expect(resolveConfig({ requireCommit: false }, { GOAL_LOOP_REQUIRE_COMMIT: "nonsense" }).commit.enabled).toBe(false)
    expect(resolveConfig({ coordinator: false }).commit.coordinator).toBe(false)
    expect(resolveConfig({ coordinator: true }).commit.coordinator).toBe(true)
    expect(resolveConfig({}, { GOAL_LOOP_COORDINATOR: "off" }).commit.coordinator).toBe(false)
    expect(resolveConfig({}, { GOAL_LOOP_COORDINATOR: "on" }).commit.coordinator).toBe(true)
  })
  test("a blank branch name falls back to the default", () => {
    expect(resolveConfig({ commitBranch: "   " }).commit.branch).toBe("dev")
    expect(resolveConfig({ commitBranch: "two words" }).commit.branch).toBe("dev")
  })
  test("a padded coordinator \"auto\" reads as unset: no trace, and it falls through to the valid source", () => {
    const reported: string[] = []
    const padded = resolveConfig({ coordinator: " auto " }, {}, (error) => reported.push(String(error)))
    expect(padded.commit.coordinator).toBe("auto")
    expect(reported).toEqual([])
    const envPadded = resolveConfig({ coordinator: true }, { GOAL_LOOP_COORDINATOR: " auto " }, (error) => reported.push(String(error)))
    expect(envPadded.commit.coordinator).toBe(true)
    expect(reported).toEqual([])
  })
})
