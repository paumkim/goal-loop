/**
 * Integration tests for script/diag/coordinator-bench.ts. The bench spawns a coordinator
 * binary, so these stub it with a tiny shell script and assert that the JSON `ok` flag and
 * the process exit code track the real command statuses (previously both always green).
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const REPO = join(import.meta.dir, "..", "..")

interface Run {
  readonly status: number | null
  readonly stdout: string
  readonly stderr: string
  readonly json: Record<string, unknown> | undefined
}

/** Fixture with a stub coordinator that exits with the given code for every command. */
function fixture(exitCode: number): { run: () => Run; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "coordinator-bench-test-"))
  const stub = join(dir, "coordinator-stub.sh")
  writeFileSync(stub, `#!/bin/sh\nexit ${exitCode}\n`)
  chmodSync(stub, 0o755)
  return {
    run: () => {
      const r = spawnSync(
        process.execPath,
        [join(REPO, "script", "diag", "coordinator-bench.ts"), "--coordinator", stub, "--leases", "1", "--runs", "1"],
        { cwd: REPO, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
      )
      let json: Record<string, unknown> | undefined
      try {
        json = JSON.parse(r.stdout.trim())
      } catch {
        json = undefined
      }
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, json }
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

describe("coordinator-bench exit status", () => {
  test("ok=true and exit 0 when every stubbed command succeeds", () => {
    const f = fixture(0)
    try {
      const r = f.run()
      expect(r.status).toBe(0)
      expect(r.json?.ok).toBe(true)
      expect(Object.values(r.json?.statuses as Record<string, number>)).toEqual([0, 0, 0, 0, 0])
    } finally {
      f.cleanup()
    }
  })

  test("ok=false and non-zero exit when every stubbed command fails", () => {
    const f = fixture(7)
    try {
      const r = f.run()
      expect(r.status).toBe(1)
      expect(r.json?.ok).toBe(false)
      expect(Object.values(r.json?.statuses as Record<string, number>)).toEqual([7, 7, 7, 7, 7])
    } finally {
      f.cleanup()
    }
  })

  test("a stub killed by a signal is recorded as -1 and fails the run", () => {
    const dir = mkdtempSync(join(tmpdir(), "coordinator-bench-test-"))
    try {
      const stub = join(dir, "coordinator-stub.sh")
      writeFileSync(stub, `#!/bin/sh\nkill -TERM $$\n`)
      chmodSync(stub, 0o755)
      const r = spawnSync(
        process.execPath,
        [join(REPO, "script", "diag", "coordinator-bench.ts"), "--coordinator", stub, "--leases", "1", "--runs", "1"],
        { cwd: REPO, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
      )
      const json = JSON.parse(r.stdout.trim())
      expect(json.ok).toBe(false)
      expect(Object.values(json.statuses)).toEqual([-1, -1, -1, -1, -1])
      expect(r.status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
