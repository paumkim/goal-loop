/**
 * Unit tests for script/diag/model-switch.ts. Pure helpers only: no API calls and no
 * reads of the real OpenCode model catalog. These pin the model-reference forms the
 * CLI accepts and the top-level-tab selection used by `bun run model tabs <model>`.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  formatRef,
  parseModelRef,
  resolveModel,
  switchBody,
  topLevelTabs,
  type ModelCatalog,
  type SessionRef,
} from "../../script/diag/model-switch.ts"

const catalog: ModelCatalog = {
  recent: [
    { providerID: "opencode", modelID: "hy4-flash-free" },
    { providerID: "9router-go", modelID: "TokenHarbor-Free" },
    { providerID: "kilo", modelID: "nvidia/nemotron-3.5-super-vl:free" },
  ],
  variants: {
    "opencode/hy4-flash-free": "high",
    "9router-go/TokenHarbor-Free": "high",
  },
}

describe("parseModelRef", () => {
  test("parses an explicit provider/id", () => {
    expect(parseModelRef("opencode/hy4-flash-free")).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
    })
  })

  test("parses an explicit provider/id#variant", () => {
    expect(parseModelRef("opencode/hy4-flash-free#high")).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
      variant: "high",
    })
  })

  test("keeps slashes inside the model id", () => {
    expect(parseModelRef("kilo/nvidia/nemotron-3.5-super-vl:free")).toEqual({
      providerID: "kilo",
      id: "nvidia/nemotron-3.5-super-vl:free",
    })
  })

  test("rejects bare ids, empty input and empty variants", () => {
    expect(parseModelRef("hy4-flash-free")).toBeUndefined()
    expect(parseModelRef("")).toBeUndefined()
    expect(parseModelRef("opencode/hy4-flash-free#")).toBeUndefined()
    expect(parseModelRef("/hy4-flash-free")).toBeUndefined()
  })
})

describe("resolveModel", () => {
  test("prefers an explicit ref over the catalog", () => {
    expect(resolveModel("opencode/hy4-flash-free#low", catalog)).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
      variant: "low",
    })
  })

  test("applies the saved variant to an explicit provider/id without one", () => {
    expect(resolveModel("opencode/hy4-flash-free", catalog)).toEqual({
      providerID: "opencode",
      id: "hy4-flash-free",
      variant: "high",
    })
  })

  test("resolves a bare model id and applies its saved variant", () => {
    expect(resolveModel("TokenHarbor-Free", catalog)).toEqual({
      providerID: "9router-go",
      id: "TokenHarbor-Free",
      variant: "high",
    })
  })

  test("resolves a provider/model pair by suffix", () => {
    expect(resolveModel("nemotron-3.5-super-vl:free", catalog)).toEqual({
      providerID: "kilo",
      id: "nvidia/nemotron-3.5-super-vl:free",
    })
  })

  test("returns undefined for unknown models", () => {
    expect(resolveModel("not-a-model", catalog)).toBeUndefined()
    expect(resolveModel("   ", catalog)).toBeUndefined()
  })
})

describe("switchBody", () => {
  test("wraps the ref in the session.switchModel request shape", () => {
    expect(switchBody({ providerID: "opencode", id: "hy4-flash-free", variant: "high" })).toBe(
      '{"model":{"providerID":"opencode","id":"hy4-flash-free","variant":"high"}}',
    )
  })
})

describe("topLevelTabs", () => {
  const cwd = "/repo/goal-loop"
  const sessions: SessionRef[] = [
    { id: "tab-1", location: { directory: cwd } },
    { id: "child-1", parentID: "tab-1", location: { directory: cwd } },
    { id: "other-project", location: { directory: "/somewhere/else" } },
    { id: "no-location" },
  ]

  test("keeps only top-level sessions in the current project", () => {
    expect(topLevelTabs(sessions, cwd).map((session) => session.id)).toEqual(["tab-1"])
  })

  test("guards null and non-record entries at runtime without crashing", () => {
    const malformed = [null, "x", 42, undefined, { id: "tab-1", location: { directory: cwd } }] as unknown as SessionRef[]
    expect(topLevelTabs(malformed, cwd).map((session) => session.id)).toEqual(["tab-1"])
    expect(topLevelTabs(null as unknown as SessionRef[], cwd)).toEqual([])
  })
})

describe("formatRef", () => {
  test("renders provider/id with an optional variant", () => {
    expect(formatRef({ providerID: "opencode", id: "hy4-flash-free" })).toBe("opencode/hy4-flash-free")
    expect(formatRef({ providerID: "opencode", id: "hy4-flash-free", variant: "high" })).toBe(
      "opencode/hy4-flash-free#high",
    )
  })
})

describe("CLI extra positional arguments", () => {
  const SCRIPT = join(import.meta.dir, "..", "..", "script", "diag", "model-switch.ts")
  const run = (args: string[], modelCatalogJson?: string) => {
    const home = mkdtempSync(join(tmpdir(), "model-switch-home-"))
    try {
      if (modelCatalogJson !== undefined) {
        const catalogDir = join(home, ".local", "state", "opencode")
        mkdirSync(catalogDir, { recursive: true })
        writeFileSync(join(catalogDir, "model.json"), modelCatalogJson)
      }
      // Stub `opencode` on PATH so the tabs probe (`session.list`) fails fast
      // instead of calling the real binary (slow, host-dependent).
      const stubBin = join(home, "bin")
      mkdirSync(stubBin, { recursive: true })
      writeFileSync(join(stubBin, "opencode"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
      return spawnSync("bun", [SCRIPT, ...args], {
        cwd: home,
        encoding: "utf8",
        env: { ...process.env, HOME: home, PATH: `${stubBin}:${process.env.PATH ?? ""}` },
      })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }

  const catalogJson = JSON.stringify({
    recent: [{ providerID: "9router-go", modelID: "TokenHarbor-Free" }],
    variant: { "9router-go/TokenHarbor-Free": "high" },
  })

  test("list, tabs, and shorthand reject extra positional arguments with exit 1", () => {
    for (const args of [
      ["list", "extra"],
      ["tabs", "opencode/hy4-flash-free", "extra"],
      ["opencode/hy4-flash-free", "extra"],
      ["--dry-run", "list", "extra"],
    ]) {
      const result = run(args)
      expect(result.status, args.join(" ")).toBe(1)
      expect(`${result.stdout}${result.stderr}`).toContain("unexpected extra")
    }
  })

  test("a duplicate --dry-run exits 1 before any catalog or API work", () => {
    for (const args of [
      ["--dry-run", "--dry-run", "list"],
      ["list", "--dry-run", "--dry-run"],
    ]) {
      const result = run(args)
      expect(result.status, args.join(" ")).toBe(1)
      expect(result.stderr).toContain("duplicate --dry-run")
      expect(result.stdout).not.toContain("no recent models")
    }
  })

  test("set still accepts multiple session ids (missing-model and unknown-id paths unchanged)", () => {
    const setNoIds = run(["set", "opencode/hy4-flash-free"])
    expect(setNoIds.status).toBe(1)
    expect(setNoIds.stderr).toContain("needs at least one session id")
    const setDryRun = run(["--dry-run", "set", "opencode/hy4-flash-free", "ses_1", "ses_2"])
    expect(setDryRun.status).toBe(0)
    expect(setDryRun.stdout).toContain("[dry-run] ses_1")
    expect(setDryRun.stdout).toContain("[dry-run] ses_2")
  })

  test("bare-name shorthand resolves against the catalog instead of printing help", () => {
    const result = run(["TokenHarbor-Free"], catalogJson)
    // Resolution reaches the tabs probe, which fails on the stubbed binary.
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain("shorthand for 'tabs <model>'")
    expect(result.stderr).toContain("session.list")
  })

  test("bare-name shorthand still rejects extra positional arguments", () => {
    const result = run(["TokenHarbor-Free", "extra"], catalogJson)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("unexpected extra")
  })

  test("unresolvable bare name still prints help with exit 1", () => {
    const result = run(["not-a-model"], catalogJson)
    expect(result.status).toBe(1)
    expect(result.stdout).toContain("shorthand for 'tabs <model>'")
    expect(result.stderr).not.toContain("session.list")
  })
})
