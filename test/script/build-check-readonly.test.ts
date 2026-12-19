/**
 * `build --check` is a read-only gate. With dist/tui.js absent there is nothing to compare, but an earlier
 * implementation built into dist and left the fresh artifact behind after exiting non-zero. Pin that the
 * check fails, prescribes the repair, and leaves the whole dist tree exactly as it found it.
 *
 * The check runs in a copied scratch checkout: the real dist/ is shared with every other test file bun
 * runs concurrently, and deleting or rebuilding its artifact here raced them (a concurrent build put
 * dist/tui.js back and the "missing artifact" check then exited 0).
 */
import { describe, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, copyFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
const root = join(import.meta.dir, "..", "..")
/** Bytes of every dist entry, so a stray temp dir or rewritten neighbor fails the test too. */
const snapshot = (dist: string) =>
  Object.fromEntries(
    readdirSync(dist)
      .sort()
      .map((name) => [name, readFileSync(join(dist, name))]),
  )

describe("build --check is read-only", () => {
  test("a missing artifact still fails the check and leaves the tree unchanged", () => {
    const main = realpathSync(root)
    const scratch = mkdtempSync(join(tmpdir(), "goal-build-readonly-"))
    const wt = join(scratch, "wt")
    try {
      cpSync(join(main, "src"), join(wt, "src"), { recursive: true })
      mkdirSync(join(wt, "script", "gate"), { recursive: true })
      copyFileSync(join(main, "script", "gate", "build.ts"), join(wt, "script", "gate", "build.ts"))
      symlinkSync(realpathSync(join(main, "node_modules")), join(wt, "node_modules"))
      const dist = join(wt, "dist")
      mkdirSync(dist, { recursive: true })
      writeFileSync(join(dist, "neighbor.txt"), "untouched\n")
      const before = snapshot(dist)
      const result = Bun.spawnSync(["bun", "script/gate/build.ts", "--check"], { cwd: wt })
      const stderr = result.stderr.toString()
      expect(result.exitCode).toBe(1)
      expect(stderr).toContain("is missing")
      expect(stderr).toContain("bun run compile")
      expect(existsSync(join(dist, "tui.js"))).toBe(false)
      const after = snapshot(dist)
      expect(Object.keys(after)).toEqual(Object.keys(before))
      for (const name of Object.keys(before)) expect(after[name]).toEqual(before[name])
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }, 30_000)
})
