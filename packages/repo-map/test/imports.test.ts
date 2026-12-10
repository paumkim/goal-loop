import { describe, expect, test } from "bun:test"
import { symlinkSync } from "node:fs"
import { join } from "node:path"
import { buildImportGraph, extractImportSpecifiers, resolveImport } from "../src/imports.ts"
import { aliasCandidateBases, loadTsconfigAliases } from "../src/tsconfig-paths.ts"
import { makeDir, makeRepo } from "./helpers.ts"

describe("extractImportSpecifiers", () => {
  test("collects static, re-export, require and dynamic imports", () => {
    const content = [
      'import { a } from "./a"',
      'export { b } from "../b"',
      'const c = require("./c")',
      'const d = await import("./d")',
      'import "side-effect.css"',
    ].join("\n")
    expect(extractImportSpecifiers("typescript", content).sort()).toEqual(["./a", "./c", "./d", "../b", "side-effect.css"].sort())
  })

  test("collects Python from/import modules", () => {
    const content = ["from pkg.mod import thing", "import os, json as j"].join("\n")
    expect(extractImportSpecifiers("python", content).sort()).toEqual(["json", "os", "pkg.mod"])
  })

  test("returns nothing for unsupported languages", () => {
    expect(extractImportSpecifiers("rust", "use crate::x;")).toEqual([])
  })
})

describe("resolveImport", () => {
  const known = new Set(["src/a.ts", "src/b.ts", "src/lib/index.ts", "pkg/mod.py"])

  test("resolves relative specifiers with extensions and index files", () => {
    expect(resolveImport("src/main.ts", "./a", known)).toBe("src/a.ts")
    expect(resolveImport("src/main.ts", "./lib", known)).toBe("src/lib/index.ts")
  })

  test("resolves dotted Python modules", () => {
    expect(resolveImport("main.py", "pkg.mod", known)).toBe("pkg/mod.py")
  })

  test("returns null for external packages", () => {
    expect(resolveImport("src/main.ts", "react", known)).toBeNull()
  })
})

describe("buildImportGraph", () => {
  test("maps repo files to their resolved dependencies", () => {
    const fixture = makeRepo({
      "src/a.ts": "export const a = 1\n",
      "src/b.ts": 'import { a } from "./a"\nexport const b = a\n',
      "src/c.ts": 'import { b } from "./b"\n',
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "src/a.ts", language: "typescript", bytes: 18 },
        { path: "src/b.ts", language: "typescript", bytes: 44 },
        { path: "src/c.ts", language: "typescript", bytes: 22 },
      ])
      expect(graph.get("src/b.ts")).toEqual(["src/a.ts"])
      expect(graph.get("src/c.ts")).toEqual(["src/b.ts"])
    } finally {
      fixture.cleanup()
    }
  })

  test("resolves tsconfig paths aliases against baseUrl, keeping the root-relative fallback", () => {
    const fixture = makeDir({
      "tsconfig.json":
        '{\n  // alias root\n  "compilerOptions": {\n    "baseUrl": "src",\n    "paths": {\n      "@app/*": ["app/*"],\n      "@lib": ["lib/index.ts"],\n    },\n  },\n}\n',
      "src/app/feature.ts": "export const feature = 1\n",
      "src/lib/index.ts": "export const lib = 1\n",
      "src/main.ts": 'import { feature } from "@app/feature"\nimport { lib } from "@lib"\nimport { plain } from "src/app/feature"\n',
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "src/app/feature.ts", language: "typescript", bytes: 25 },
        { path: "src/lib/index.ts", language: "typescript", bytes: 22 },
        { path: "src/main.ts", language: "typescript", bytes: 120 },
      ])
      expect(graph.get("src/main.ts")).toEqual(["src/app/feature.ts", "src/lib/index.ts"])
    } finally {
      fixture.cleanup()
    }
  })

  test("an unreadable supported file gets an explicit empty entry, not absence", () => {
    const fixture = makeDir({})
    try {
      symlinkSync("loop.ts", join(fixture.root, "loop.ts"))
      const graph = buildImportGraph(fixture.root, [{ path: "loop.ts", language: "typescript", bytes: 10 }])
      expect(graph.has("loop.ts")).toBe(true)
      expect(graph.get("loop.ts")).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })
})

describe("tsconfig paths", () => {
  test("loads JSONC aliases under baseUrl, exact patterns first", () => {
    const fixture = makeDir({
      "tsconfig.json": '{ /* root */ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"], "@app": ["src/app.ts"] } } }',
    })
    try {
      const aliases = loadTsconfigAliases(fixture.root)
      expect(aliases.map((alias) => alias.pattern)).toEqual(["@app", "@/*"])
      expect(aliasCandidateBases("@app", aliases)).toEqual(["src/app.ts"])
      expect(aliasCandidateBases("@/lib/util", aliases)).toEqual(["src/lib/util"])
      expect(aliasCandidateBases("react", aliases)).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })

  test("returns no aliases without a readable tsconfig", () => {
    const fixture = makeDir({})
    try {
      expect(loadTsconfigAliases(fixture.root)).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })
})
