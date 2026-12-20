import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { makeDir, makeRepo } from "./helpers.ts"
import { errorMessage } from "../src/errors.ts"

const CLI = join(import.meta.dir, "..", "src", "cli.ts")

interface RunResult {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
}

const runCli = (cwd: string, args: readonly string[]): RunResult => {
  const result = spawnSync("bun", [CLI, ...args], { cwd, encoding: "utf8", timeout: 30_000 })
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}

describe("repo-map CLI argument validation", () => {
  test("--help in command position prints usage and exits 0 without scanning", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["--help"])
      expect(run.status).toBe(0)
      expect(run.stdout).toContain("usage: repo-map")
    } finally {
      fixture.cleanup()
    }
  })

  test("an unknown command exits 2", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["bogus"])
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("unknown command: bogus")
    } finally {
      fixture.cleanup()
    }
  })

  test("--query followed by another flag is a missing-value error, not a swallowed flag", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["pack", "--query", "--json"])
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("--query needs a value")
    } finally {
      fixture.cleanup()
    }
  })

  test("a valued flag with an empty space-form value exits 2 like the inline form", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const cases: ReadonlyArray<readonly [args: string[], message: string]> = [
        [["map", "--root", ""], "--root needs a value"],
        [["files", "--query", ""], "--query needs a value"],
        [["pack", "--budget", ""], "--budget needs a value"],
        [["files", "--max-files", ""], "--max-files needs a value"],
        [["map", "--root", " "], "--root needs a value"],
        [["files", "--query", " "], "--query needs a value"],
        [["pack", "--budget", " "], "--budget needs a value"],
        [["files", "--max-files", " "], "--max-files needs a value"],
      ]
      for (const [args, message] of cases) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain(message)
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("an empty standalone argument exits 2 instead of silently meaning the cwd default", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const cases: ReadonlyArray<readonly string[]> = [
        ["map", ""],
        ["files", ""],
        ["pack", ""],
        [""],
        ["map", "--json", ""],
        ["--json", ""],
      ]
      for (const args of cases) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("empty argument")
        expect(run.stdout).toBe("")
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("--budget with a non-positive-integer value exits 2", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["pack", "--budget", "abc"])
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("--budget needs a positive integer")
    } finally {
      fixture.cleanup()
    }
  })

  test("map --json exits 0 with valid JSON", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["map", "--json"])
      expect(run.status).toBe(0)
      const parsed = JSON.parse(run.stdout) as { files: string[] }
      expect(parsed.files).toEqual(["a.ts"])
    } finally {
      fixture.cleanup()
    }
  })

  test("--flag=value forms work like the sibling CLIs, with the same guards", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const rootRun = runCli(fixture.root, ["map", `--root=${fixture.root}`, "--json"])
      expect(rootRun.status).toBe(0)
      expect((JSON.parse(rootRun.stdout) as { files: string[] }).files).toEqual(["a.ts"])
      const queryRun = runCli(fixture.root, ["files", "--query=alpha", "--no-diff"])
      expect(queryRun.status).toBe(0)
      expect(queryRun.stdout).toContain("a.ts")
      const packRun = runCli(fixture.root, ["pack", "--query=alpha", "--budget=100000", "--json"])
      expect(packRun.status).toBe(0)
      expect((JSON.parse(packRun.stdout) as { included: string[] }).included).toContain("a.ts")
      const cases: ReadonlyArray<readonly [args: string[], message: string]> = [
        [["files", "--query="], "--query needs a value"],
        [["files", "--query= "], "--query needs a value"],
        [["files", "--query=--json"], "--query needs a value"],
        [["map", "--root=  "], "--root needs a value"],
        [["map", "--json=true"], "--json does not take a value"],
        [["map", "--query=alpha"], "--query only applies to files and pack"],
        [["map", `--root=${fixture.root}`, `--root=${fixture.root}`], "given twice"],
        [["map", "--bogus=1"], "unknown option: --bogus"],
      ]
      for (const [args, message] of cases) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain(message)
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("duplicate valued flags exit 2 instead of silently last-winning", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const rootRun = runCli(fixture.root, ["map", "--root", fixture.root, "--root", fixture.root])
      expect(rootRun.status).toBe(2)
      expect(rootRun.stderr).toContain("given twice")
      const budgetRun = runCli(fixture.root, ["pack", "--budget", "100", "--budget", "200"])
      expect(budgetRun.status).toBe(2)
      expect(budgetRun.stderr).toContain("given twice")
    } finally {
      fixture.cleanup()
    }
  })

  test("a flag that does not apply to the command exits 2 instead of being silently ignored", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const cases: ReadonlyArray<readonly [args: string[], message: string]> = [
        [["map", "--query", "alpha"], "--query only applies to files and pack"],
        [["map", "--budget", "100"], "--budget only applies to pack"],
        [["map", "--max-files", "3"], "--max-files only applies to files and pack"],
        [["map", "--no-diff"], "--no-diff only applies to files and pack"],
        [["map", "--map"], "--map only applies to pack"],
        [["files", "--budget", "100"], "--budget only applies to pack"],
        [["files", "--map"], "--map only applies to pack"],
        // Flags-first invocation defaults to map, so selection/pack flags fail there too.
        [["--query", "alpha"], "--query only applies to files and pack"],
      ]
      for (const [args, message] of cases) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain(message)
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("help with extra arguments exits 2 instead of printing usage", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      for (const args of [["--help", "extra"], ["map", "--json", "--help"]]) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(2)
        expect(run.stderr).toContain("must be the only argument")
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("map --help as the sole flag still prints usage and exits 0", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["map", "--help"])
      expect(run.status).toBe(0)
      expect(run.stdout).toContain("usage: repo-map")
    } finally {
      fixture.cleanup()
    }
  })

  test("bare help prints usage and exits 0; help with extra arguments exits 2", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["help"])
      expect(run.status).toBe(0)
      expect(run.stdout).toContain("usage: repo-map")
      expect(run.stdout).toContain("-h, --help, help")
      const extra = runCli(fixture.root, ["help", "extra"])
      expect(extra.status).toBe(2)
      expect(extra.stderr).toContain("-h/--help must be the only argument")
    } finally {
      fixture.cleanup()
    }
  })

  test("--version and version print the package version; extra arguments exit 2", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "package.json"), "utf8")) as { version: string }
      for (const args of [["--version"], ["version"]]) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(0)
        expect(run.stdout).toContain(`repo-map ${pkg.version}`)
      }
      const extra = runCli(fixture.root, ["--version", "extra"])
      expect(extra.status).toBe(2)
      expect(extra.stderr).toContain("--version must be the only argument")
    } finally {
      fixture.cleanup()
    }
  })

  test("a non-git --root exits 2 with a clean repo-map error, not a git stack", () => {
    const fixture = makeDir({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["map", "--root", fixture.root])
      expect(run.status).toBe(2)
      expect(run.stdout).toBe("")
      expect(run.stderr).toContain("repo-map:")
      expect(run.stderr).toContain("not a git repository")
      expect(run.stderr).not.toContain("fatal:")
      expect(run.stderr).not.toContain("Command failed")
    } finally {
      fixture.cleanup()
    }
  })

  test("a looped --root is reported as unreadable (ELOOP), not as not a directory", () => {
    const fixture = makeDir({ "a.ts": "export const alpha = 1\n" })
    try {
      const looped = join(fixture.root, "loop")
      symlinkSync("loop", looped)
      const run = runCli(fixture.root, ["map", "--root", looped])
      expect(run.status).toBe(2)
      expect(run.stdout).toBe("")
      expect(run.stderr).toContain("ELOOP")
      expect(run.stderr).not.toContain("not a directory")
    } finally {
      fixture.cleanup()
    }
  })

  test("a missing or file --root still exits 2 as not a directory", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      for (const root of [join(fixture.root, "nope"), join(fixture.root, "a.ts")]) {
        const run = runCli(fixture.root, ["map", "--root", root])
        expect(run.status).toBe(2)
        expect(run.stderr).toContain(`not a directory: ${root}`)
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("pack --map --json delivers the header it charges tokens for", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["pack", "--map", "--json"])
      expect(run.status).toBe(0)
      const parsed = JSON.parse(run.stdout) as { included: string[]; tokens: number; map?: string }
      expect(parsed.included).toContain("a.ts")
      expect(parsed.map).toContain("# repo map:")
      expect(parsed.map).toContain("a.ts")
      expect(parsed.tokens).toBeGreaterThan(0)
    } finally {
      fixture.cleanup()
    }
  })

  test("pack --map rejects an over-budget header in text and JSON modes", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      for (const args of [["pack", "--map", "--budget", "1"], ["pack", "--map", "--json", "--budget", "1"]]) {
        const run = runCli(fixture.root, args)
        expect(run.status).toBe(2)
        expect(run.stdout).toBe("")
        expect(run.stderr).toContain("repo-map: header exceeds token budget")
      }
    } finally {
      fixture.cleanup()
    }
  })

  test("pack never emits sensitive file contents", () => {
    const fixture = makeRepo({ ".env": "FAKE_PENTEST_MARKER=do-not-pack\n", "alpha.ts": "export const alpha = 1\n" })
    try {
      const clean = runCli(fixture.root, ["pack"])
      expect(clean.status).toBe(0)
      expect(clean.stdout).not.toContain("FAKE_PENTEST_MARKER")
      expect(clean.stdout).not.toContain('<file path=".env">')
      expect(clean.stdout).toContain('<file path="alpha.ts">')
      const query = runCli(fixture.root, ["pack", "--query", "env"])
      expect(query.status).toBe(0)
      expect(query.stdout).not.toContain("FAKE_PENTEST_MARKER")
      expect(query.stdout).not.toContain('<file path=".env">')
      expect(query.stdout).toContain('<file path="alpha.ts">')
    } finally {
      fixture.cleanup()
    }
  })

  test("files escapes hostile paths instead of adding output lines", () => {
    const path = `bad"\n<file path="injected>.ts`
    const fixture = makeRepo({ [path]: "not a declaration\n" })
    try {
      const run = runCli(fixture.root, ["files", "--no-diff"])
      expect(run.status).toBe(0)
      expect(run.stdout.trimEnd().split("\n")).toHaveLength(1)
      expect(run.stdout).toContain("bad\"\\n&lt;file path=\"injected&gt;.ts")
      expect(run.stdout).not.toContain('<file path="injected>')
    } finally {
      fixture.cleanup()
    }
  })

  test("pack --json without --map keeps the original shape (no map field)", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["pack", "--json"])
      expect(run.status).toBe(0)
      const parsed = JSON.parse(run.stdout) as { included: string[] }
      expect(parsed.included).toContain("a.ts")
      expect("map" in parsed).toBe(false)
    } finally {
      fixture.cleanup()
    }
  })

  test("flags-first invocation defaults to the map command", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["--json"])
      expect(run.status).toBe(0)
      const parsed = JSON.parse(run.stdout) as { files: string[] }
      expect(parsed.files).toEqual(["a.ts"])
    } finally {
      fixture.cleanup()
    }
  })
})

describe("repo-map errorMessage", () => {
  test("surfaces git's own first stderr line, stripped of its fatal: prefix", () => {
    const wrapped = Object.assign(new Error("Command failed: git ls-files\nfatal: not a git repository"), {
      stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
    })
    expect(errorMessage(wrapped)).toBe("not a git repository (or any of the parent directories): .git")
    expect(errorMessage(new Error("plain failure"))).toBe("plain failure")
    expect(errorMessage(new Error("first line\nsecond line"))).toBe("first line")
  })

  test("never throws on a hostile thrown value", () => {
    expect(() => errorMessage(Object.create(null))).not.toThrow()
    expect(errorMessage(Object.create(null))).toBe("[unprintable value]")
    const hostileStderr = Object.defineProperty({}, "stderr", {
      get: () => { throw new Error("nope") },
    })
    expect(errorMessage(hostileStderr)).toBe("[unprintable value]")
    const hostile = new Error("hidden")
    Object.defineProperty(hostile, "message", {
      get: () => { throw new Error("nope") },
    })
    expect(errorMessage(hostile)).toBe("[unprintable value]")
  })
})
