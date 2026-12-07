/**
 * Pinning test for script/gate/src-read-lint.ts: the detector must catch every shape a test in
 * this repo actually uses to read src/ as text (direct reads, read-helper indirection, directory
 * walkers, candidate-dir resolution), must not count imports or comments, and the real test tree
 * must match the inventoried allowlist exactly — no unlisted reader, no stale entry.
 */
import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { SRC_READ_ALLOWLIST, diagnose, fileReadsSrc, findSrcReads } from "../../script/gate/src-read-lint.ts"

const DIRECT = 'const s = readFileSync(join(ROOT, "src", "a.ts"), "utf8")'

describe("src-read detector", () => {
  test("counts direct reads of src/ paths", () => {
    expect(fileReadsSrc(DIRECT)).toBe(true)
    expect(fileReadsSrc('const s = read("src/plugin/a.ts")')).toBe(true)
    expect(fileReadsSrc('const s = readRepo("src/core/git.ts")')).toBe(true)
    expect(fileReadsSrc('const s = readFileSync(new URL("../../src/tui/app.tsx", import.meta.url), "utf8")')).toBe(true)
    expect(fileReadsSrc("const s = await readFile(new URL(`../../src/core/evidence/${file}`, import.meta.url), \"utf8\")")).toBe(true)
  })

  test("counts read-helper indirection over a path array", () => {
    const text = [
      'const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")',
      'const FILES = ["src/runtime/a.ts", "src/runtime/b.ts"] as const',
      "for (const path of FILES) { const source = read(path) }",
    ].join("\n")
    expect(fileReadsSrc(text)).toBe(true)
  })

  test("counts directory walkers rooted at src/ and candidate-dir resolution", () => {
    const walker = [
      "const walk = (rel: string, out: string[] = []): string[] => {",
      "  for (const name of readdirSync(join(ROOT, rel))) out.push(name)",
      "  return out",
      "}",
      'const files = walk("src")',
    ].join("\n")
    expect(fileReadsSrc(walker)).toBe(true)
    const candidates = [
      'const CANDIDATE_DIRS = [".", "src", "src/core"]',
      "const resolve = (ref: string) => existsSync(join(ROOT, ref))",
    ].join("\n")
    expect(fileReadsSrc(candidates)).toBe(true)
  })

  test("ignores imports, comments, writes, and reads of non-src paths", () => {
    const importsOnly = [
      'import { thing } from "../../src/core/a.ts"',
      "import {",
      "  other,",
      '} from "../../src/core/b.ts"',
      'const s = readFileSync(join(root, "SPEC.md"), "utf8")',
    ].join("\n")
    expect(fileReadsSrc(importsOnly)).toBe(false)
    expect(fileReadsSrc('// readFileSync("src/a.ts") in a comment\nconst t = 1')).toBe(false)
    expect(fileReadsSrc('writeFileSync(join(wt, "src", "work.txt"), "work\\n")')).toBe(false)
    expect(fileReadsSrc('const s = readFileSync(join(root, "components.json"), "utf8")')).toBe(false)
    const docsWalker = [
      "const walk = (rel: string) => readdirSync(join(ROOT, rel))",
      'const pages = walk("docs")',
    ].join("\n")
    expect(fileReadsSrc(docsWalker)).toBe(false)
  })

  test("a test-name string mentioning import( does not hide later reads", () => {
    const text = [
      'test("both consumers import the shared helper", async () => {',
      '  const source = readFileSync(new URL("../../src/core/evidence/view.ts", import.meta.url), "utf8")',
      "})",
    ].join("\n")
    expect(fileReadsSrc(text)).toBe(true)
  })
})

describe("src-read inventory", () => {
  const cleanTree = (): Record<string, string> =>
    Object.fromEntries(Object.keys(SRC_READ_ALLOWLIST).map((path) => [path, DIRECT]))

  test("every allowlisted file with a src read diagnoses clean", () => {
    expect(diagnose(cleanTree())).toEqual([])
    expect(findSrcReads(cleanTree())).toHaveLength(Object.keys(SRC_READ_ALLOWLIST).length)
  })

  test("a new unlisted src reader fails with its path named", () => {
    const failures = diagnose({ ...cleanTree(), "test/plugin/new-pin.test.ts": DIRECT })
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain("test/plugin/new-pin.test.ts")
    expect(failures[0]).toContain("not inventoried")
  })

  test("an allowlist entry whose file stops reading src/ is stale and fails", () => {
    const tree = cleanTree()
    delete tree["test/plugin/command-separation.test.ts"]
    const failures = diagnose(tree)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain("test/plugin/command-separation.test.ts")
    expect(failures[0]).toContain("stale")
  })

  test("the real test tree matches the inventory exactly", () => {
    const root = join(import.meta.dir, "..", "..")
    const files: Record<string, string> = {}
    const collect = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) collect(full)
        else if (/\.tsx?$/.test(entry.name)) files[relative(root, full).split("\\").join("/")] = readFileSync(full, "utf8")
      }
    }
    collect(join(root, "test"))
    expect(diagnose(files)).toEqual([])
  })
})
