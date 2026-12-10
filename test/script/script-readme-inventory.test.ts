/**
 * Pin for `script/README.md`'s own inventory promise: "Every script lives in exactly one
 * group below and is linked from this file." The gate table omitted
 * `script/gate/src-read-lint.ts` (a `bun run check` step) and the tree-root
 * `script/check-boundaries.mjs` (enforced via the test suite) with nothing failing, so a
 * new script could join the tree unlisted the same way. This walks `script/` and requires
 * every script file's name to appear in the README inventory.
 */
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { basename, join, relative, sep } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const SCRIPT_DIR = join(ROOT, "script")
const SCRIPT_FILE = /\.(?:ts|tsx|mjs|js|sh)$/

const posix = (path: string): string => path.split(sep).join("/")

function collectScripts(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) collectScripts(path, out)
    else if (entry.isFile() && SCRIPT_FILE.test(entry.name)) out.push(posix(relative(SCRIPT_DIR, path)))
  }
  return out.sort()
}

describe("script README inventory", () => {
  const readme = readFileSync(join(SCRIPT_DIR, "README.md"), "utf8")
  const scripts = collectScripts(SCRIPT_DIR)

  test("the walk finds the scripts this pin exists for", () => {
    expect(scripts).toContain("gate/src-read-lint.ts")
    expect(scripts).toContain("check-boundaries.mjs")
    expect(scripts.length).toBeGreaterThan(20)
  })

  test("every script under script/ is linked from script/README.md", () => {
    const missing = scripts.filter((path) => !readme.includes(basename(path)))
    expect(missing).toEqual([])
  })

  test("the previously unlisted gate and boundary scripts are in the gate table", () => {
    expect(readme).toContain("`src-read-lint.ts`")
    expect(readme).toContain("`script/check-boundaries.mjs`")
  })
})
