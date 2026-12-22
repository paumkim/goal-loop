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
    // A record missing either half of the ref is malformed, never a partial ref.
    expect(parseModelRef({ providerID: "opencode" })).toBeUndefined()
    expect(parseModelRef({ id: "big-pickle" })).toBeUndefined()
    expect(parseModelRef({ providerID: "", id: "big-pickle" })).toBeUndefined()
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
  test("blank options read as unset for every field: no trace and fall back to defaults", () => {
    const reported: string[] = []
    for (const blank of ["", "   ", " \t\n "]) {
      const config = resolveConfig(
        { requireCommit: blank, commitBranch: blank, coordinator: blank, workModels: blank },
        {},
        (error) => reported.push(String(error)),
      )
      expect(config.commit).toEqual({ enabled: true, branch: "dev", coordinator: "auto" })
      expect(config.workModels).toEqual([])
    }
    expect(reported).toEqual([])
  })
  test("a blank requireCommit option still lets the env override and the default resolve", () => {
    const reported: string[] = []
    expect(resolveConfig({ requireCommit: "  " }, { GOAL_LOOP_REQUIRE_COMMIT: "0" }, (error) => reported.push(String(error))).commit.enabled).toBe(false)
    expect(resolveConfig({ requireCommit: "  " }, {}, (error) => reported.push(String(error))).commit.enabled).toBe(true)
    expect(reported).toEqual([])
  })
  test("a non-boolean requireCommit option traces once and falls back to the default", () => {
    const reported: string[] = []
    const config = resolveConfig({ requireCommit: "yes" }, {}, (error) => reported.push(String(error)))
    expect(config.commit.enabled).toBe(true)
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain('goal config option "requireCommit" has invalid shape: expected a boolean')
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

describe("coordinator option shape", () => {
  test("an unrecognized coordinator value traces once and falls through to the next source", () => {
    const reported: string[] = []
    // The env source is invalid, the option is valid: one trace, then the option wins.
    const salvaged = resolveConfig({ coordinator: true }, { GOAL_LOOP_COORDINATOR: "sometimes" }, (error) => reported.push(String(error)))
    expect(salvaged.commit.coordinator).toBe(true)
    expect(reported).toHaveLength(1)
    expect(reported[0]).toContain("coordinator")
    expect(reported[0]).toContain('"auto", a boolean, or a boolean spelling')
  })

  test("two invalid coordinator sources still trace once and fall back to auto", () => {
    const reported: string[] = []
    const result = resolveConfig({ coordinator: 42 }, { GOAL_LOOP_COORDINATOR: "perhaps" }, (error) => reported.push(String(error)))
    expect(result.commit.coordinator).toBe("auto")
    expect(reported).toHaveLength(1)
  })

  test("a throwing report hook never breaks coordinator resolution", () => {
    const result = resolveConfig({ coordinator: "perhaps" }, {}, () => {
      throw new Error("hook failure")
    })
    expect(result.commit.coordinator).toBe("auto")
  })
})
