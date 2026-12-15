/**
 * The hand-written README maps stay the entry points after the generated
 * per-folder indexes were cut (audit-cuts): STRUCTURE.md states the new
 * mandate and each kept map still describes its area.
 */
import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("hand-written README maps", () => {
  test("STRUCTURE.md carries the no-generated-indexes mandate and names the kept maps", () => {
    const structure = read("STRUCTURE.md")
    expect(structure).toContain("carry no generated per-folder `README.md` indexes")
    expect(structure).toContain("[src/core/README.md](src/core/README.md)")
  })

  test("src/core and src/core/provider maps exist and describe their folders", () => {
    expect(existsSync(join(ROOT, "src/core/README.md"))).toBe(true)
    expect(read("src/core/README.md")).toContain("Learning log, outcome telemetry")
    expect(existsSync(join(ROOT, "src/core/provider/README.md"))).toBe(true)
    expect(read("src/core/provider/README.md")).toContain("readProviderSignal")
  })

  test("docs and specs maps exist", () => {
    expect(read("docs/README.md")).toContain("`parallel-work.md`")
    const specs = read("specs/README.md")
    expect(specs.length).toBeGreaterThan(200)
    expect(specs).toContain("| Decisions and their rationale | `docs/adr/` |")
    expect(specs).not.toContain("not yet created; interim owner is the `SPEC.md` workstream notes")
  })

  test("docs map lists every audit record, the live backlog, and both asset kinds", () => {
    const docsMap = read("docs/README.md")
    const audits = readdirSync(join(ROOT, "docs/audits"))
      .filter((name) => name.endsWith(".md"))
      .sort()
    expect(audits.length).toBeGreaterThan(0)
    for (const audit of audits) expect(docsMap).toContain(`audits/${audit}`)
    expect(docsMap).toContain("`improvement-backlog.json`")
    expect(docsMap).toContain("`assets/*.svg`")
  })

  test("docs map names every docs subdirectory", () => {
    // The map is the entry point for docs/: a subdirectory missing from it is unfindable
    // from the index even though specs/README.md may point at it as an authority.
    const docsMap = read("docs/README.md")
    const groups = readdirSync(join(ROOT, "docs"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
    expect(groups.length).toBeGreaterThan(0)
    for (const group of groups) expect(docsMap).toContain(`${group}/`)
  })

  test("STRUCTURE.md names every test folder, package, and src README map", () => {
    const structure = read("STRUCTURE.md")
    const dirs = (path: string): string[] =>
      readdirSync(join(ROOT, path), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort()
    for (const folder of dirs("test")) expect(structure).toContain(`test/${folder}/`)
    for (const pkg of dirs("packages")) expect(structure).toContain(`packages/${pkg}/`)
    const maps = readdirSync(join(ROOT, "src"), { recursive: true })
      .filter((name): name is string => typeof name === "string" && name.endsWith("README.md"))
      .map((name) => `src/${name}`)
      .sort()
    expect(maps.length).toBeGreaterThan(0)
    for (const map of maps) expect(structure).toContain(map)
  })

  test("README repository map names every package", () => {
    // The map is the front-page entry point: a package missing from it is unfindable
    // from the README even though its own README exists.
    const map = read("README.md")
    const packages = readdirSync(join(ROOT, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
    expect(packages.length).toBeGreaterThan(0)
    for (const pkg of packages) expect(map.includes(`packages/${pkg}`), `README map does not name packages/${pkg}`).toBe(true)
  })

  test("a module README file table names every sibling source file", () => {
    // A `| File |` table promises one row per file in its folder. Files added later
    // drift out silently, so derive the expectation from the tree instead of the prose.
    const maps = readdirSync(join(ROOT, "src"), { recursive: true })
      .filter((name): name is string => typeof name === "string" && name.endsWith("README.md"))
    for (const map of maps) {
      const text = read(join("src", map))
      if (!text.includes("| File |")) continue
      const dir = join(ROOT, "src", map, "..")
      for (const file of readdirSync(dir).filter((name) => /\.tsx?$/.test(name)).sort())
        expect(text.includes(`\`${file}\``), `${map} does not name ${file}`).toBe(true)
    }
  })

  test("single-suite commands name the folder pattern the tree actually uses", () => {
    // Suites live in folders named after the part they check; no test file sits at test/ root.
    for (const path of ["AGENTS.md", "CONTRIBUTING.md"]) {
      const text = read(path)
      expect(text).toContain("bun test test/<folder>/<name>.test.ts")
      expect(text).not.toContain("bun test test/<name>.test.ts")
    }
  })
})
