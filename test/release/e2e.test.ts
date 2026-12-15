/**
 * Retirement guard: the spawn-based e2e runner is gone.
 *
 * `script/release/e2e.ts` drove a live `opencode serve` + model smoke run and these tests pinned only its
 * pre-spawn failure paths (argument guards, config refusal, ELOOP on a looped project dir). The runner and
 * its `e2e` package script were retired; the pure decision helpers that remain in
 * `script/release/e2e-lib.ts` are still covered by `test/release/e2e-lib.test.ts`. What is left to pin here
 * is that the deleted executable cannot quietly reappear or be spawned by a stale reference.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

describe("e2e runner (retired)", () => {
  test("script/release/e2e.ts cannot be imported any more and package.json has no e2e script", async () => {
    // Computed so TypeScript does not try to resolve a deliberately missing module at compile time.
    const specifier = ["..", "..", "script", "release", "e2e.ts"].join("/")
    await expect(import(specifier)).rejects.toThrow()

    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts?: Record<string, string> }
    expect(pkg.scripts?.e2e).toBeUndefined()
  })
})
