import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const CLI = join(import.meta.dir, "..", "src", "cli.ts")

/**
 * Run `emit-shell` against a config at `configPath` and a socket nobody listens on.
 * The hook always exits 0 and stays nonblocking; a failed config load should still
 * leave exactly one trace on stderr, and a missing/valid config should leave none.
 */
const emitShell = (configPath: string, dir: string): { status: number | null; stdout: string; stderr: string } => {
  const result = spawnSync("bun", [CLI, "emit-shell", "--cmd", "echo hi", "--socket", join(dir, "absent.sock")], {
    encoding: "utf8",
    env: { ...process.env, LOCAL_CONTEXT_CONFIG: configPath },
    timeout: 30_000,
  })
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" }
}

describe("emit-shell config load failures", () => {
  test("an unreadable config reports on stderr but the hook still exits 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-cli-config-"))
    try {
      // A directory where the config file should be: readFileSync fails with EISDIR, not ENOENT.
      mkdirSync(join(dir, "config.json"))
      const run = emitShell(join(dir, "config.json"), dir)
      expect(run.status).toBe(0)
      expect(run.stdout).toBe("")
      expect(run.stderr).toContain("local-context: config load failed:")
      expect(run.stderr).toContain("EISDIR")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a malformed config reports on stderr but the hook still exits 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-cli-config-"))
    try {
      const path = join(dir, "config.json")
      writeFileSync(path, "{ not json")
      const run = emitShell(path, dir)
      expect(run.status).toBe(0)
      expect(run.stdout).toBe("")
      expect(run.stderr).toContain("local-context: config load failed:")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing config is the ordinary case and stays silent", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-cli-config-"))
    try {
      const run = emitShell(join(dir, "absent.json"), dir)
      expect(run.status).toBe(0)
      expect(run.stderr).toBe("")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a valid config loads without reporting", () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-cli-config-"))
    try {
      const path = join(dir, "config.json")
      writeFileSync(path, JSON.stringify({ redactPatterns: ["hunter2"] }))
      const run = emitShell(path, dir)
      expect(run.status).toBe(0)
      expect(run.stderr).toBe("")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
