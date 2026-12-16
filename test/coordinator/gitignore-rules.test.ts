import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")

/** This repository's own .gitignore entries, comments and blanks removed. */
function gitignoreEntries(): string[] {
  return readFileSync(join(ROOT, ".gitignore"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

describe("repository .gitignore", () => {
  test("carries no duplicate entries", () => {
    const entries = gitignoreEntries()
    expect(new Set(entries).size).toBe(entries.length)
  })

  test("lease worktrees are covered by the worktree/ rule alone", () => {
    const entries = gitignoreEntries()
    expect(entries).toContain("worktree/")
    expect(entries).not.toContain("worktree/wt-*")
  })
})
