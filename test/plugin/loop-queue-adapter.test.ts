/**
 * Retirement guard for the queue adapter bridge: the plugin no longer reaches
 * `packages/loop`, so neither the module nor its imports may return.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

describe("the queue adapter is retired", () => {
  test("its module is gone and no source imports packages/loop", () => {
    expect(existsSync(join(ROOT, "src/plugin/goal-loop/queue-adapter.ts"))).toBe(false)
    expect(readFileSync(join(ROOT, "src/plugin/setup.ts"), "utf8")).not.toContain("queue-adapter")
  })
})
