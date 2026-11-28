/**
 * `build --check` is a read-only gate. With dist/tui.js absent there is nothing to compare, but an earlier
 * implementation built into dist and left the fresh artifact behind after exiting non-zero. Pin that the
 * check fails and leaves the whole dist tree exactly as it found it.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
const root = join(import.meta.dir, "..", "..")
const dist = join(root, "dist")
const artifact = join(dist, "tui.js")
/** Bytes of every dist entry, so a stray temp dir or rewritten neighbor fails the test too. */
const snapshot = () =>
  Object.fromEntries(
    readdirSync(dist)
      .sort()
      .map((name) => [name, readFileSync(join(dist, name))]),
  )

describe("build --check is read-only", () => {
  test("a missing artifact still fails the check and leaves the tree unchanged", () => {
    const saved = readFileSync(artifact)
    try {
      rmSync(artifact)
      const before = snapshot()
      const result = Bun.spawnSync(["bun", "script/gate/build.ts", "--check"], { cwd: root })
      const stderr = result.stderr.toString()
      expect(result.exitCode).toBe(1)
      expect(stderr).toContain("is missing")
      expect(stderr).toContain("bun run compile")
      expect(existsSync(artifact)).toBe(false)
      const after = snapshot()
      expect(Object.keys(after)).toEqual(Object.keys(before))
      for (const name of Object.keys(before)) expect(after[name]).toEqual(before[name])
    } finally {
      writeFileSync(artifact, saved)
    }
    expect(readFileSync(artifact)).toEqual(saved)
  })
})
