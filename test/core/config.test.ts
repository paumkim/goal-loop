import { describe, expect, test } from "bun:test"
import { isInheritModelValue, parseModelRef, parseVerifyCommand, resolveConfig } from "../../src/core/foundation/config.ts"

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
    const env = resolveConfig({}, { GOAL_LOOP_MODEL: " parent " })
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
    const config = resolveConfig({ maxTurns: 10, stallTurns: -4 }, { GOAL_LOOP_CHECKIN_MINUTES: "0", GOAL_LOOP_MODEL: "x/y" })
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
})

describe("config regression: an empty env model", () => {
  test("reads as unset and falls back to the configured model, never discards it", () => {
    expect(resolveConfig({ evaluator: { model: "a/b" } }, { GOAL_LOOP_MODEL: "" }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    expect(resolveConfig({ evaluator: { model: "a/b" } }, { GOAL_LOOP_MODEL: "   " }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    expect(resolveConfig({ model: "a/b" }, { GOAL_LOOP_MODEL: "" }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    // An empty option model falls back past it to a valid top-level one too.
    expect(resolveConfig({ evaluator: { model: "" }, model: "a/b" }).evaluator.model).toEqual({ providerID: "a", id: "b" })
    // A non-empty invalid env value still yields no model (unchanged semantics).
    expect(resolveConfig({ evaluator: { model: "a/b" } }, { GOAL_LOOP_MODEL: "nope" }).evaluator.model).toBeUndefined()
  })
})

describe("config field shapes: present-but-invalid traces once per field, absent/blank/clamped stay silent", () => {
  const traced = (options: Record<string, unknown>, env: Record<string, string | undefined> = {}) => {
    const reported: string[] = []
    const config = resolveConfig(options, env, (error) => reported.push(String(error)))
    return { config, reported }
  }

  test("wrong-shaped sections trace and read as empty while valid siblings still resolve", () => {
    const { config, reported } = traced({ evaluator: "session", learning: 42, update: ["dev"], maxTurns: 5 })
    expect(config.maxTurns).toBe(5)
    expect(config.evaluator.mode).toBe("session")
    expect(config.learning.enabled).toBe(true)
    expect(config.update.channel).toBe("main")
    expect(reported).toHaveLength(3)
    expect(reported.join("\n")).toContain('"evaluator"')
    expect(reported.join("\n")).toContain('"learning"')
    expect(reported.join("\n")).toContain('"update"')
  })

  test("wrong-typed scalar fields trace and keep their defaults; numeric strings and clamped finite values do not", () => {
    const bad = traced({ maxTurns: "abc", stallTurns: Number.NaN, systemReminder: "yes", requireCommit: 1, evaluator: { consensus: "two", maxTranscriptChars: "20000" } })
    expect(bad.config.maxTurns).toBe(0)
    expect(bad.config.stallTurns).toBe(0)
    expect(bad.config.systemReminder).toBe(false)
    expect(bad.config.commit.enabled).toBe(true)
    expect(bad.config.evaluator.consensus).toBe(1)
    expect(bad.config.evaluator.maxTranscriptChars).toBe(20_000)
    expect(bad.reported).toHaveLength(5)
    const good = traced({ maxTurns: -4, stallTurns: "7", evaluator: { consensus: 2 } })
    expect(good.config.maxTurns).toBe(0)
    expect(good.config.stallTurns).toBe(7)
    expect(good.config.evaluator.consensus).toBe(2)
    expect(good.reported).toEqual([])
  })

  test("invalid enum/branch/model/coordinator values trace; a throwing hook is fenced", () => {
    const { config, reported } = traced({ commitBranch: "two words", coordinator: "maybe", evaluator: { mode: "turbo", model: 42 }, update: { channel: "deev", mode: "sometimes" } })
    expect(config.commit.branch).toBe("dev")
    expect(config.commit.coordinator).toBe("auto")
    expect(config.evaluator.model).toBeUndefined()
    expect(config.update).toEqual({ channel: "main", mode: "auto" })
    expect(reported.length).toBeGreaterThanOrEqual(5)
    expect(() => resolveConfig({ evaluator: "x" }, {}, () => { throw new Error("hook exploded") })).not.toThrow()
  })

  test("revoked array carriers trace as invalid and read as absent instead of throwing", () => {
    const revoked = () => {
      const handle = Proxy.revocable([], {})
      handle.revoke()
      return handle.proxy
    }
    expect(parseVerifyCommand(revoked())).toBeUndefined()
    const { config, reported } = traced({ workModels: revoked(), evaluator: { verifyChecks: revoked() } })
    expect(config.workModels).toEqual([])
    expect(config.evaluator.verifyChecks).toEqual([])
    expect(reported.join("\n")).toContain("workModels")
    expect(reported.join("\n")).toContain("evaluator.verifyChecks")
  })

  test("a padded coordinator \"auto\" reads as unset like the exact spelling: no trace, and it falls through to the valid source", () => {
    const padded = traced({ coordinator: " auto " })
    expect(padded.config.commit.coordinator).toBe("auto")
    expect(padded.reported).toEqual([])
    const envPadded = traced({ coordinator: true }, { GOAL_LOOP_COORDINATOR: " auto " })
    expect(envPadded.config.commit.coordinator).toBe(true)
    expect(envPadded.reported).toEqual([])
  })

  test("unrecognized verifyProfile values trace once and fall through to the valid configured value; default/broad (trimmed) stay silent", () => {
    for (const bad of ["broda", "Broad", "wide"]) {
      const fromOption = traced({ evaluator: { verifyProfile: bad } })
      expect(fromOption.config.evaluator.verifyProfile).toBe("default")
      expect(fromOption.reported).toHaveLength(1)
      expect(fromOption.reported[0]).toContain('"evaluator.verifyProfile"')
      const fromEnv = traced({ evaluator: { verifyProfile: "broad" } }, { GOAL_LOOP_VERIFY_PROFILE: bad })
      expect(fromEnv.config.evaluator.verifyProfile).toBe("broad")
      expect(fromEnv.reported).toHaveLength(1)
      const bothBad = traced({ evaluator: { verifyProfile: bad } }, { GOAL_LOOP_VERIFY_PROFILE: "nope" })
      expect(bothBad.config.evaluator.verifyProfile).toBe("default")
      expect(bothBad.reported).toHaveLength(1)
    }
    const nonString = traced({ evaluator: { verifyProfile: 42 } })
    expect(nonString.config.evaluator.verifyProfile).toBe("default")
    expect(nonString.reported).toHaveLength(1)
    const good = traced({ evaluator: { verifyProfile: " broad " } }, { GOAL_LOOP_VERIFY_PROFILE: "broad" })
    expect(good.config.evaluator.verifyProfile).toBe("broad")
    expect(good.reported).toEqual([])
    const blankEnv = traced({ evaluator: { verifyProfile: "broad" } }, { GOAL_LOOP_VERIFY_PROFILE: "  " })
    expect(blankEnv.config.evaluator.verifyProfile).toBe("broad")
    expect(blankEnv.reported).toEqual([])
  })

  test("an invalid env int traces and falls through to the valid configured value instead of shadowing it with the default", () => {
    const { config, reported } = traced({ maxLoops: 9 }, { GOAL_LOOP_MAX_LOOPS: "abc", GOAL_LOOP_MAX_TURNS: "" })
    expect(config.maxLoops).toBe(9)
    expect(reported.some((line) => line.includes('"maxLoops"'))).toBe(true)
    expect(reported.some((line) => line.includes('"maxTurns"'))).toBe(false)
  })

  test("absent, blank env, and clamped values report nothing", () => {
    const { reported } = traced(
      { evaluator: { verifyCommand: "bun run check", verifyTimeoutMs: 123_000, verifyProfile: "broad", verifyConcurrency: 4 }, learning: { path: "custom/learnings.jsonl" }, maxTurns: 0 },
      { GOAL_LOOP_VERIFY_COMMAND: "", GOAL_LOOP_VERIFY_TIMEOUT_MS: "  ", GOAL_LOOP_VERIFY_PROFILE: "", GOAL_LOOP_VERIFY_CONCURRENCY: "", GOAL_LOOP_LEARNING_LOG_PATH: "", GOAL_LOOP_MODEL: "" },
    )
    expect(reported).toEqual([])
  })

  test("dropped or salvaged verify checks trace per entry while valid siblings still run", () => {
    const { config, reported } = traced({
      evaluator: {
        verifyChecks: [
          { command: 42 },
          "not-a-check",
          { command: "bun run ok", type: "bogus", when: "sometimes", evidence: "artifact", artifactPatterns: [42, ""] },
          { command: "bun run fine", evidence: "artifact", artifactPatterns: "docs/** || src/**" },
          ["not", "a", "check"],
        ],
      },
    })
    expect(config.evaluator.verifyChecks).toEqual([
      expect.objectContaining({ command: "bun run fine", evidence: "artifact", artifactPatterns: ["docs/**", "src/**"] }),
    ])
    expect(reported.join("\n")).toContain("verifyChecks[0].command")
    expect(reported.join("\n")).toContain("verifyChecks[1]")
    expect(reported.join("\n")).toContain("verifyChecks[2]")
    // An array is not a check object: the shared isRecord guard rejects it exactly like the inline one.
    expect(reported.join("\n")).toContain('verifyChecks[4]" has invalid shape: expected a check object')
    const nonArray = traced({ evaluator: { verifyChecks: { command: "bun run check" } } })
    expect(nonArray.config.evaluator.verifyChecks).toEqual([])
    expect(nonArray.reported.join("\n")).toContain('"evaluator.verifyChecks"')
  })

  test("argv verify commands are kept verbatim; malformed argv traces and drops", () => {
    const { config, reported } = traced({
      evaluator: {
        verifyChecks: [
          { id: "empty-arg", type: "tests", command: ["bun", "test", ""] },
          { id: "argv", type: "tests", command: ["bun", "test", "a; b", "$HOME"] },
          { id: "empty", type: "tests", command: [] },
          { id: "mixed", type: "tests", command: ["bun", 42] },
          { id: "blank-head", type: "tests", command: ["", "test"] },
        ],
      },
    })
    expect(config.evaluator.verifyChecks).toEqual([
      expect.objectContaining({ id: "empty-arg", command: ["bun", "test", ""] }),
      expect.objectContaining({ id: "argv", command: ["bun", "test", "a; b", "$HOME"] }),
    ])
    expect(reported.join("\n")).toContain("verifyChecks[2].command")
    expect(reported.join("\n")).toContain("verifyChecks[3].command")
    expect(reported.join("\n")).toContain("verifyChecks[4].command")
  })

  test("JSON argv strings resolve as argv for env and legacy verifyCommand; bracket shell stays a string", () => {
    const fromEnv = resolveConfig({}, { GOAL_LOOP_VERIFY_COMMAND: '["bun","test","a; b"]' })
    expect(fromEnv.evaluator.verifyCommand).toEqual(["bun", "test", "a; b"])
    expect(fromEnv.evaluator.verifyChecks).toEqual([expect.objectContaining({ command: ["bun", "test", "a; b"] })])
    const fromConfig = resolveConfig({ evaluator: { verifyCommand: '["bun","run","check"]' } })
    expect(fromConfig.evaluator.verifyCommand).toEqual(["bun", "run", "check"])
    const shell = resolveConfig({}, { GOAL_LOOP_VERIFY_COMMAND: "[ -f x ] && bun test" })
    expect(shell.evaluator.verifyCommand).toBe("[ -f x ] && bun test")
    const malformed = resolveConfig({}, { GOAL_LOOP_VERIFY_COMMAND: '["bun", 42]' })
    expect(malformed.evaluator.verifyCommand).toBe('["bun", 42]')
    const emptyHead = resolveConfig({}, { GOAL_LOOP_VERIFY_COMMAND: '["", "test"]' })
    expect(emptyHead.evaluator.verifyCommand).toBe('["", "test"]')
  })
})
