/**
 * Argv residuals left by the script-argv sweeps: flag-like values eaten as positional
 * values, extra args silently ignored, and no-arg scripts ignoring argv entirely.
 * Shape errors fail loud with clean usage (build keeps its pinned exit 1; the rest exit 2)
 * before any build, roster, config write, or scan. Runtime failures keep their old codes.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseSelfcleanupArgs } from "../../script/gate/selfcleanup.ts"

const REPO = join(import.meta.dir, "..", "..")

interface Run {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

function runScript(rel: string, args: readonly string[]): Run {
  const completed = spawnSync("bun", [join(REPO, rel), ...args], { cwd: REPO, encoding: "utf8", timeout: 30_000 })
  return { status: completed.status, stdout: completed.stdout ?? "", stderr: completed.stderr ?? "" }
}

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

function distLeftovers(): string[] {
  return readdirSync(join(REPO, "dist")).filter((name) => name.startsWith(".check-") || name.startsWith(".build-"))
}

describe("build argv residual", () => {
  test("a flag-like or empty --target value, a duplicate --target, or a duplicate --check exits 1 before any build", () => {
    const scratchDir = tmpDir("build-argv-residual-")
    try {
      const artifactBefore = readFileSync(join(REPO, "dist", "tui.js"), "utf8")
      const cases: string[][] = [
        ["--target", "--check"],
        ["--check", "--target"],
        ["--target", join(scratchDir, "first.js"), "--target", join(scratchDir, "second.js")],
        ["--check", "--check"],
        ["--target", join(scratchDir, "ok.js"), "--check", "--check"],
        ["--target", ""],
        ["--target", "   "],
      ]
      for (const args of cases) {
        const run = runScript("script/gate/build.ts", args)
        expect(run.status).toBe(1)
        expect(run.stderr).toContain("usage:")
        expect(run.stdout).not.toContain("built")
        expect(run.stdout).not.toContain("matches a fresh build")
      }
      expect(readFileSync(join(REPO, "dist", "tui.js"), "utf8")).toBe(artifactBefore)
      expect(distLeftovers()).toEqual([])
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
  })
})

describe("build argv sole help", () => {
  test("sole -h/--help exits 0 with usage on stdout before any build; combined help keeps the pinned exit 1", () => {
    const artifactBefore = readFileSync(join(REPO, "dist", "tui.js"), "utf8")
    for (const flag of ["--help", "-h"]) {
      const run = runScript("script/gate/build.ts", [flag])
      expect(run.status, flag).toBe(0)
      expect(run.stdout).toContain("usage: bun script/gate/build.ts [--check] [--target <file>]")
      expect(run.stderr).toBe("")
      expect(run.stdout).not.toContain("built")
    }
    for (const args of [["--check", "--help"], ["--help", "extra"]] as const) {
      const run = runScript("script/gate/build.ts", [...args])
      expect(run.status, args.join(" ")).toBe(1)
      expect(run.stderr).toContain("usage:")
      expect(run.stdout).not.toContain("built")
      expect(run.stdout).not.toContain("matches a fresh build")
    }
    expect(readFileSync(join(REPO, "dist", "tui.js"), "utf8")).toBe(artifactBefore)
    expect(distLeftovers()).toEqual([])
  })
})

describe("tabs argv residual", () => {
  test("an unknown command exits 2 with usage and the unknown-command text, no stack shape", () => {
    const run = runScript("script/diag/tabs.ts", ["bogus-cmd"])
    expect(run.status).toBe(2)
    expect(run.stderr).toContain("usage:")
    expect(run.stderr).toContain('unknown command "bogus-cmd"')
    expect(run.stderr).not.toContain("    at ")
    expect(run.stdout).toBe("")
  })

  test("new/open missing target or a bad option token exits 2 before any session work", () => {
    const cases: Array<{ args: string[]; usage: string }> = [
      { args: ["new"], usage: "usage: tabs new" },
      { args: ["open"], usage: "usage: tabs open" },
      { args: ["new", "   "], usage: "usage: tabs new" },
      { args: ["open", " "], usage: "usage: tabs open" },
      { args: ["new", " ", "prompt"], usage: "usage: tabs new" },
      { args: ["new", "--bogus"], usage: "usage: tabs new" },
      { args: ["new", "Title", "-prompt"], usage: "usage: tabs new" },
      { args: ["open", "#1", "--bogus"], usage: "usage: tabs open" },
      { args: ["new", "Title", "--no-tui", "--no-tui"], usage: "usage: tabs new" },
      { args: ["open", "#1", "--no-tui", "--no-tui"], usage: "usage: tabs open" },
    ]
    for (const { args, usage } of cases) {
      const run = runScript("script/diag/tabs.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain(usage)
      expect(run.stderr).not.toContain("    at ")
      expect(run.stdout).toBe("")
    }
  })

  test("list/count/help with extra args exit 2 before the roster; sole help still prints the header", () => {
    for (const command of ["list", "count", "help"]) {
      const run = runScript("script/diag/tabs.ts", [command, "extra"])
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
      expect(run.stdout).toBe("")
      expect(run.stderr).not.toContain("could not list sessions")
    }
    for (const flag of ["help", "--help", "-h"]) {
      const run = runScript("script/diag/tabs.ts", [flag])
      expect(run.status).toBe(0)
      expect(run.stdout).toContain("tabs: instant roster")
    }
  })
})

describe("e2e argv residual", () => {
  test("no args, a flag-like project, and extra args exit 2; sole --help exits 0", () => {
    const projectDir = tmpDir("e2e-argv-residual-")
    try {
      const noArgs = runScript("script/release/e2e.ts", [])
      expect(noArgs.status).toBe(2)
      expect(noArgs.stderr).toContain("usage: bun script/release/e2e.ts")
      expect(noArgs.stdout).toBe("")

      for (const flag of ["--help", "-h"]) {
        const run = runScript("script/release/e2e.ts", [flag])
        expect(run.status).toBe(0)
        expect(run.stdout).toContain("usage: bun script/release/e2e.ts")
      }

      const bogusProject = runScript("script/release/e2e.ts", ["--bogus"])
      expect(bogusProject.status).toBe(2)
      expect(bogusProject.stderr).toContain("usage: bun script/release/e2e.ts")

      // A flag-like model arg is a mistyped flag: usage exit 2 before parseModelArg throws.
      const bogusModel = runScript("script/release/e2e.ts", [projectDir, "--bogus"])
      expect(bogusModel.status).toBe(2)
      expect(bogusModel.stderr).toContain("usage: bun script/release/e2e.ts")
      expect(bogusModel.stdout).toBe("")

      const extra = runScript("script/release/e2e.ts", [projectDir, "opencode/model", "condition", "extra"])
      expect(extra.status).toBe(2)
      expect(extra.stderr).toContain("usage: bun script/release/e2e.ts")
      expect(existsSync(join(projectDir, ".opencode"))).toBe(false)

      // A blank arg (empty or whitespace-only) is not "absent": "" as the project
      // used to resolve to the cwd and start a server there; as model/condition
      // it failed much later (or, whitespace-only, slipped through to a stack).
      for (const args of [[""], [projectDir, ""], [projectDir, "opencode/model", ""], ["   "], [projectDir, "   "], [projectDir, "opencode/model", "   "]] as const) {
        const empty = runScript("script/release/e2e.ts", args)
        expect(empty.status).toBe(2)
        expect(empty.stderr).toContain("usage: bun script/release/e2e.ts")
        expect(empty.stdout).toBe("")
      }
      expect(existsSync(join(projectDir, ".opencode"))).toBe(false)
    } finally {
      rmSync(projectDir, { recursive: true, force: true })
    }
  })
})

describe("tui-load-check argv residual", () => {
  test("an empty entry arg exits 2 with usage instead of load-checking the cwd entry", () => {
    const run = runScript("script/gate/tui-load-check.ts", [""])
    expect(run.status).toBe(2)
    expect(run.stderr).toContain("usage: bun script/gate/tui-load-check.ts <tui entry>")
    expect(run.stdout).toBe("")
  })
})

describe("diagnostics-summary argv residual", () => {
  test("extra or flag-like args exit 2 before loading; a valid dir still reports artifacts: 0", () => {
    const dir = tmpDir("diagnostics-argv-residual-")
    try {
      const valid = runScript("script/diag/diagnostics-summary.ts", [dir])
      expect(valid.status).toBe(0)
      expect(valid.stdout).toContain("artifacts: 0")

      const extra = runScript("script/diag/diagnostics-summary.ts", [dir, "extra"])
      expect(extra.status).toBe(2)
      expect(extra.stderr).toContain("usage: bun script/diag/diagnostics-summary.ts [directory]")
      expect(extra.stdout).toBe("")

      const bogus = runScript("script/diag/diagnostics-summary.ts", ["--bogus"])
      expect(bogus.status).toBe(2)
      expect(bogus.stderr).toContain("usage: bun script/diag/diagnostics-summary.ts [directory]")
      expect(bogus.stdout).toBe("")

      for (const flag of ["--help", "-h"]) {
        const run = runScript("script/diag/diagnostics-summary.ts", [flag])
        expect(run.status).toBe(0)
        expect(run.stdout).toContain("usage: bun script/diag/diagnostics-summary.ts [directory]")
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an empty or whitespace-only directory arg exits 2 with usage instead of an empty report", () => {
    for (const blankArg of ["", "   "]) {
      const blankRun = runScript("script/diag/diagnostics-summary.ts", [blankArg])
      expect(blankRun.status).toBe(2)
      expect(blankRun.stderr).toContain("usage: bun script/diag/diagnostics-summary.ts [directory]")
      expect(blankRun.stdout).toBe("")
    }
  })
})

describe("no-arg gate/audit scripts reject argv", () => {
  const NO_ARG_SCRIPTS = [
    "script/gate/invariant-sweep.ts",
    "script/gate/src-read-lint.ts",
    "script/gate/wiring-audit.ts",
    "script/diag/todo-triage-audit.ts",
  ]

  test("any non-help argv exits 2 with usage on stderr before the scan", () => {
    for (const rel of NO_ARG_SCRIPTS) {
      for (const args of [["--bogus"], ["extra"], ["--help", "extra"]]) {
        const run = runScript(rel, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("usage:")
        expect(run.stdout).toBe("")
      }
    }
  })

  test("sole -h/--help exits 0 with usage on stdout (wiring-audit pinned)", () => {
    for (const rel of NO_ARG_SCRIPTS) {
      for (const flag of ["--help", "-h"]) {
        const run = runScript(rel, [flag])
        expect(run.status).toBe(0)
        expect(run.stdout).toContain("usage:")
      }
    }
  })
})

describe("selfcleanup argv residual", () => {
  test("a duplicate --apply is a parse error, not a silent second apply", () => {
    expect(() => parseSelfcleanupArgs(["--apply", "--apply"])).toThrow("duplicate --apply")
    expect(() => parseSelfcleanupArgs(["--apply", "--only", "ledger", "--apply"])).toThrow("duplicate --apply")
    expect(parseSelfcleanupArgs(["--apply"]).apply).toBe(true)
  })
})

describe("rearm argv residual", () => {
  test("a duplicate --check exits 1 before any audit section runs", () => {
    const run = runScript("script/diag/rearm.ts", ["--check", "--check"])
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("rearm: duplicate --check")
    expect(run.stdout).toBe("")
  })
})

describe("docs-auto argv residual", () => {
  test("an empty or flag-like base-ref exits 2 with usage before any read or write", () => {
    const specBefore = readFileSync(join(REPO, "SPEC.md"), "utf8")
    const changelogBefore = readFileSync(join(REPO, "docs", "changelog.html"), "utf8")
    for (const base of ["", "   ", "--bogus"]) {
      const run = runScript("script/gate/docs-auto.ts", ["argv-residual-probe", base])
      expect(run.status, JSON.stringify(base)).toBe(2)
      expect(run.stderr).toContain("usage: bun script/gate/docs-auto.ts <slug> [base-ref]")
      expect(run.stdout).toBe("")
    }
    expect(readFileSync(join(REPO, "SPEC.md"), "utf8")).toBe(specBefore)
    expect(readFileSync(join(REPO, "docs", "changelog.html"), "utf8")).toBe(changelogBefore)
  })
})
