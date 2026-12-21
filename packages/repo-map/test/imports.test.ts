import { describe, expect, test } from "bun:test"
import { symlinkSync, writeFileSync } from "node:fs"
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

  test("collects wrapped multi-line import, re-export and type-import specifiers", () => {
    const content = [
      "import {",
      "  a,",
      "  b,",
      '} from "./a"',
      "export {",
      "  c,",
      '} from "../b"',
      "import type {",
      "  T,",
      '} from "./types"',
    ].join("\n")
    expect(extractImportSpecifiers("typescript", content).sort()).toEqual(["./a", "./types", "../b"].sort())
  })

  test("does not swallow a later string after a quote-less import", () => {
    const content = ["import {", "  a,", "}", 'const s = "./not-a-module"'].join("\n")
    expect(extractImportSpecifiers("typescript", content)).toEqual([])
  })

  test("collects Python from/import modules", () => {
    const content = ["from pkg.mod import thing", "import os, json as j"].join("\n")
    expect(extractImportSpecifiers("python", content).sort()).toEqual(["json", "os", "pkg.mod"])
  })

  test("collects relative Python from-imports, including bare-dot packages", () => {
    const content = [
      "from .pkg import a",
      "from ..pkg.sub import b",
      "from . import c",
      "from .. import d",
      "import os",
    ].join("\n")
    expect(extractImportSpecifiers("python", content).sort()).toEqual([".", "..", ".pkg", "..pkg.sub", "os"].sort())
  })

  test("collects Go single, aliased and grouped imports, skipping string literals", () => {
    const content = [
      "package main",
      'import "fmt"',
      'import alias "example.com/mymod/pkg"',
      "import (",
      '\t"os"',
      '\tdot "example.com/mymod/dotpkg"',
      '\t_ "example.com/mymod/unused"',
      ")",
      'var s = "not/an/import"',
    ].join("\n")
    expect(extractImportSpecifiers("go", content).sort()).toEqual(
      ["example.com/mymod/dotpkg", "example.com/mymod/pkg", "example.com/mymod/unused", "fmt", "os"].sort(),
    )
  })

  test("collects Rust use paths: single, pub, aliased, grouped, glob and multi-line", () => {
    const content = [
      "use crate::network::packet;",
      "pub use crate::storage::{Store, Config};",
      "pub(crate) use self::inner::thing;",
      "use std::collections::HashMap;",
      "use crate::util as helpers;",
      "use super::{a, b::c};",
      "use crate::x::*;",
      "use crate::{",
      "  multi,",
      "  line,",
      "};",
      "let s = 1;",
    ].join("\n")
    expect(extractImportSpecifiers("rust", content).sort()).toEqual(
      [
        "crate::line",
        "crate::multi",
        "crate::network::packet",
        "crate::storage::Config",
        "crate::storage::Store",
        "crate::util",
        "crate::x::*",
        "self::inner::thing",
        "std::collections::HashMap",
        "super::a",
        "super::b::c",
      ].sort(),
    )
  })

  test("collapses a grouped Rust self import to the module it names", () => {
    const content = [
      "use crate::network::{self, packet};",
      "use super::storage::{self as store, Config};",
      "use crate::{self};",
    ].join("\n")
    expect(extractImportSpecifiers("rust", content).sort()).toEqual(
      ["crate::network", "crate::network::packet", "super::storage", "super::storage::Config"].sort(),
    )
  })

  test("expands nested Rust brace groups", () => {
    const content = ["use crate::{net::{tcp, udp}, storage};", "use crate::outer::{inner::{deep, deeper}, leaf};"].join("\n")
    expect(extractImportSpecifiers("rust", content)).toEqual([
      "crate::net::tcp",
      "crate::net::udp",
      "crate::storage",
      "crate::outer::inner::deep",
      "crate::outer::inner::deeper",
      "crate::outer::leaf",
    ])
  })

  test("bounds Rust brace expansion from crafted paths", () => {
    const group = (name: string) => `{${name}a,${name}b}`
    const path = `crate${Array.from({ length: 12 }, (_, index) => group(`n${index}`)).join("::")}`
    expect(extractImportSpecifiers("rust", `use ${path};`).length).toBe(0)
  })
})

describe("resolveImport", () => {
  const known = new Set([
    "src/a.ts",
    "src/b.ts",
    "src/c.tsx",
    "src/d.mts",
    "src/e.cts",
    "src/only.d.ts",
    "src/lib/index.ts",
    "pkg/mod.py",
  ])

  test("resolves relative specifiers with extensions and index files", () => {
    expect(resolveImport("src/main.ts", "./a", known)).toBe("src/a.ts")
    expect(resolveImport("src/main.ts", "./lib", known)).toBe("src/lib/index.ts")
    // A bare "." / ".." directory import still resolves through the generic index fallback.
    const jsKnown = new Set(["src/index.ts", "index.ts"])
    expect(resolveImport("src/main.ts", ".", jsKnown)).toBe("src/index.ts")
    expect(resolveImport("src/main.ts", "./d", known)).toBe("src/d.mts")
  })

  test("resolves JS-family specifiers to their TypeScript sources", () => {
    expect(resolveImport("src/main.ts", "./a.js", known)).toBe("src/a.ts")
    expect(resolveImport("src/main.ts", "./c.jsx", known)).toBe("src/c.tsx")
    expect(resolveImport("src/main.ts", "./d.mjs", known)).toBe("src/d.mts")
    expect(resolveImport("src/main.ts", "./e.cjs", known)).toBe("src/e.cts")
    expect(resolveImport("src/main.ts", "./only.js", known)).toBe("src/only.d.ts")
  })

  test("an exact JS file wins over its TypeScript counterpart", () => {
    const both = new Set(["src/a.js", "src/a.ts"])
    expect(resolveImport("src/main.ts", "./a.js", both)).toBe("src/a.js")
  })

  test("resolves dotted Python modules", () => {
    expect(resolveImport("main.py", "pkg.mod", known)).toBe("pkg/mod.py")
  })

  test("resolves bare Python modules to repo files", () => {
    const bareKnown = new Set(["mymodule.py", "pkg/__init__.py"])
    expect(resolveImport("main.py", "mymodule", bareKnown)).toBe("mymodule.py")
    expect(resolveImport("main.py", "pkg", bareKnown)).toBe("pkg/__init__.py")
  })

  test("resolves relative Python modules by leading-dot level", () => {
    const pyKnown = new Set([
      "pkg/__init__.py",
      "pkg/top.py",
      "pkg/sub/__init__.py",
      "pkg/sub/sibling.py",
      "pkg/sub/nested/deep.py",
      "pkg/sub/nested/__init__.py",
      "pkg/sub/mod.py",
    ])
    expect(resolveImport("pkg/sub/mod.py", ".sibling", pyKnown)).toBe("pkg/sub/sibling.py")
    expect(resolveImport("pkg/sub/mod.py", ".nested.deep", pyKnown)).toBe("pkg/sub/nested/deep.py")
    expect(resolveImport("pkg/sub/mod.py", ".nested", pyKnown)).toBe("pkg/sub/nested/__init__.py")
    expect(resolveImport("pkg/sub/mod.py", "..top", pyKnown)).toBe("pkg/top.py")
    expect(resolveImport("pkg/sub/mod.py", ".", pyKnown)).toBe("pkg/sub/__init__.py")
    expect(resolveImport("pkg/sub/mod.py", "..", pyKnown)).toBe("pkg/__init__.py")
    // An __init__ module lives in its own package directory, so level 1 is that directory.
    expect(resolveImport("pkg/sub/__init__.py", ".sibling", pyKnown)).toBe("pkg/sub/sibling.py")
    // Climbing past the repo root cannot resolve.
    expect(resolveImport("pkg/mod.py", "...above", pyKnown)).toBeNull()
    expect(resolveImport("main.py", "..above", pyKnown)).toBeNull()
  })

  test("resolves Rust crate paths under the importing file's src/ tree", () => {
    const rustKnown = new Set([
      "src/lib.rs",
      "src/network/mod.rs",
      "src/network/packet.rs",
      "src/network/transport/mod.rs",
      "src/storage.rs",
      "src/storage/config.rs",
      "crates/app/src/lib.rs",
      "crates/app/src/worker.rs",
    ])
    expect(resolveImport("src/lib.rs", "crate::network::packet", rustKnown)).toBe("src/network/packet.rs")
    expect(resolveImport("src/lib.rs", "crate::network::transport", rustKnown)).toBe("src/network/transport/mod.rs")
    expect(resolveImport("src/lib.rs", "crate::network", rustKnown)).toBe("src/network/mod.rs")
    expect(resolveImport("src/lib.rs", "crate::storage::config", rustKnown)).toBe("src/storage/config.rs")
    // A glob names the module itself.
    expect(resolveImport("src/lib.rs", "crate::network::*", rustKnown)).toBe("src/network/mod.rs")
    // A nested crate resolves inside its own src/ tree, not the repo-root one.
    expect(resolveImport("crates/app/src/lib.rs", "crate::worker", rustKnown)).toBe("crates/app/src/worker.rs")
    // A crate path with no matching file resolves to nothing.
    expect(resolveImport("src/lib.rs", "crate::missing::thing", rustKnown)).toBeNull()
    // Other heads are external crates.
    expect(resolveImport("src/lib.rs", "std::collections::HashMap", rustKnown)).toBeNull()
    expect(resolveImport("src/lib.rs", "serde::Serialize", rustKnown)).toBeNull()
  })

  test("resolves Rust self and super paths from the file's module directory", () => {
    const rustKnown = new Set(["src/network/mod.rs", "src/network/packet.rs", "src/network/transport/mod.rs", "src/storage.rs"])
    // In a mod.rs the module directory is the file's own directory.
    expect(resolveImport("src/network/mod.rs", "self::packet", rustKnown)).toBe("src/network/packet.rs")
    expect(resolveImport("src/network/mod.rs", "super::storage", rustKnown)).toBe("src/storage.rs")
    // In a named file the module directory is the file's stem subdirectory.
    expect(resolveImport("src/network/packet.rs", "super::transport", rustKnown)).toBe("src/network/transport/mod.rs")
    expect(resolveImport("src/network/transport/mod.rs", "super::super::storage", rustKnown)).toBe("src/storage.rs")
    const namedKnown = new Set(["src/network.rs", "src/network/packet.rs", "src/storage.rs"])
    expect(resolveImport("src/network.rs", "self::packet", namedKnown)).toBe("src/network/packet.rs")
    expect(resolveImport("src/network.rs", "super::storage", namedKnown)).toBe("src/storage.rs")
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

  test("maps wrapped multi-line imports to their resolved dependencies", () => {
    const fixture = makeRepo({
      "src/a.ts": "export const a = 1\n",
      "src/b.ts": 'import {\n  a,\n} from "./a"\nexport const b = a\n',
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "src/a.ts", language: "typescript", bytes: 18 },
        { path: "src/b.ts", language: "typescript", bytes: 44 },
      ])
      expect(graph.get("src/b.ts")).toEqual(["src/a.ts"])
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

  test("maps JS-extension specifiers (relative and alias) to TypeScript sources", () => {
    const fixture = makeDir({
      "tsconfig.json":
        '{ "compilerOptions": { "baseUrl": ".", "paths": { "@app/*": ["src/app/*"] } } }',
      "src/app/feature.ts": "export const feature = 1\n",
      "src/lib.ts": "export const lib = 1\n",
      "src/main.ts": 'import { lib } from "./lib.js"\nimport { feature } from "@app/feature.js"\n',
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "src/app/feature.ts", language: "typescript", bytes: 25 },
        { path: "src/lib.ts", language: "typescript", bytes: 21 },
        { path: "src/main.ts", language: "typescript", bytes: 80 },
      ])
      expect(graph.get("src/main.ts")).toEqual(["src/app/feature.ts", "src/lib.ts"])
    } finally {
      fixture.cleanup()
    }
  })

  test("maps relative Python imports to their package files", () => {
    const fixture = makeRepo({
      "pkg/top.py": "x = 1\n",
      "pkg/sub/sibling.py": "from ..top import x\nfrom . import helper\n",
      "pkg/sub/__init__.py": "y = 2\n",
      "pkg/sub/helper.py": "z = 3\n",
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "pkg/top.py", language: "python", bytes: 6 },
        { path: "pkg/sub/sibling.py", language: "python", bytes: 44 },
        { path: "pkg/sub/__init__.py", language: "python", bytes: 6 },
        { path: "pkg/sub/helper.py", language: "python", bytes: 6 },
      ])
      // `from . import helper` names the package itself, not the submodule file.
      expect(graph.get("pkg/sub/sibling.py")).toEqual(["pkg/sub/__init__.py", "pkg/top.py"])
    } finally {
      fixture.cleanup()
    }
  })

  test("maps a bare Python module import to its repo file", () => {
    const fixture = makeRepo({
      "mymodule.py": "x = 1\n",
      "main.py": "import mymodule\nprint(mymodule.x)\n",
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "mymodule.py", language: "python", bytes: 6 },
        { path: "main.py", language: "python", bytes: 34 },
      ])
      expect(graph.get("main.py")).toEqual(["mymodule.py"])
    } finally {
      fixture.cleanup()
    }
  })

  test("maps Go module imports to every .go file in the named package directory", () => {
    const fixture = makeRepo({
      "go.mod": "module example.com/mymod\n\ngo 1.22\n",
      "main.go": 'package main\n\nimport (\n\t"fmt"\n\t"example.com/mymod/pkg"\n)\n',
      "pkg/a.go": "package pkg\n",
      "pkg/b.go": "package pkg\n",
      "other/c.go": "package other\n",
      "fmt/a.go": "package fmt\n",
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "main.go", language: "go", bytes: 60 },
        { path: "pkg/a.go", language: "go", bytes: 13 },
        { path: "pkg/b.go", language: "go", bytes: 13 },
        { path: "other/c.go", language: "go", bytes: 15 },
        { path: "fmt/a.go", language: "go", bytes: 12 },
      ])
      // The stdlib "fmt" names no repo directory; the module package expands to all its files.
      expect(graph.get("main.go")).toEqual(["pkg/a.go", "pkg/b.go"])
    } finally {
      fixture.cleanup()
    }
  })

  test("does not read a go.mod that symlinks outside the repository root", () => {
    const outside = makeDir({ "go.mod": "module secretmod\n" })
    const fixture = makeDir({
      "main.go": 'package main\nimport "secretmod/pkg"\n',
      "pkg/a.go": "package pkg\n",
    })
    try {
      // A tracked go.mod can be a symlink to a host file: its module line is not repo content.
      symlinkSync(join(outside.root, "go.mod"), join(fixture.root, "go.mod"))
      const graph = buildImportGraph(fixture.root, [
        { path: "main.go", language: "go", bytes: 37 },
        { path: "pkg/a.go", language: "go", bytes: 13 },
      ])
      // With the host module read, "secretmod/pkg" would expand to pkg/a.go.
      expect(graph.get("main.go")).toEqual([])
    } finally {
      fixture.cleanup()
      outside.cleanup()
    }
  })

  test("maps Rust use paths to their module files, ignoring external crates", () => {
    const fixture = makeRepo({
      "src/lib.rs": "pub mod network;\npub mod storage;\n",
      "src/network/mod.rs": "use crate::storage::config;\nuse super::storage;\n",
      "src/network/packet.rs": "use crate::storage::config;\nuse std::fmt;\n",
      "src/storage.rs": "pub mod config;\n",
      "src/storage/config.rs": "pub struct Config;\n",
    })
    try {
      const graph = buildImportGraph(fixture.root, [
        { path: "src/lib.rs", language: "rust", bytes: 40 },
        { path: "src/network/mod.rs", language: "rust", bytes: 45 },
        { path: "src/network/packet.rs", language: "rust", bytes: 40 },
        { path: "src/storage.rs", language: "rust", bytes: 18 },
        { path: "src/storage/config.rs", language: "rust", bytes: 20 },
      ])
      expect(graph.get("src/network/mod.rs")).toEqual(["src/storage.rs", "src/storage/config.rs"])
      expect(graph.get("src/network/packet.rs")).toEqual(["src/storage/config.rs"])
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

  test("a supported file whose symlink escapes the root gets an explicit empty entry", () => {
    const outside = makeDir({ "secret.ts": "import { x } from './x'\n" })
    const fixture = makeDir({})
    try {
      symlinkSync(join(outside.root, "secret.ts"), join(fixture.root, "leak.ts"))
      const graph = buildImportGraph(fixture.root, [{ path: "leak.ts", language: "typescript", bytes: 10 }])
      expect(graph.has("leak.ts")).toBe(true)
      expect(graph.get("leak.ts")).toEqual([])
    } finally {
      fixture.cleanup()
      outside.cleanup()
    }
  })

  test("a supported symlink to an in-root sensitive file gets an explicit empty entry", () => {
    const fixture = makeDir({ ".env": 'import { alpha } from "./alpha"\n', "alpha.ts": "export const alpha = 1\n" })
    try {
      symlinkSync(".env", join(fixture.root, "alias.ts"))
      const graph = buildImportGraph(fixture.root, [
        { path: "alias.ts", language: "typescript", bytes: 10 },
        { path: "alpha.ts", language: "typescript", bytes: 10 },
      ])
      expect(graph.get("alias.ts")).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })
})

describe("tsconfig paths", () => {
  test("keeps comma-close shapes inside alias strings when dropping trailing commas", () => {
    const fixture = makeDir({
      "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@weird/*": ["src,}/weird/*"], "@bracket/*": ["src, ]/bracket/*"] } } }',
    })
    try {
      const aliases = loadTsconfigAliases(fixture.root)
      expect(aliasCandidateBases("@weird/x", aliases)).toEqual(["src,}/weird/x"])
      expect(aliasCandidateBases("@bracket/x", aliases)).toEqual(["src, ]/bracket/x"])
    } finally {
      fixture.cleanup()
    }
  })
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

  test("follows chained relative extends, child paths replacing base paths", () => {
    const fixture = makeDir({
      "tsconfig.root.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@old/*": ["legacy/*"] } } }',
      "configs/base.json": '{ "extends": "../tsconfig.root", "compilerOptions": { "paths": { "@app/*": ["src/app/*"] } } }',
      "tsconfig.json": '{ "extends": "./configs/base.json" }',
    })
    try {
      const aliases = loadTsconfigAliases(fixture.root)
      expect(aliasCandidateBases("@app/feature", aliases)).toEqual(["src/app/feature"])
      expect(aliasCandidateBases("@old/feature", aliases)).toEqual([])
    } finally {
      fixture.cleanup()
    }
  })

  test("resolves package extends from node_modules, baseUrl relative to its declaring file", () => {
    const fixture = makeDir({
      "node_modules/@cfg/base/tsconfig.json":
        '{ "compilerOptions": { "baseUrl": "../../..", "paths": { "@lib/*": ["src/lib/*"] } } }',
      "tsconfig.json": '{ "extends": "@cfg/base/tsconfig.json" }',
    })
    try {
      const aliases = loadTsconfigAliases(fixture.root)
      expect(aliasCandidateBases("@lib/util", aliases)).toEqual(["src/lib/util"])
    } finally {
      fixture.cleanup()
    }
  })

  test("ignores an extends target that resolves outside the repository root", () => {
    const outside = makeDir({ "base.json": '{ "compilerOptions": { "paths": { "@leak/*": ["src/*"] } } }' })
    const fixture = makeDir({})
    try {
      // Absolute and ../ extends are legal for tsc, but reading host files is not repo content.
      writeFileSync(join(fixture.root, "tsconfig.json"), `{ "extends": ${JSON.stringify(join(outside.root, "base.json"))} }`)
      expect(loadTsconfigAliases(fixture.root)).toEqual([])
    } finally {
      fixture.cleanup()
      outside.cleanup()
    }
  })

  test("does not read a tsconfig.json that symlinks outside the repository root", () => {
    const outside = makeDir({ "tsconfig.json": '{ "compilerOptions": { "paths": { "@leak/*": ["src/*"] } } }' })
    const fixture = makeDir({})
    try {
      symlinkSync(join(outside.root, "tsconfig.json"), join(fixture.root, "tsconfig.json"))
      expect(loadTsconfigAliases(fixture.root)).toEqual([])
    } finally {
      fixture.cleanup()
      outside.cleanup()
    }
  })

  test("skips missing extends entries and closes extends cycles", () => {
    const fixture = makeDir({
      "base.json": '{ "extends": "./tsconfig.json", "compilerOptions": { "paths": { "@x/*": ["x/*"] } } }',
      "tsconfig.json": '{ "extends": ["./missing.json", "./base.json"] }',
    })
    try {
      const aliases = loadTsconfigAliases(fixture.root)
      expect(aliasCandidateBases("@x/thing", aliases)).toEqual(["x/thing"])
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
