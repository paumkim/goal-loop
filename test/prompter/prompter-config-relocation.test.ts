/**
 * Regression for the configFile relocation path. A config file that points at a second file is a
 * pointer plus a set of settings, not a pointer that erases every other setting it declared: keeping
 * the bootstrap fields under the relocated file preserves the pre-refactor behavior, while env still
 * wins over both. A missing relocation target must not silently reset the whole config to defaults.
 */
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../../src/prompter/config.ts"

describe("loadConfig configFile relocation", () => {
  test("keeps bootstrap settings, layers relocated settings over them, and still lets env win", () => {
    const repo = mkdtempSync(join(tmpdir(), "prompter-reloc-"))
    mkdirSync(join(repo, ".prompter"), { recursive: true })
    writeFileSync(join(repo, ".prompter", "config.json"), JSON.stringify({
      configFile: ".prompter/team.json",
      backlog: "BOOTSTRAP.md",
      baseBranch: "team",
      maxSpendUsd: 1,
    }))
    writeFileSync(join(repo, ".prompter", "team.json"), JSON.stringify({ maxTasksPerTick: 3, maxSpendUsd: 2 }))

    const config = loadConfig(repo, { PROMPTER_BACKLOG: "ENV.md" } as NodeJS.ProcessEnv)
    expect(config.configFile).toBe(".prompter/team.json")
    // Bootstrap fields survive the relocation.
    expect(config.baseBranch).toBe("team")
    // The relocated file overrides the bootstrap file on a field both declare.
    expect(config.maxSpendUsd).toBe(2)
    expect(config.maxTasksPerTick).toBe(3)
    // Env keeps final precedence.
    expect(config.backlog).toBe("ENV.md")
    rmSync(repo, { recursive: true, force: true })
  })

  test("a missing relocation target does not reset bootstrap settings to defaults", () => {
    const repo = mkdtempSync(join(tmpdir(), "prompter-reloc-missing-"))
    mkdirSync(join(repo, ".prompter"), { recursive: true })
    writeFileSync(join(repo, ".prompter", "config.json"), JSON.stringify({
      configFile: ".prompter/typo.json",
      backlog: "BOOTSTRAP.md",
      baseBranch: "team",
    }))

    const config = loadConfig(repo, {})
    expect(config.configFile).toBe(".prompter/typo.json")
    expect(config.backlog).toBe("BOOTSTRAP.md")
    expect(config.baseBranch).toBe("team")
    rmSync(repo, { recursive: true, force: true })
  })
})
