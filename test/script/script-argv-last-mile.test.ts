/**
 * Argv residuals left by the script-argv sweeps: dash-led model-switch session ids,
 * duplicate coordinator-bench flags, order-dependent rearm help, render scripts
 * silently ignoring unknown argv, docs-watch validating after the repo probe, and
 * gate/diag scripts with no sole -h/--help path. Each script keeps its pinned
 * shape-error code (model-switch/rearm 1, the rest 2, check-boundaries 1).
 * The sole-help residuals follow: build.ts and the render fixtures had no
 * sole -h/--help exit-0 path, docs-qa-sync validated no argv at all (any arg
 * silently started a network sync), and model-switch read the model catalog
 * before its help check, so a malformed catalog crashed --help with a stack.
 * The last holes: model-switch accepted empty/whitespace session ids as phantom
 * dry-run switches and silently ignored --dry-run on list, and render-card
 * accepted a duplicate --mono.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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

  test("set rejects empty/whitespace session ids before any dry-run output", () => {
    for (const args of [
      ["--dry-run", "set", "opencode/hy4-flash-free", ""],
      ["--dry-run", "set", "opencode/hy4-flash-free", "ses_1", ""],
      ["--dry-run", "set", "opencode/hy4-flash-free", "   "],
    ]) {
      const spawned = runModelSwitch(args)
      expect(spawned.status, args.join(" ")).toBe(1)
      expect(spawned.stderr).toContain("invalid session id")
      expect(spawned.stdout).not.toContain("[dry-run]")
    }
  })

  test("list rejects --dry-run instead of silently ignoring it", () => {
    for (const args of [
      ["--dry-run", "list"],
      ["list", "--dry-run"],
    ]) {
      const spawned = runModelSwitch(args)
      expect(spawned.status, args.join(" ")).toBe(1)
      expect(spawned.stderr).toContain("--dry-run does not apply to list")
      expect(spawned.stdout).not.toContain("no recent models")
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

  test("help combined with --dry-run exits 1; bare --dry-run exits 1 without printing help", () => {
    for (const args of [
      ["--dry-run", "--help"],
      ["--help", "--dry-run"],
      ["help", "--dry-run"],
      ["-h", "--dry-run"],
    ]) {
      const spawned = runModelSwitch(args)
      expect(spawned.status, args.join(" ")).toBe(1)
      expect(spawned.stderr).toContain("only argument")
      expect(spawned.stdout).not.toContain("bun run model tabs")
    }
    const bare = runModelSwitch(["--dry-run"])
    expect(bare.status).toBe(1)
    expect(bare.stderr).toContain("--dry-run requires a command")
    expect(bare.stdout).not.toContain("bun run model tabs")
  })
})

describe("model-switch help before catalog", () => {
  test("sole help and no-args print help exit 0 even when the model catalog is malformed", () => {
    const homeDir = mkdtempSync(join(tmpdir(), "model-switch-bad-catalog-home-"))
    try {
      const stateDir = join(homeDir, ".local", "state", "opencode")
      mkdirSync(stateDir, { recursive: true })
      writeFileSync(join(stateDir, "model.json"), "not json")
      for (const args of [["--help"], ["-h"], []] as const) {
        const spawned = spawnSync("bun", [join(REPO, "script/diag/model-switch.ts"), ...args], {
          cwd: homeDir,
          encoding: "utf8",
          env: { ...process.env, HOME: homeDir },
        })
        expect(spawned.status, args.join(" ") || "(no args)").toBe(0)
        expect(spawned.stdout).toContain("bun run model tabs")
        expect(spawned.stderr).not.toContain("invalid shape")
        expect(spawned.stderr).not.toContain("    at ")
      }
      const extra = spawnSync("bun", [join(REPO, "script/diag/model-switch.ts"), "help", "extra"], {
        cwd: homeDir,
        encoding: "utf8",
        env: { ...process.env, HOME: homeDir },
      })
      expect(extra.status).toBe(1)
      expect(extra.stderr).toContain("unexpected extra")
      expect(extra.stderr).not.toContain("invalid shape")
      expect(extra.stdout).not.toContain("bun run model tabs")
    } finally {
      rmSync(homeDir, { recursive: true, force: true })
    }
  })
})

describe("docs-qa-sync argv", () => {
  test("sole -h/--help exits 0 with usage and no sync attempt; any other argv exits 2 before the network", () => {
    const env = { ...process.env, QA_API_ORIGIN: "http://127.0.0.1:9" }
    const runQa = (args: readonly string[]) =>
      spawnSync("node", [join(REPO, "script/docs-qa-sync.mjs"), ...args], { cwd: REPO, encoding: "utf8", env, timeout: 30_000 })
    for (const flag of ["--help", "-h"]) {
      const spawned = runQa([flag])
      expect(spawned.status, flag).toBe(0)
      expect(spawned.stdout ?? "").toContain("usage: node script/docs-qa-sync.mjs")
      expect(spawned.stdout ?? "").not.toContain("skipped")
      expect(spawned.stderr ?? "").not.toContain("skipped")
    }
    for (const args of [["--bogus"], ["extra"], ["--help", "extra"]] as const) {
      const spawned = runQa(args)
      expect(spawned.status, args.join(" ")).toBe(2)
      expect(spawned.stderr ?? "").toContain("usage: node script/docs-qa-sync.mjs")
      expect(spawned.stdout ?? "").toBe("")
      expect(spawned.stderr ?? "").not.toContain("skipped")
    }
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

    const duplicate = runRender("script/render/render-card.tsx", ["--mono", "--mono"])
    expect(duplicate.status).toBe(2)
    expect(duplicate.stderr).toContain("usage: bun --preload @opentui/solid/preload script/render/render-card.tsx [--mono]")
    expect(duplicate.stdout).not.toContain("=== card")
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

describe("render script sole help", () => {
  test("sole -h/--help exits 0 with that fixture's usage on stdout; a combined help flag stays exit 2", () => {
    const cases: Array<{ rel: string; usage: string }> = [
      { rel: "script/render/render-card.tsx", usage: "usage: bun --preload @opentui/solid/preload script/render/render-card.tsx [--mono]" },
      { rel: "script/render/render-pill.tsx", usage: "usage: bun --preload @opentui/solid/preload script/render/render-pill.tsx [--mono] [--width=N]" },
      { rel: "script/render/render-slot.tsx", usage: "usage: bun --preload @opentui/solid/preload script/render/render-slot.tsx [--width=N]" },
      {
        rel: "script/render/render-dialog.tsx",
        usage:
          "usage: bun --preload @opentui/solid/preload script/render/render-dialog.tsx [--buggy] [--pileup] [--pinned] [--copied] [--achieved] [--mono] [--width=N] [--height=N] [--bench=N]",
      },
      {
        rel: "script/render/render-history.tsx",
        usage: "usage: bun --preload @opentui/solid/preload script/render/render-history.tsx [width] [height] [--empty] [--mono]",
      },
    ]
    for (const { rel, usage } of cases) {
      for (const flag of ["--help", "-h"]) {
        const spawned = runRender(rel, [flag])
        expect(spawned.status, `${rel} ${flag}`).toBe(0)
        expect(spawned.stdout).toContain(usage)
        expect(spawned.stderr).not.toContain("usage:")
      }
    }
    const combined = runRender("script/render/render-card.tsx", ["--mono", "--help"])
    expect(combined.status).toBe(2)
    expect(combined.stderr).toContain("usage: bun --preload @opentui/solid/preload script/render/render-card.tsx [--mono]")
    expect(combined.stdout).not.toContain("=== card")
  }, 120_000)
})

describe("sole-help gate and diag scripts", () => {
  test("sole -h/--help exits 0 with that script's usage on stdout", () => {
    const cases: Array<{ rel: string; usage: string }> = [
      { rel: "script/gate/version-pins.ts", usage: "usage: bun script/gate/version-pins.ts [--write]" },
      { rel: "script/gate/spec-check.ts", usage: "usage: bun script/gate/spec-check.ts [--write]" },
      { rel: "script/gate/bloat-budget.ts", usage: "usage: bun script/gate/bloat-budget.ts [check|report]" },
      { rel: "script/gate/codequality.ts", usage: "usage: bun script/gate/codequality.ts [check|report]" },
      { rel: "script/diag/backlog-harvest.ts", usage: "usage: bun script/diag/backlog-harvest.ts [--root <dir>] [--apply|--candidates|--add <json|file|->]" },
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
