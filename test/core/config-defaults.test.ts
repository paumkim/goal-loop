/**
 * Pins the option defaults documented in README.md and docs/config.html to the code.
 *
 * The goal runtime's options are retired, so the surviving direction is:
 *   1. Every key in `DEFAULTS` (src/core/foundation/config.ts) is documented in BOTH tables, with the
 *      documented default equal to the code default.
 *   2. The documented defaults that still have code behind them (learning, commit, work models)
 *      match `resolveConfig({}, {})`.
 * `resolveConfig({}, {})` evaluates against a deliberately empty env object, never process.env.
 * The reverse direction (every documented row must have code) is dropped while the docs still list
 * the retired goal/evaluator options; the docs surface owns removing those rows.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULTS, isNestedHeadless, resolveConfig } from "../../src/core/foundation/config.ts"

const ROOT = join(import.meta.dir, "..", "..")
const readme = readFileSync(join(ROOT, "README.md"), "utf8")
const configHtml = readFileSync(join(ROOT, "docs", "config.html"), "utf8")

const stripTicks = (s: string): string => s.replace(/`/g, "").trim()

/** README.md options table: `| `name` | default | meaning |` rows; skips the `| Option | Default |` header. */
const parseReadmeTable = (md: string): Map<string, string> => {
  const rows = new Map<string, string>()
  for (const line of md.split("\n")) {
    const match = line.match(/^\|\s*`?([a-z][\w.]*)`?\s*\|\s*([^|]+?)\s*\|/)
    if (match && match[1] && match[2]) rows.set(match[1], stripTicks(match[2]))
  }
  return rows
}

/** docs/config.html options table: `<tr><td><code>name</code></td><td>TYPE</td><td>default</td>…` rows. */
const parseConfigHtmlTable = (html: string): Map<string, string> => {
  const rows = new Map<string, string>()
  for (const match of html.matchAll(/<tr><td><code>([\w.]+)<\/code><\/td><td>[^<]*<\/td><td>(?:<code>)?([^<]*?)(?:<\/code>)?<\/td>/g)) {
    if (match[1] && match[2]) rows.set(match[1], stripTicks(match[2]))
  }
  return rows
}

const readmeRows = parseReadmeTable(readme)
const htmlRows = parseConfigHtmlTable(configHtml)

const resolved = resolveConfig({}, {})

/** The option name each DEFAULTS key is documented under. */
const DEFAULTS_TO_DOC_NAME: Record<keyof typeof DEFAULTS, string> = {
  learningPath: "learning.path",
  commitBranch: "commitBranch",
}

/** Code-side default per documented option name, grounded in the resolved config and DEFAULTS. */
const codeDefaultFor = (name: string): unknown => {
  switch (name) {
    case "learning.path":
      return resolved.learning.path
    case "commitBranch":
      return resolved.commit.branch
    case "requireCommit":
      return resolved.commit.enabled
    case "coordinator":
      return resolved.commit.coordinator
    case "workModels":
      return resolved.workModels
    default:
      return DEFAULTS[Object.entries(DEFAULTS_TO_DOC_NAME).find(([, doc]) => doc === name)?.[0] as keyof typeof DEFAULTS]
  }
}

/** Normalize a documented default cell to its code counterpart (docs use `unlimited`, `—`, `""`). */
const norm = (value: unknown): unknown => {
  if (value === undefined || value === null) return undefined
  if (typeof value === "number" || typeof value === "boolean") return value
  const s = String(value).trim().replace(/`/g, "").trim()
  if (Array.isArray(value) && value.length === 0) return "[]"
  if (s === "") return ""
  const numeric = Number(s.replace(/,/g, ""))
  if (!Number.isNaN(numeric) && s !== "") return numeric
  if (s === "true") return true
  if (s === "false") return false
  if (s === "unlimited") return Number.MAX_SAFE_INTEGER
  if (s === "—" || s === "session model") return undefined
  if (s === '""') return ""
  if (s === "[]") return "[]"
  return s
}

const DOC_TO_CODE_NAMES = Object.keys(
  Object.fromEntries([
    ...Object.entries(DEFAULTS_TO_DOC_NAME).map(([, doc]) => [doc, doc] as const),
    ...["requireCommit", "coordinator", "workModels"].map((name) => [name, name] as const),
  ]),
)

describe("config defaults — documented vs code", () => {
  test("every DEFAULTS key is documented in README.md and docs/config.html", () => {
    for (const [, docName] of Object.entries(DEFAULTS_TO_DOC_NAME)) {
      expect(readmeRows.has(docName), `README.md is missing DEFAULTS option ${docName}`).toBe(true)
      expect(htmlRows.has(docName), `docs/config.html is missing DEFAULTS option ${docName}`).toBe(true)
    }
  })

  test("every DEFAULTS value matches its documented default in both tables", () => {
    for (const [key, docName] of Object.entries(DEFAULTS_TO_DOC_NAME)) {
      const code = DEFAULTS[key as keyof typeof DEFAULTS]
      expect(norm(readmeRows.get(docName)), `README.md ${docName}`).toBe(norm(code))
      expect(norm(htmlRows.get(docName)), `docs/config.html ${docName}`).toBe(norm(code))
    }
  })

  test("the surviving documented options still have code and match it", () => {
    for (const name of DOC_TO_CODE_NAMES) {
      expect(readmeRows.has(name), `README.md is missing ${name}`).toBe(true)
      expect(htmlRows.has(name), `docs/config.html is missing ${name}`).toBe(true)
      expect(norm(readmeRows.get(name)), `README.md ${name}`).toBe(norm(codeDefaultFor(name)))
      expect(norm(htmlRows.get(name)), `docs/config.html ${name}`).toBe(norm(codeDefaultFor(name)))
    }
  })

  test("both tables document the same set of options", () => {
    expect([...readmeRows.keys()].sort()).toEqual([...htmlRows.keys()].sort())
  })

  test("resolveConfig({}, {}) resolves the DEFAULTS table to itself", () => {
    expect(resolved.learning.enabled).toBe(true)
    expect(resolved.learning.path).toBe(DEFAULTS.learningPath)
    expect(resolved.commit.branch).toBe(DEFAULTS.commitBranch)
    expect(resolved.commit.enabled).toBe(true)
    expect(resolved.commit.coordinator).toBe("auto")
    expect(resolved.workModels).toEqual([])
  })

  test("requireCommit documents 'true' and resolves to enabled by default", () => {
    expect(norm(readmeRows.get("requireCommit"))).toBe(true)
    expect(norm(htmlRows.get("requireCommit"))).toBe(true)
    expect(resolved.commit.enabled).toBe(true)
  })

  test("coordinator documents 'auto' and resolves to 'auto' by default", () => {
    expect(norm(readmeRows.get("coordinator"))).toBe("auto")
    expect(norm(htmlRows.get("coordinator"))).toBe("auto")
    expect(resolved.commit.coordinator).toBe("auto")
  })

  test("nested headless detection only fires for a positive depth marker", () => {
    expect(isNestedHeadless({})).toBe(false)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "0" })).toBe(false)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "00" })).toBe(false)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "1" })).toBe(true)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: " 3 " })).toBe(true)
    // Present-but-unparseable is unknown, never proved top-level: abstaining from judging is the
    // safe direction (a second judge on the owner's work is worse than a missed local verdict).
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "not-a-number" })).toBe(true)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "-1" })).toBe(true)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "1.5" })).toBe(true)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "" })).toBe(true)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: "  " })).toBe(true)
    expect(isNestedHeadless({ OPENCODE_HEADLESS_DEPTH: 1 as unknown as string })).toBe(true)
  })
})
