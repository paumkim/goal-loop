/**
 * Retirement guard for the `/loop` CLI surface: the queue engine is gone, so its bin,
 * package script and published files must not come back.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"))

describe("the /loop CLI is retired", () => {
  test("no loop bin, package script or published files remain", () => {
    expect(pkg.bin).toEqual({ "goal-loop": "./bin/goal-loop.mjs" })
    expect(pkg.scripts["test:loop"]).toBeUndefined()
    expect((pkg.files as string[]).filter((file) => file.startsWith("packages/loop"))).toEqual([])
    expect(existsSync(join(ROOT, "packages/loop/bin/loop.mjs"))).toBe(false)
  })
})
