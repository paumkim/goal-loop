import { describe, expect, test } from "bun:test"
import { isInheritModelValue, parseModelRef, resolveConfig } from "../../src/core/foundation/config.ts"

describe("config", () => {
  test("model refs", () => {
    expect(parseModelRef("opencode/big-pickle")).toEqual({ providerID: "opencode", id: "big-pickle" })
    expect(parseModelRef("openrouter/anthropic/claude#high")).toEqual({ providerID: "openrouter", id: "anthropic/claude", variant: "high" })
    expect(parseModelRef("nope")).toBeUndefined()
    expect(parseModelRef("/x")).toBeUndefined()
  })
  test("auto mode picks independent only with a model", () => {
    expect(resolveConfig({}).evaluator.mode).toBe("session")
    expect(resolveConfig({ evaluator: { model: "a/b" } }).evaluator.mode).toBe("independent")
    expect(resolveConfig({ evaluator: { mode: "independent" } }).evaluator.mode).toBe("session")
    expect(resolveConfig({ evaluator: { model: "a/b", mode: "session" } }).evaluator.mode).toBe("session")
  })
  test("inherit sentinel: all sources, aliases, case and whitespace", () => {
    expect(isInheritModelValue("inherit")).toBe(true)
    expect(isInheritModelValue(" INHERIT ")).toBe(true)
    for (const alias of ["session", "parent", "current", "active"]) {
      expect(isInheritModelValue(alias.toUpperCase())).toBe(true)
    }
    expect(isInheritModelValue("provider/model")).toBe(false)
    expect(isInheritModelValue(undefined)).toBe(false)
    expect(isInheritModelValue(42)).toBe(false)
  })
  test("inherit sentinel resolves to inheritModel, not a pinned model", () => {
    const nested = resolveConfig({ evaluator: { model: "Inherit" } })
    expect(nested.evaluator.inheritModel).toBe(true)
    expect(nested.evaluator.model).toBeUndefined()
    expect(nested.evaluator.mode).toBe("independent")
    const env = resolveConfig({}, { OPENCODE_GOAL_MODEL: " parent " })
    expect(env.evaluator.inheritModel).toBe(true)
    expect(env.evaluator.model).toBeUndefined()
    expect(env.evaluator.mode).toBe("independent")
    const top = resolveConfig({ model: "CURRENT" })
    expect(top.evaluator.inheritModel).toBe(true)
    expect(top.evaluator.model).toBeUndefined()
    expect(top.evaluator.mode).toBe("independent")
    for (const alias of ["inherit", "session", "parent", "current", "active"]) {
      expect(resolveConfig({ evaluator: { model: alias } }).evaluator.inheritModel).toBe(true)
    }
  })
  test("inherit sentinel: explicit mode overrides, default stays byte-compatible", () => {
    expect(resolveConfig({ evaluator: { model: "inherit", mode: "session" } }).evaluator.mode).toBe("session")
    expect(resolveConfig({ evaluator: { model: "inherit", mode: "independent" } }).evaluator.mode).toBe("independent")
    const plain = resolveConfig({})
    expect(plain.evaluator.inheritModel).toBe(false)
    expect(plain.evaluator.model).toBeUndefined()
    expect(plain.evaluator.mode).toBe("session")
    const pinned = resolveConfig({ evaluator: { model: "a/b" } })
    expect(pinned.evaluator.inheritModel).toBe(false)
    expect(pinned.evaluator.model).toEqual({ providerID: "a", id: "b" })
    expect(pinned.evaluator.mode).toBe("independent")
  })
  test("env overrides and clamping", () => {
    const config = resolveConfig({ maxTurns: 10, stallTurns: -4 }, { OPENCODE_GOAL_CHECKIN_MINUTES: "0", OPENCODE_GOAL_MODEL: "x/y" })
    expect(config.checkinMinutes).toBe(0)
    expect(config.maxTurns).toBe(10)
    expect(config.stallTurns).toBe(0)
    expect(config.evaluator.model).toEqual({ providerID: "x", id: "y" })
  })
  test("defaults: maxTurns 0, stallTurns 0", () => {
    const config = resolveConfig({})
    expect(config.maxTurns).toBe(0)
    expect(config.stallTurns).toBe(0)
  })
  test("commit options", () => {
    expect(resolveConfig({}).commit).toEqual({ enabled: true, branch: "dev", coordinator: "auto" })
    expect(resolveConfig({ requireCommit: false }).commit.enabled).toBe(false)
    expect(resolveConfig({ commitBranch: "main" }).commit.branch).toBe("main")
    expect(resolveConfig({}, { OPENCODE_GOAL_COMMIT_BRANCH: "release" }).commit.branch).toBe("release")
    expect(resolveConfig({}, { OPENCODE_GOAL_REQUIRE_COMMIT: "0" }).commit.enabled).toBe(false)
    expect(resolveConfig({}, { OPENCODE_GOAL_REQUIRE_COMMIT: "yes" }).commit.enabled).toBe(true)
    // env override wins over an explicitly set boolean option
    expect(resolveConfig({ requireCommit: true }, { OPENCODE_GOAL_REQUIRE_COMMIT: "0" }).commit.enabled).toBe(false)
    expect(resolveConfig({ requireCommit: false }, { OPENCODE_GOAL_REQUIRE_COMMIT: "1" }).commit.enabled).toBe(true)
    // unparseable env value falls back to the option, not the default
    expect(resolveConfig({ requireCommit: false }, { OPENCODE_GOAL_REQUIRE_COMMIT: "nonsense" }).commit.enabled).toBe(false)
    expect(resolveConfig({ coordinator: false }).commit.coordinator).toBe(false)
    expect(resolveConfig({ coordinator: true }).commit.coordinator).toBe(true)
    expect(resolveConfig({}, { OPENCODE_GOAL_COORDINATOR: "off" }).commit.coordinator).toBe(false)
    expect(resolveConfig({}, { OPENCODE_GOAL_COORDINATOR: "on" }).commit.coordinator).toBe(true)
  })
  test("a blank branch name falls back to the default", () => {
    expect(resolveConfig({ commitBranch: "   " }).commit.branch).toBe("dev")
    expect(resolveConfig({ commitBranch: "two words" }).commit.branch).toBe("dev")
  })
})

describe("config regression: an empty env model", () => {
  test("reads as unset and falls back to the configured model, never discards it", () => {
    expect(resolveConfig({ evaluator: { model: "a/b" } }, { OPENCODE_GOAL_MODEL: "" }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    expect(resolveConfig({ evaluator: { model: "a/b" } }, { OPENCODE_GOAL_MODEL: "   " }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    expect(resolveConfig({ model: "a/b" }, { OPENCODE_GOAL_MODEL: "" }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    // An empty option model falls back past it to a valid top-level one too.
    expect(resolveConfig({ evaluator: { model: "" }, model: "a/b" }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    // A non-empty invalid env value still yields no model (unchanged semantics).
    expect(resolveConfig({ evaluator: { model: "a/b" } }, { OPENCODE_GOAL_MODEL: "nope" }).evaluator.model).toBeUndefined()
  })
})
