import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

describe(".agents task scratch", () => {
  test("terminal-agent task output is gitignored", () => {
    const gitignore = readFileSync(join(ROOT, ".gitignore"), "utf8")
    expect(gitignore.split(/\r?\n/)).toContain(".agents/tasks/")
  })
})
