import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ANTI_PATTERNS,
  antiPatternHits,
  collectFiles,
  duplicateLines,
  groupMeasures,
  isProseLine,
  normalizeLine,
  parseBudget,
  type SurfaceFile,
} from "../../script/gate/prompt-budget.ts"

const surface = (path: string, text: string): SurfaceFile => ({ path, group: "g", text })

describe("normalizeLine", () => {
  test("lowercases, strips punctuation and markdown, and collapses whitespace", () => {
    expect(normalizeLine("  **Run** the `check` now!  ")).toBe("run the check now")
  })
})

describe("isProseLine", () => {
  test("accepts a six-word sentence and rejects code and short lines", () => {
    expect(isProseLine("- Keep the smallest change that solves the task.")).toBe(true)
    expect(isProseLine("if (typeof part !== \"object\") return false")).toBe(false)
    expect(isProseLine("const caps = { lines: 1 }")).toBe(false)
    expect(isProseLine("too short here")).toBe(false)
  })
})

describe("duplicateLines", () => {
  test("flags a prose line shared across files but not repetition inside one file", () => {
    const line = "- Run the project checks before claiming progress."
    const files = [surface("a.md", `${line}\n${line}\n`), surface("b.md", `${line}\n`)]
    expect(duplicateLines(files)).toEqual([{ line, paths: ["a.md", "b.md"] }])
  })

  test("orders duplicate lines by code unit, not locale", () => {
    const zebra = "Zebra needs six distinct words here today"
    const apple = "apple needs six distinct words here today"
    const files = [surface("a.md", `${apple}\n${zebra}\n`), surface("b.md", `${zebra}\n${apple}\n`)]
    expect(duplicateLines(files).map((entry) => entry.line)).toEqual([zebra, apple])
  })

  test("ignores shared code lines", () => {
    const code = "if (typeof part !== \"object\" || part === null) return false"
    expect(duplicateLines([surface("a.ts", code), surface("b.ts", code)])).toEqual([])
  })
})

describe("antiPatternHits", () => {
  test("flags boosters and ritual phrases with their line numbers", () => {
    const hits = antiPatternHits([
      surface("a.md", "ok line\nIMPORTANT: double-check your work\nthink step by step"),
    ])
    expect(hits.map((hit) => [hit.line, hit.pattern])).toEqual([
      [2, "booster"],
      [2, "verification-ritual"],
      [3, "reasoning-scaffold"],
    ])
  })

  test("leaves lower-case prose alone", () => {
    expect(antiPatternHits([surface("a.md", "you must check the result and never guess")])).toEqual([])
  })

  test("every pattern is a real anti-pattern entry with a name", () => {
    expect(ANTI_PATTERNS.map((entry) => entry.name)).toContain("booster")
  })
})

describe("parseBudget", () => {
  test("accepts a complete budget object", () => {
    expect(
      parseBudget('{"groups":[{"name":"g","paths":["a"],"extensions":[".md"],"lines":10}],"maxDuplicateLines":0}'),
    ).toEqual({ groups: [{ name: "g", paths: ["a"], extensions: [".md"], lines: 10 }], maxDuplicateLines: 0 })
  })

  test("rejects malformed shapes", () => {
    for (const text of [
      "null",
      "[]",
      '{"maxDuplicateLines":0}',
      '{"groups":[],"maxDuplicateLines":0}',
      '{"groups":[{"name":"","paths":["a"],"extensions":[],"lines":1}],"maxDuplicateLines":0}',
      '{"groups":[{"name":"g","paths":[],"extensions":[],"lines":1}],"maxDuplicateLines":0}',
      '{"groups":[{"name":"g","paths":["a"],"extensions":[],"lines":-1}],"maxDuplicateLines":0}',
      '{"groups":[{"name":"g","paths":["a"],"extensions":[],"lines":1}],"maxDuplicateLines":-1}',
      '{"groups":[{"name":"g","paths":["a"],"extensions":[],"lines":1}]}',
    ]) {
      expect(() => parseBudget(text)).toThrow()
    }
  })
})

describe("collectFiles and groupMeasures", () => {
  test("walks directories by extension, includes listed files, and sums lines per group", () => {
    const root = mkdtempSync(join(tmpdir(), "prompt-budget-"))
    try {
      mkdirSync(join(root, "prompts", "nested"), { recursive: true })
      writeFileSync(join(root, "prompts", "a.ts"), "line one\nline two\n")
      writeFileSync(join(root, "prompts", "nested", "b.ts"), "line three\n")
      writeFileSync(join(root, "prompts", "skip.md"), "not a prompt\n")
      writeFileSync(join(root, "AGENTS.md"), "rules\n")
      const groups = [
        { name: "prompts", paths: ["prompts"], extensions: [".ts"], lines: 10 },
        { name: "agents", paths: ["AGENTS.md"], extensions: [".md"], lines: 10 },
      ]
      const files = collectFiles(root, groups)
      expect(files.map((file) => file.path)).toEqual(["AGENTS.md", "prompts/a.ts", "prompts/nested/b.ts"])
      expect(groupMeasures(files, groups)).toEqual([
        { name: "prompts", lines: 3, cap: 10 },
        { name: "agents", lines: 1, cap: 10 },
      ])
      expect(() => collectFiles(root, [{ name: "gone", paths: ["missing"], extensions: [], lines: 1 }])).toThrow()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("treats an empty extension list as no directory filter", () => {
    const root = mkdtempSync(join(tmpdir(), "prompt-budget-"))
    try {
      mkdirSync(join(root, "prompts"))
      writeFileSync(join(root, "prompts", "a.ts"), "line one\nline two\n")
      writeFileSync(join(root, "prompts", "b.md"), "line three\n")
      const groups = [{ name: "prompts", paths: ["prompts"], extensions: [], lines: 10 }]
      const files = collectFiles(root, groups)
      expect(files.map((file) => file.path)).toEqual(["prompts/a.ts", "prompts/b.md"])
      expect(groupMeasures(files, groups)).toEqual([{ name: "prompts", lines: 3, cap: 10 }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("orders collected files by code unit, not locale", () => {
    const root = mkdtempSync(join(tmpdir(), "prompt-budget-"))
    try {
      writeFileSync(join(root, "a.md"), "apple\n")
      writeFileSync(join(root, "Z.md"), "zebra\n")
      const files = collectFiles(root, [{ name: "docs", paths: ["a.md", "Z.md"], extensions: [".md"], lines: 10 }])
      expect(files.map((file) => file.path)).toEqual(["Z.md", "a.md"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
