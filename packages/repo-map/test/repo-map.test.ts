import { describe, expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { listChangedFiles, listRepoFiles } from "../src/git.ts"
import { buildRepoMap, renderRepoMap } from "../src/repo-map.ts"
import { makeRepo } from "./helpers.ts"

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
})
