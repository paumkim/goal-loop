import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { measure, overages, parseCaps, type Caps } from "../../script/gate/bloat-budget.ts"

const zero: Caps = { trackedFiles: 0, testFiles: 0, markdownLines: 0, sourceLines: 0, changelogBytes: 0 }

describe("overages", () => {
  test("reports only metrics above their cap, with the excess", () => {
    const current: Caps = { ...zero, trackedFiles: 10, testFiles: 3 }
    const caps: Caps = { ...zero, trackedFiles: 8, testFiles: 3 }
    expect(overages(current, caps)).toEqual([{ metric: "trackedFiles", value: 10, cap: 8, over: 2 }])
  })
})

describe("parseCaps", () => {
  test("accepts a complete caps object", () => {
    expect(parseCaps('{"trackedFiles":620,"testFiles":300,"markdownLines":18000,"sourceLines":28000,"changelogBytes":262144}')).toEqual({
      trackedFiles: 620,
      testFiles: 300,
      markdownLines: 18000,
      sourceLines: 28000,
      changelogBytes: 262144,
    })
  })

  test("rejects non-object roots and missing, non-numeric, negative or non-finite caps", () => {
    // A missing/non-numeric cap made `measured > cap` false forever, silently unenforcing that metric.
    for (const text of [
      "null",
      "[]",
      '"x"',
      '{"trackedFiles":620}',
      '{"trackedFiles":"620","testFiles":300,"markdownLines":18000,"sourceLines":28000,"changelogBytes":262144}',
      '{"trackedFiles":-1,"testFiles":300,"markdownLines":18000,"sourceLines":28000,"changelogBytes":262144}',
      '{"trackedFiles":1e999,"testFiles":300,"markdownLines":18000,"sourceLines":28000,"changelogBytes":262144}',
    ]) {
      expect(() => parseCaps(text)).toThrow(/invalid shape/)
    }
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

  test("the verbatim history archive is excluded from live markdown lines", () => {
    const root = mkdtempSync(join(tmpdir(), "bloat-budget-archive-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: root })
      const write = (path: string, content: string): void => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), content)
      }
      write("docs/live.md", "one\ntwo\n")
      write("specs/archive/workstreams.md", "a\nb\nc\nd\n")
      execFileSync("git", ["add", "-A"], { cwd: root })
      const measured = measure(root)
      // The archive stays a tracked file, but it is append-only history, not live context.
      expect(measured.trackedFiles).toBe(2)
      expect(measured.markdownLines).toBe(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
  test("a tracked-but-deleted file counts as zero lines instead of crashing measure", () => {
    const root = mkdtempSync(join(tmpdir(), "bloat-budget-deleted-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: root })
      const write = (path: string, content: string): void => {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), content)
      }
      write("src/a.ts", "a\nb\n")
      write("README.md", "line\n")
      execFileSync("git", ["add", "-A"], { cwd: root })
      // Tracked but gone from the worktree: git ls-files still lists it, so the read
      // proves absence (ENOENT) and counts 0 — same split as the absent changelog.
      rmSync(join(root, "src", "a.ts"))
      const measured = measure(root)
      expect(measured.trackedFiles).toBe(2)
      expect(measured.sourceLines).toBe(0)
      expect(measured.markdownLines).toBe(1)
      expect(measured.changelogBytes).toBe(0)
      // A looped tracked source file proves nothing: measure still throws ELOOP.
      symlinkSync(join(root, "src", "a.ts"), join(root, "src", "a.ts"))
      expect(() => measure(root)).toThrow(/ELOOP/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a looped changelog fails loudly instead of counting as zero bytes", () => {
    const root = mkdtempSync(join(tmpdir(), "bloat-budget-loop-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: root })
      mkdirSync(join(root, "docs"), { recursive: true })
      const changelog = join(root, "docs/changelog.html")
      symlinkSync(changelog, changelog)
      execFileSync("git", ["add", "-A"], { cwd: root })
      expect(() => measure(root)).toThrow(/ELOOP/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
