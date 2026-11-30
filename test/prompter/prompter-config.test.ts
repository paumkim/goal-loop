import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DEFAULT_CONFIG } from "../../src/prompter/defaults.ts"
import { envOverrides, isRepoAllowed, loadConfig, mergeConfig, normalize } from "../../src/prompter/config.ts"

describe("config", () => {
  test("defaults are the review-gated, capped baseline", () => {
    expect(DEFAULT_CONFIG.maxTasksPerTick).toBe(1)
    expect(DEFAULT_CONFIG.maxSpendUsd).toBe(2)
    expect(DEFAULT_CONFIG.requireCleanTree).toBe(true)
    expect(DEFAULT_CONFIG.prompts).toEqual(["maintenance/autonomous-maintainer.md"])
  })

  test("mergeConfig applies partial overrides and clamps ranges", () => {
    const merged = mergeConfig(DEFAULT_CONFIG, {
      maxSpendUsd: 999_999,
      maxTasksPerTick: 50,
      pollMs: 1,
      prompts: ["a.md", "b.md"],
    })
    expect(merged.maxSpendUsd).toBe(100_000)
    expect(merged.maxTasksPerTick).toBe(50)
    expect(merged.pollMs).toBe(500)
    expect(merged.prompts).toEqual(["a.md", "b.md"])
  })

  test("integer config fields reject partially numeric strings but accept whole integers", () => {
    // parseInt used to take a numeric prefix and ignore the rest, so these silently became numbers.
    for (const bad of ["5abc", "12px", "1e3", "5.9", "   "]) {
      expect(() => mergeConfig(DEFAULT_CONFIG, { maxTasksPerTick: bad })).toThrow(
        `expected an integer, got ${JSON.stringify(bad)}`,
      )
    }
    // Whole integer spellings, including sign and surrounding whitespace, still parse and clamp.
    expect(mergeConfig(DEFAULT_CONFIG, { maxTasksPerTick: "50" }).maxTasksPerTick).toBe(50)
    expect(mergeConfig(DEFAULT_CONFIG, { maxTasksPerTick: " 7 " }).maxTasksPerTick).toBe(7)
    expect(mergeConfig(DEFAULT_CONFIG, { maxTasksPerTick: "-3" }).maxTasksPerTick).toBe(1)
  })

  test("envOverrides reads PROMPTER_* variables", () => {
    const raw = envOverrides({
      PROMPTER_BACKLOG: "TASKS.md",
      PROMPTER_MAX_SPEND_USD: "1.5",
      PROMPTER_PROMPTS: "a.md,b.md",
      PROMPTER_REQUIRE_CLEAN_TREE: "false",
      PROMPTER_STOP_FILES: "/tmp/STOP,/var/STOP",
      PROMPTER_MODEL: "provider/model",
    } as NodeJS.ProcessEnv)
    expect(raw.backlog).toBe("TASKS.md")
    expect(raw.maxSpendUsd).toBe("1.5")
    expect(raw.prompts).toEqual(["a.md", "b.md"])
    expect(raw.requireCleanTree).toBe("false")
    expect(raw.stopFiles).toEqual(["/tmp/STOP", "/var/STOP"])
  })

  test("normalize resolves relative paths and validates model", () => {
    const config = normalize(mergeConfig(DEFAULT_CONFIG, {
      promptLibrary: "./prompts",
      plugin: "./plugin",
      stopFiles: ["STOP"],
      allowedRepos: ["."],
      stateFile: "journal.jsonl",
      model: "opencode/deepseek-v4.1-flash-free",
    }), "/repo")
    expect(config.promptLibrary).toBe("/repo/prompts")
    expect(config.plugin).toBe("/repo/plugin")
    expect(config.stopFiles).toEqual(["/repo/STOP"])
    expect(config.allowedRepos).toEqual(["/repo"])
    // Every path field resolves against the repo — a relative journal must not land in the CLI's CWD.
    expect(config.stateFile).toBe("/repo/journal.jsonl")
    expect(normalize(mergeConfig(DEFAULT_CONFIG, { stateFile: "/abs/journal.jsonl" }), "/repo").stateFile).toBe("/abs/journal.jsonl")
    expect(() => normalize(mergeConfig(DEFAULT_CONFIG, { model: "nope" }), "/repo")).toThrow(/provider\/model/)
    // Exact value-rendering is pinned: strings are double-quoted, numbers bare, across every throw site.
    expect(() => normalize(mergeConfig(DEFAULT_CONFIG, { model: "nope" }), "/repo")).toThrow('model must be "provider/model" (got "nope")')
    expect(() => mergeConfig(DEFAULT_CONFIG, { maxTasksPerTick: "abc" })).toThrow('expected an integer, got "abc"')
    expect(() => mergeConfig(DEFAULT_CONFIG, { maxSpendUsd: "abc" })).toThrow('expected a number, got "abc"')
    expect(() => mergeConfig(DEFAULT_CONFIG, { requireCleanTree: "maybe" })).toThrow('expected a boolean, got "maybe"')
  })

  test("isRepoAllowed enforces the configured whitelist without a CLI override", () => {
    const config = normalize(mergeConfig(DEFAULT_CONFIG, { allowedRepos: ["/repos/safe"] }), "/repos/safe")
    expect(isRepoAllowed(config, "/repos/safe")).toBe(true)
    expect(isRepoAllowed(config, "/repos/other")).toBe(false)
    // An empty whitelist is unrestricted — the default for local, single-repo use.
    expect(isRepoAllowed({ ...config, allowedRepos: [] }, "/repos/other")).toBe(true)
  })

  test("isRepoAllowed compares real directories, so symlinks agree with their targets", () => {
    const root = mkdtempSync(join(tmpdir(), "prompter-symlink-"))
    try {
      const allowed = join(root, "allowed")
      const outside = join(root, "outside")
      mkdirSync(allowed)
      mkdirSync(outside)
      const allowedLink = join(root, "allowed-link")
      const outsideLink = join(root, "outside-link")
      symlinkSync(allowed, allowedLink)
      symlinkSync(outside, outsideLink)

      const config = normalize(mergeConfig(DEFAULT_CONFIG, { allowedRepos: [allowed] }), root)
      // A symlink to an allowed repo is the same directory and must be admitted.
      expect(isRepoAllowed(config, allowedLink)).toBe(true)
      expect(isRepoAllowed(config, allowed)).toBe(true)
      // A symlink out of the allowlist is the outside directory and must be refused.
      expect(isRepoAllowed(config, outsideLink)).toBe(false)
      expect(isRepoAllowed(config, outside)).toBe(false)

      // An allowlist entry that is itself a symlink names the real target, so both spellings agree.
      const linkConfig = normalize(mergeConfig(DEFAULT_CONFIG, { allowedRepos: [allowedLink] }), root)
      expect(isRepoAllowed(linkConfig, allowed)).toBe(true)
      expect(isRepoAllowed(linkConfig, allowedLink)).toBe(true)
      expect(isRepoAllowed(linkConfig, outside)).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("isRepoAllowed falls back to the resolved path for a not-yet-created allowlist entry", () => {
    const missing = "/definitely/not/created/prompter-repo"
    const config = normalize(mergeConfig(DEFAULT_CONFIG, { allowedRepos: [missing] }), missing)
    expect(config.allowedRepos).toEqual([missing])
    expect(isRepoAllowed(config, missing)).toBe(true)
    expect(isRepoAllowed(config, `${missing}/elsewhere`)).toBe(false)
  })

  test("loadConfig reads config file then env, with env winning", () => {
    const repo = mkdtempSync(join(tmpdir(), "prompter-cfg-"))
    mkdirSync(join(repo, ".prompter"), { recursive: true })
    writeFileSync(join(repo, ".prompter", "config.json"), JSON.stringify({ backlog: "FILE.md", maxSpendUsd: 3 }))
    const config = loadConfig(repo, { PROMPTER_BACKLOG: "ENV.md" } as NodeJS.ProcessEnv)
    expect(config.backlog).toBe("ENV.md")
    expect(config.maxSpendUsd).toBe(3)
    rmSync(repo, { recursive: true, force: true })
  })
})
