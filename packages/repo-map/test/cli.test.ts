import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { makeRepo } from "./helpers.ts"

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
      const run = runCli(fixture.root, ["map", "--query", "--json"])
      expect(run.status).toBe(2)
      expect(run.stderr).toContain("--query needs a value")
    } finally {
      fixture.cleanup()
    }
  })

  test("--budget with a non-positive-integer value exits 2", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      const run = runCli(fixture.root, ["map", "--budget", "abc"])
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
