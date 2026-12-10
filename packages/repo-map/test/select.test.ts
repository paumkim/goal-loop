import { describe, expect, test } from "bun:test"
import { selectFiles } from "../src/select.ts"
import type { FileSymbol, RepoFile } from "../src/types.ts"

const files: readonly RepoFile[] = [
  { path: "docs/readme.md", language: null, bytes: 10 },
  { path: "src/a.ts", language: "typescript", bytes: 10 },
  { path: "src/b.ts", language: "typescript", bytes: 10 },
  { path: "src/c.ts", language: "typescript", bytes: 10 },
]
const symbolsByPath = new Map<string, readonly FileSymbol[]>([
  ["src/c.ts", [{ path: "src/c.ts", name: "parseGoal", kind: "function", line: 1 }]],
])
const importsByPath = new Map<string, readonly string[]>([
  ["src/b.ts", ["src/a.ts"]],
  ["src/c.ts", ["src/a.ts"]],
])

describe("selectFiles", () => {
  test("changed files rank first and pull in their importers", () => {
    const selection = selectFiles({ files, symbolsByPath, importsByPath, changed: ["src/a.ts"], query: "", maxFiles: 3 })
    expect(selection.paths[0]).toBe("src/a.ts")
    expect(selection.paths).toContain("src/b.ts")
    expect(selection.reasons.get("src/b.ts")).toContain("imports changed")
  })

  test("query terms match paths and symbol names", () => {
    const selection = selectFiles({ files, symbolsByPath, importsByPath, changed: [], query: "parse goal", maxFiles: 2 })
    expect(selection.paths[0]).toBe("src/c.ts")
  })

  test("equal scores tiebreak by code-unit order, not locale collation", () => {
    // Code-unit order puts "src/Z.ts" before "src/a.ts"; ICU localeCompare reverses
    // them, and the fallback below uses code-unit order. Pin one definition.
    const tieFiles: readonly RepoFile[] = [
      { path: "src/a.ts", language: "typescript", bytes: 10 },
      { path: "src/Z.ts", language: "typescript", bytes: 10 },
    ]
    const selection = selectFiles({
      files: tieFiles,
      symbolsByPath: new Map(),
      importsByPath: new Map(),
      changed: ["src/a.ts", "src/Z.ts"],
      query: "",
      maxFiles: 1,
    })
    expect(selection.paths).toEqual(["src/Z.ts"])
  })

  test("caps the selection and falls back deterministically", () => {
    // Input order must not matter: the fallback is the first files by path,
    // so a reversed listing still selects docs/readme.md and src/a.ts.
    const selection = selectFiles({ files: [...files].reverse(), symbolsByPath, importsByPath, changed: [], query: "", maxFiles: 2 })
    expect(selection.paths).toEqual(["docs/readme.md", "src/a.ts"])
    expect(selection.reasons.get("src/a.ts")).toEqual(["fallback"])
  })
})
