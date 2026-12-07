import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { measure, overages, type Caps } from "../../script/gate/bloat-budget.ts"

const zero: Caps = { trackedFiles: 0, testFiles: 0, markdownLines: 0, sourceLines: 0, changelogBytes: 0 }

describe("overages", () => {
  test("reports only metrics above their cap, with the excess", () => {
    const current: Caps = { ...zero, trackedFiles: 10, testFiles: 3 }
    const caps: Caps = { ...zero, trackedFiles: 8, testFiles: 3 }
    expect(overages(current, caps)).toEqual([{ metric: "trackedFiles", value: 10, cap: 8, over: 2 }])
  })
})

describe("measure", () => {
  test("counts tracked files, tests, markdown and source lines, and changelog bytes", () => {
    const root = mkdtempSync(join(tmpdir(), "bloat-budget-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: root })
      const write = (path: string, content: string): void => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), content)
      }
      write("src/a.ts", "a\nb\n")
      write("test/a.test.ts", "test\n")
      write("README.md", "line\n")
      write("docs/changelog.html", "<html></html>\n")
      execFileSync("git", ["add", "-A"], { cwd: root })
      const measured = measure(root)
      expect(measured.trackedFiles).toBe(4)
      expect(measured.testFiles).toBe(1)
      expect(measured.sourceLines).toBe(2)
      expect(measured.markdownLines).toBe(1)
      expect(measured.changelogBytes).toBe(14)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
