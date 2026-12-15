/**
 * Retirement guard for the queue engine itself: `packages/loop` is deleted and no source
 * or test imports it back.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(full)
    return /\.tsx?$/.test(entry.name) ? [full] : []
  })
}

describe("the queue engine is retired", () => {
  test("packages/loop has no source left", () => {
    expect(existsSync(join(ROOT, "packages/loop/src"))).toBe(false)
  })

  test("nothing imports the loop package or the queue adapter", () => {
    const offenders = sourceFiles(join(ROOT, "src"))
      .filter((file) => /packages\/loop|queue-adapter/.test(readFileSync(file, "utf8")))
    expect(offenders).toEqual([])
  })
})
