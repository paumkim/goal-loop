/**
 * Argv residuals left by the script-argv sweeps: dash-led model-switch session ids,
 * duplicate coordinator-bench flags, order-dependent rearm help, render scripts
 * silently ignoring unknown argv, docs-watch validating after the repo probe, and
 * gate/diag scripts with no sole -h/--help path. Each script keeps its pinned
 * shape-error code (model-switch/rearm 1, the rest 2, check-boundaries 1).
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const REPO = join(import.meta.dir, "..", "..")

interface Run {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

function runScript(rel: string, args: readonly string[], cwd: string = REPO): Run {
  const spawned = spawnSync("bun", [join(REPO, rel), ...args], { cwd, encoding: "utf8", timeout: 30_000 })
  return { status: spawned.status, stdout: spawned.stdout ?? "", stderr: spawned.stderr ?? "" }
}

function runRender(rel: string, args: readonly string[]): Run {
  const spawned = spawnSync("bun", ["--preload", "@opentui/solid/preload", join(REPO, rel), ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  return { status: spawned.status, stdout: spawned.stdout ?? "", stderr: spawned.stderr ?? "" }
}

// model-switch resolves its catalog from HOME; an empty home keeps the explicit-ref
// path deterministic and never calls the API under --dry-run.
function runModelSwitch(args: readonly string[]): Run {
  const homeDir = mkdtempSync(join(tmpdir(), "model-switch-last-mile-home-"))
  try {
    const spawned = spawnSync("bun", [join(REPO, "script/diag/model-switch.ts"), ...args], {
      cwd: homeDir,
      encoding: "utf8",
      env: { ...process.env, HOME: homeDir },
    })
    return { status: spawned.status, stdout: spawned.stdout ?? "", stderr: spawned.stderr ?? "" }
  } finally {
    rmSync(homeDir, { recursive: true, force: true })
  }
}

describe("model-switch argv last mile", () => {
  test("set rejects dash-led session ids before any dry-run output", () => {
    for (const args of [
      ["--dry-run", "set", "opencode/hy4-flash-free", "--bogus"],
      ["--dry-run", "set", "opencode/hy4-flash-free", "ses_1", "--bogus"],
    ]) {
      const spawned = runModelSwitch(args)
      expect(spawned.status, args.join(" ")).toBe(1)
      expect(spawned.stderr).toContain('invalid session id "--bogus"')
      expect(spawned.stdout).not.toContain("[dry-run]")
    }
  })

  test("help with extras exits 1; sole --help still prints help and exits 0", () => {
    for (const args of [
      ["--help", "extra"],
      ["help", "extra"],
    ]) {
      const spawned = runModelSwitch(args)
      expect(spawned.status, args.join(" ")).toBe(1)
      expect(spawned.stderr).toContain("unexpected extra")
      expect(spawned.stdout).not.toContain("bun run model tabs")
    }
    const sole = runModelSwitch(["--help"])
    expect(sole.status).toBe(0)
    expect(sole.stdout).toContain("bun run model tabs")
  })
})

describe("coordinator-bench argv last mile", () => {
  test("a repeated flag exits 2 with usage before any bench output", () => {
    for (const args of [
      ["--leases", "5", "--leases", "9"],
      ["--runs", "1", "--runs", "2"],
      ["--coordinator", "/tmp/first", "--coordinator", "/tmp/second"],
    ]) {
      const spawned = runScript("script/diag/coordinator-bench.ts", args)
      expect(spawned.status, args.join(" ")).toBe(2)
      expect(spawned.stderr).toContain("usage: bun script/diag/coordinator-bench.ts")
      expect(spawned.stdout).not.toContain("timings")
    }
  }, 30_000)

  test("sole -h/--help exits 0 with usage on stdout", () => {
    for (const flag of ["--help", "-h"]) {
      const spawned = runScript("script/diag/coordinator-bench.ts", [flag])
      expect(spawned.status).toBe(0)
      expect(spawned.stdout).toContain("usage: bun script/diag/coordinator-bench.ts")
    }
  })
})

describe("rearm argv last mile", () => {
  test("-h/--help combined with anything else exits 1 in either order", () => {
    for (const args of [
      ["--help", "--bogus"],
      ["--bogus", "--help"],
    ]) {
      const spawned = runScript("script/diag/rearm.ts", args)
      expect(spawned.status, args.join(" ")).toBe(1)
      expect(spawned.stdout).not.toContain("Usage: bun script/diag/rearm.ts")
    }
  })

  test("sole -h/--help exits 0 with help on stdout", () => {
    for (const flag of ["--help", "-h"]) {
      const spawned = runScript("script/diag/rearm.ts", [flag])
      expect(spawned.status).toBe(0)
      expect(spawned.stdout).toContain("Usage: bun script/diag/rearm.ts")
    }
  })
})

describe("render script argv last mile", () => {
  test("render-card rejects anything but --mono with usage exit 2", () => {
    const spawned = runRender("script/render/render-card.tsx", ["--bogus"])
    expect(spawned.status).toBe(2)
    expect(spawned.stderr).toContain("usage: bun --preload @opentui/solid/preload script/render/render-card.tsx [--mono]")
    expect(spawned.stdout).not.toContain("=== card")
  }, 30_000)

  test("render-pill rejects unknown flags and malformed explicit --width values", () => {
    for (const [args, expected] of [
      [["--widht=80"], "usage:"],
      [["--width=abc"], "--width must be a positive finite number"],
      [["--width="], "--width must be a positive finite number"],
      [["--width=0"], "--width must be a positive finite number"],
    ] as const) {
      const spawned = runRender("script/render/render-pill.tsx", args)
      expect(spawned.status, args.join(" ")).toBe(2)
      expect(spawned.stderr).toContain(expected)
      expect(spawned.stdout).not.toContain("ambient pill")
    }
  }, 30_000)

  test("render-slot rejects malformed --width and positional argv", () => {
    for (const [args, expected] of [
      [["--width=abc"], "--width must be a positive finite number"],
      [["extra"], "usage:"],
    ] as const) {
      const spawned = runRender("script/render/render-slot.tsx", args)
      expect(spawned.status, args.join(" ")).toBe(2)
      expect(spawned.stderr).toContain(expected)
      expect(spawned.stdout).not.toContain("=== slot")
    }
  }, 30_000)

  test("render-dialog rejects unknown flags and a bare --width", () => {
    for (const args of [["--bogus"], ["--width"]] as const) {
      const spawned = runRender("script/render/render-dialog.tsx", args)
      expect(spawned.status, args.join(" ")).toBe(2)
      expect(spawned.stderr).toContain("usage: bun --preload @opentui/solid/preload script/render/render-dialog.tsx")
      expect(spawned.stdout).not.toContain("/goal")
    }
  }, 30_000)

  test("render-history rejects unknown flags and a third positional", () => {
    for (const args of [["--bogus"], ["10", "20", "30"]] as const) {
      const spawned = runRender("script/render/render-history.tsx", args)
      expect(spawned.status, args.join(" ")).toBe(2)
      expect(spawned.stderr).toContain("usage: bun --preload @opentui/solid/preload script/render/render-history.tsx")
      expect(spawned.stdout).not.toContain("plain ·")
    }
  }, 30_000)
})

describe("sole-help gate and diag scripts", () => {
  test("sole -h/--help exits 0 with that script's usage on stdout", () => {
    const cases: Array<{ rel: string; usage: string }> = [
      { rel: "script/gate/version-pins.ts", usage: "usage: bun script/gate/version-pins.ts [--write]" },
      { rel: "script/gate/spec-check.ts", usage: "usage: bun script/gate/spec-check.ts [--write]" },
      { rel: "script/gate/bloat-budget.ts", usage: "usage: bun script/gate/bloat-budget.ts [check|report]" },
      { rel: "script/gate/codequality.ts", usage: "usage: bun script/gate/codequality.ts [check|report]" },
      { rel: "script/diag/backlog-harvest.ts", usage: "usage: bun script/diag/backlog-harvest.ts [--apply|--candidates]" },
      { rel: "script/diag/clear-caches.ts", usage: "usage: bun script/diag/clear-caches.ts [--apply]" },
      { rel: "script/gate/tui-load-check.ts", usage: "usage: bun script/gate/tui-load-check.ts <tui entry>" },
    ]
    for (const { rel, usage } of cases) {
      for (const flag of ["--help", "-h"]) {
        const spawned = runScript(rel, [flag])
        expect(spawned.status, `${rel} ${flag}`).toBe(0)
        expect(spawned.stdout).toContain(usage)
      }
    }
  }, 90_000)

  test("check-boundaries sole -h/--help exits 0 with usage on stdout", () => {
    for (const flag of ["--help", "-h"]) {
      const spawned = spawnSync("node", [join(REPO, "script/check-boundaries.mjs"), flag], { cwd: REPO, encoding: "utf8" })
      expect(spawned.status).toBe(0)
      expect(spawned.stdout ?? "").toContain("usage: node script/check-boundaries.mjs [root]")
    }
  })
})

describe("docs-watch argv last mile", () => {
  test("sole --help exits 0 and an unknown command exits 2 with usage, both before the repo probe", () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "docs-watch-last-mile-"))
    try {
      const help = runScript("script/gate/docs-watch.ts", ["--help"], scratchDir)
      expect(help.status).toBe(0)
      expect(help.stdout).toContain("usage: bun script/gate/docs-watch.ts once|watch|log|check")

      const bogus = runScript("script/gate/docs-watch.ts", ["bogus"], scratchDir)
      expect(bogus.status).toBe(2)
      expect(bogus.stderr).toContain("usage: bun script/gate/docs-watch.ts once|watch|log|check")
      expect(bogus.stderr).not.toContain("not a git repo")
    } finally {
      rmSync(scratchDir, { recursive: true, force: true })
    }
  })
})
