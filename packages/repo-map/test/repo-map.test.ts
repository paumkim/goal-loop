import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { listChangedFiles, listRepoFiles } from "../src/git.ts"
import { buildRepoMap, renderRepoMap } from "../src/repo-map.ts"
import { makeDir, makeRepo } from "./helpers.ts"

describe("buildRepoMap", () => {
  test("indexes the working tree, including untracked files and uncommitted edits", () => {
    const fixture = makeRepo({ "src/a.ts": "export function alpha() {}\n", "README.md": "# hi\n" })
    try {
      expect(listRepoFiles(fixture.root)).toEqual(["README.md", "src/a.ts"])
      const map = buildRepoMap(fixture.root)
      expect(map.files.map((file) => file.path)).toEqual(["README.md", "src/a.ts"])
      expect(map.symbols).toEqual([{ path: "src/a.ts", name: "alpha", kind: "function", line: 1 }])
      expect(map.truncated).toBe(false)
    } finally {
      fixture.cleanup()
    }
  })

  test("caps files and symbols and reports truncation", () => {
    const fixture = makeRepo({
      "a.ts": "export function one() {}\nexport function two() {}\n",
      "b.ts": "export const b = 1\n",
    })
    try {
      const map = buildRepoMap(fixture.root, { maxFiles: 1, maxSymbolsPerFile: 1 })
      expect(map.files).toHaveLength(1)
      expect(map.symbols).toHaveLength(1)
      expect(map.truncated).toBe(true)
    } finally {
      fixture.cleanup()
    }
  })
})

describe("renderRepoMap", () => {
  test("renders paths with indented signatures", () => {
    const fixture = makeRepo({ "src/a.ts": "export class Alpha {}\n" })
    try {
      const rendered = renderRepoMap(buildRepoMap(fixture.root))
      expect(rendered).toContain("# repo map: 1 file, 1 symbol")
      expect(rendered).toContain("src/a.ts\n  class Alpha")
    } finally {
      fixture.cleanup()
    }
  })
})

describe("listChangedFiles", () => {
  test("sees uncommitted edits and untracked files", () => {
    const fixture = makeRepo({ "a.ts": "export const a = 1\n" })
    try {
      writeFileSync(join(fixture.root, "a.ts"), "export const a = 2\n")
      writeFileSync(join(fixture.root, "new.ts"), "export const n = 1\n")
      expect(listChangedFiles(fixture.root)).toEqual(["a.ts", "new.ts"])
    } finally {
      fixture.cleanup()
    }
  })

  test("returns real paths for names git would C-quote or a line trim would mangle", () => {
    const names = [" lead.ts", "café.ts", "trail.ts ", "with\ttab.ts"]
    const fixture = makeRepo(Object.fromEntries(names.map((name) => [name, "export const weirdValue = 1\n"])))
    try {
      for (const name of names) writeFileSync(join(fixture.root, name), "export const weirdValue = 2\n")
      expect(listChangedFiles(fixture.root)).toEqual(names)
    } finally {
      fixture.cleanup()
    }
  })

  test("tolerates the missing HEAD of a fresh repo but not a non-repo root", () => {
    const fresh = makeDir({ "a.ts": "export const alpha = 1\n" })
    const plain = makeDir({})
    try {
      execFileSync("git", ["init", "-q"], { cwd: fresh.root })
      expect(listChangedFiles(fresh.root)).toEqual(["a.ts"])
      expect(() => listChangedFiles(plain.root)).toThrow()
    } finally {
      fresh.cleanup()
      plain.cleanup()
    }
  })
})

describe("buildRepoMap unreadable entries", () => {
  test("keeps tracked dangling and looping symlinks and reports truncation", () => {
    const fixture = makeRepo({ "a.ts": "export const alpha = 1\n" })
    try {
      symlinkSync("missing-target.ts", join(fixture.root, "dangling.ts"))
      symlinkSync("loop.ts", join(fixture.root, "loop.ts"))
      execFileSync("git", ["add", "-A"], { cwd: fixture.root })
      execFileSync("git", ["commit", "-qm", "links"], { cwd: fixture.root })
      const map = buildRepoMap(fixture.root)
      expect(map.files.map((file) => file.path)).toEqual(["a.ts", "dangling.ts", "loop.ts"])
      expect(map.truncated).toBe(true)
    } finally {
      fixture.cleanup()
    }
  })

  test("clamps negative caps to zero instead of slicing from the end", () => {
    const fixture = makeRepo({
      "a.ts": "export function one() {}\n",
      "b.ts": "export const beta = 1\n",
    })
    try {
      const noFiles = buildRepoMap(fixture.root, { maxFiles: -1 })
      expect(noFiles.files).toEqual([])
      expect(noFiles.truncated).toBe(true)
      const noSymbols = buildRepoMap(fixture.root, { maxSymbolsPerFile: -1 })
      expect(noSymbols.files).toHaveLength(2)
      expect(noSymbols.symbols).toEqual([])
      expect(noSymbols.truncated).toBe(true)
    } finally {
      fixture.cleanup()
    }
  })
})
