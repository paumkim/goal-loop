/**
 * Argv shape validation for the gate/diag scripts: an unknown flag, an extra positional, or a
 * flag-eaten value fails loud with the script's established parse-error exit code instead of
 * defaulting, being ignored, or (for the write-capable scripts) writing with a bogus slug.
 * Write-capable probes run only in tmp copies/repos, never against this tree.
 */
import { describe, expect, test } from "bun:test"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const REPO = join(import.meta.dir, "..", "..")

interface Run {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

function runScript(rel: string, args: readonly string[], cwd: string = REPO): Run {
  const r = spawnSync("bun", [join(REPO, rel), ...args], { cwd, encoding: "utf8", timeout: 30_000 })
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }
}

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
}

function git(dir: string, args: string[]): string {
  return execFileSync("git", ["-c", "commit.gpgsign=false", "-C", dir, ...args], { env: GIT_ENV, encoding: "utf8" }).trim()
}

describe("docs-auto argv", () => {
  const PAGE = "<!doctype html><html><body>\n<!-- changes:start -->\n<!-- changes:end -->\n</body></html>\n"
  const SPEC = "# SPEC\n\n<!-- per-slug-workstreams:start -->\n<!-- per-slug-workstreams:end -->\n"

  function tmpRepo(): string {
    const dir = tmpDir("docs-auto-argv-")
    git(dir, ["init", "-q", "-b", "dev"])
    mkdirSync(join(dir, "docs"), { recursive: true })
    writeFileSync(join(dir, "docs", "changelog.html"), PAGE)
    writeFileSync(join(dir, "SPEC.md"), SPEC)
    git(dir, ["add", "-A"])
    git(dir, ["commit", "-q", "-m", "initial"])
    return dir
  }

  test("flag-like, invalid, and extra slugs exit 2 and write nothing", () => {
    const dir = tmpRepo()
    try {
      const cases: string[][] = [
        ["--bogus-flag"],
        ["bad slug"],
        ["ok-slug", "dev", "extra"],
        ["--help", "extra"],
        [],
      ]
      for (const args of cases) {
        const run = spawnSync("bun", [join(REPO, "script/gate/docs-auto.ts"), ...args], { cwd: dir, encoding: "utf8" })
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("usage:")
        expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(SPEC)
        expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(PAGE)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("-h/--help as the sole argument exits 0 with usage and writes nothing", () => {
    const dir = tmpRepo()
    try {
      for (const flag of ["-h", "--help"]) {
        const run = spawnSync("bun", [join(REPO, "script/gate/docs-auto.ts"), flag], { cwd: dir, encoding: "utf8" })
        expect(run.status).toBe(0)
        expect(run.stdout).toContain("usage:")
        expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(SPEC)
        expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toBe(PAGE)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a valid slug plus base-ref (the merge-next caller shape) still writes", () => {
    const dir = tmpRepo()
    try {
      const base = git(dir, ["rev-parse", "HEAD"])
      const run = spawnSync("bun", [join(REPO, "script/gate/docs-auto.ts"), "good-slug", base], {
        cwd: dir,
        env: GIT_ENV,
        encoding: "utf8",
      })
      expect(run.status).toBe(0)
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toContain("workstream:good-slug:start")
      expect(readFileSync(join(dir, "docs", "changelog.html"), "utf8")).toContain("behavior-change: good-slug")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("version-pins argv (tmp copy)", () => {
  test("anything but [] or [--write] exits 2 before any read or write; bare drift stays 1", () => {
    const dir = tmpDir("version-pins-argv-")
    try {
      mkdirSync(join(dir, "script/gate"), { recursive: true })
      mkdirSync(join(dir, "docs"), { recursive: true })
      mkdirSync(join(dir, "bin"), { recursive: true })
      writeFileSync(join(dir, "script/gate/version-pins.ts"), readFileSync(join(REPO, "script/gate/version-pins.ts"), "utf8"))
      writeFileSync(join(dir, "package.json"), '{"version":"1.2.3"}\n')
      const pin = "specifier github:paumkim/goal-loop#v0.0.1\n"
      writeFileSync(join(dir, "README.md"), pin)
      writeFileSync(join(dir, "docs/install.html"), pin)
      writeFileSync(join(dir, "bin/goal-loop.mjs"), 'const FALLBACK_VERSION = "0.0.1"\n')
      const script = join(dir, "script/gate/version-pins.ts")
      for (const args of [["--write", "--bogus"], ["--bogus"], ["write"]]) {
        const run = spawnSync("bun", [script, ...args], { cwd: dir, encoding: "utf8" })
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("usage:")
        expect(readFileSync(join(dir, "README.md"), "utf8")).toBe(pin)
      }
      // Bare form still reports drift as exit 1, and a lone --write still rewrites.
      const drift = spawnSync("bun", [script], { cwd: dir, encoding: "utf8" })
      expect(drift.status).toBe(1)
      expect(drift.stderr).toContain("drifted")
      const write = spawnSync("bun", [script, "--write"], { cwd: dir, encoding: "utf8" })
      expect(write.status).toBe(0)
      expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("#v1.2.3")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("spec-anchors argv (tmp copy)", () => {
  const SPEC = "# SPEC\n\n<!-- per-slug-workstreams:start -->\n<!-- per-slug-workstreams:end -->\n"

  test("bad shapes exit 2 with usage and no write; --help exits 0; valid commands still work", () => {
    const dir = tmpDir("spec-anchors-argv-")
    try {
      mkdirSync(join(dir, "script/diag"), { recursive: true })
      mkdirSync(join(dir, "specs/archive"), { recursive: true })
      writeFileSync(join(dir, "script/diag/spec-anchors.ts"), readFileSync(join(REPO, "script/diag/spec-anchors.ts"), "utf8"))
      writeFileSync(join(dir, "SPEC.md"), SPEC)
      writeFileSync(join(dir, "specs/archive/workstreams.md"), "# Archive\n")
      const script = join(dir, "script/diag/spec-anchors.ts")
      const bad: string[][] = [
        [],
        ["bogus-cmd"],
        ["ensure"],
        ["ensure", "ok-slug", "extra"],
        ["ensure", "--bogus"],
        ["list", "extra"],
        ["check", "extra"],
        ["archive", "extra"],
        ["append", "only-slug"],
        ["append", "ok-slug", "--bogus"],
        ["append", "ok-slug", ""],
        ["append", "ok-slug", "   "],
      ]
      for (const args of bad) {
        const run = spawnSync("bun", [script, ...args], { cwd: dir, encoding: "utf8" })
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("usage:")
        expect(run.stderr).not.toContain("    at ")
        expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toBe(SPEC)
      }
      for (const flag of ["-h", "--help"]) {
        const run = spawnSync("bun", [script, flag], { cwd: dir, encoding: "utf8" })
        expect(run.status).toBe(0)
        expect(run.stdout).toContain("usage:")
      }
      const check = spawnSync("bun", [script, "check"], { cwd: dir, encoding: "utf8" })
      expect(check.status).toBe(0)
      const ensure = spawnSync("bun", [script, "ensure", "new-slug"], { cwd: dir, encoding: "utf8" })
      expect(ensure.status).toBe(0)
      expect(readFileSync(join(dir, "SPEC.md"), "utf8")).toContain("workstream:new-slug:start")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("gate scripts reject extra or unknown argv with usage exit 2", () => {
  test("spec-check bad flags exit 2 before the probes", () => {
    for (const args of [["--bogus"], ["--write", "--bogus"], ["extra"]]) {
      const run = runScript("script/gate/spec-check.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
      expect(run.stdout).not.toContain("spec-check: ok")
    }
  })

  test("tui-load-check requires exactly one non-flag argument", () => {
    for (const args of [[], ["./tui.ts", "extra"], ["--bogus"]]) {
      const run = runScript("script/gate/tui-load-check.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
    }
  })

  test("codequality and bloat-budget reject a second positional", () => {
    for (const rel of ["script/gate/codequality.ts", "script/gate/bloat-budget.ts"]) {
      for (const args of [["check", "extra"], ["report", "extra"], ["bogus"]]) {
        const run = runScript(rel, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("usage:")
      }
    }
  })

  test("docs-watch rejects a second argument before dispatch (watch does not start)", () => {
    for (const args of [["check", "extra"], ["watch", "extra"]]) {
      const run = runScript("script/gate/docs-watch.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
    }
  })

  test("check-boundaries rejects extra or flag-like argv with its exit-1 contract", () => {
    for (const args of [["some-root", "extra"], ["--bogus"]]) {
      const r = spawnSync("node", [join(REPO, "script/check-boundaries.mjs"), ...args], { cwd: REPO, encoding: "utf8" })
      expect(r.status).toBe(1)
      expect(r.stderr).toContain("check-boundaries: FAIL")
      expect(r.stderr).toContain("usage:")
    }
  })
})

describe("diag scripts reject bad argv with usage exit 2", () => {
  test("coordinator-bench allowlist: unknown, positional, =form, flag-like, empty, and bad numbers", () => {
    const bad: string[][] = [
      ["--bogus"],
      ["positional"],
      ["--leases=5"],
      ["--leases"],
      ["--leases", "--runs", "1"],
      ["--leases", "abc"],
      ["--leases", "0"],
      ["--runs", "-1"],
      ["--coordinator"],
    ]
    for (const args of bad) {
      const run = runScript("script/diag/coordinator-bench.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
      expect(run.stderr).not.toContain("    at ")
    }
  })

  test("backlog-harvest allows only [] or [--apply] and writes nothing on bad argv", () => {
    const ledger = join(REPO, "docs/improvement-backlog.json")
    const before = existsSync(ledger) ? readFileSync(ledger, "utf8") : null
    for (const args of [["--apply", "--bogus"], ["--bogus"], ["extra"]]) {
      const run = runScript("script/diag/backlog-harvest.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
    }
    const after = existsSync(ledger) ? readFileSync(ledger, "utf8") : null
    expect(after).toBe(before)
  })

  test("clear-caches allows only [] or [--apply] (validated before any go env call)", () => {
    for (const args of [["--apply", "--bogus"], ["--bogus"], ["extra"]]) {
      const run = runScript("script/diag/clear-caches.ts", args)
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("usage:")
    }
  })
})
