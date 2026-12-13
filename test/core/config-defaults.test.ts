/**
 * Pins the option defaults documented in README.md and docs/config.html to the code.
 *
 * Two directions, both required:
 *   1. Every key in `DEFAULTS` (src/core/foundation/config.ts) is documented in BOTH tables, with the documented
 *      default equal to the code default.
 *   2. Every option row parsed from BOTH tables names an option with a code default, and its documented
 *      default equals the resolved code default (`resolveConfig({}, {})`), normalized.
 * `resolveConfig({}, {})` evaluates against a deliberately empty env object, never process.env.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULTS, isNestedHeadless, resolveConfig } from "../../src/core/foundation/config.ts"
import { resolveVerifyChecks } from "../../src/core/evidence/verify-matrix.ts"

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

/** The option name each DEFAULTS key is documented under (the evaluator-nested ones are prefixed). */
const DEFAULTS_TO_DOC_NAME: Record<keyof typeof DEFAULTS, string> = {
  maxTranscriptChars: "evaluator.maxTranscriptChars",
  maxOutputTokens: "evaluator.maxOutputTokens",
  timeoutMs: "evaluator.timeoutMs",
  verifyTimeoutMs: "evaluator.verifyTimeoutMs",
  verifyProfile: "evaluator.verifyProfile",
  verifyConcurrency: "evaluator.verifyConcurrency",
  consensus: "evaluator.consensus",
  maxTurns: "maxTurns",
  stallTurns: "stallTurns",
  checkinMinutes: "checkinMinutes",
  maxIdleCheckins: "maxIdleCheckins",
  maxRetries: "maxRetries",
  updateChannel: "update.channel",
  updateMode: "update.mode",
  maxLoops: "maxLoops",
  learningPath: "learning.path",
  maxConditionChars: "maxConditionChars",
  commitBranch: "commitBranch",
}

/** Code-side default per documented option name, grounded in the resolved config and DEFAULTS. */
const codeDefaultFor = (name: string): unknown => {
  switch (name) {
    case "model":
      return resolved.evaluator.model
    case "evaluator.model":
      return resolved.evaluator.model
    // The option default is "auto" (mode resolution is asserted separately below).
    case "evaluator.mode":
      return "auto"
    case "evaluator.maxTranscriptChars":
      return resolved.evaluator.maxTranscriptChars
    case "evaluator.maxOutputTokens":
      return resolved.evaluator.maxOutputTokens
    case "evaluator.timeoutMs":
      return resolved.evaluator.timeoutMs
    case "evaluator.verifyCommand":
      return resolved.evaluator.verifyCommand
    case "evaluator.verifyTimeoutMs":
      return resolved.evaluator.verifyTimeoutMs
    case "evaluator.verifyProfile":
      return resolved.evaluator.verifyProfile
    case "evaluator.verifyConcurrency":
      return resolved.evaluator.verifyConcurrency
    case "evaluator.verifyChecks":
      return resolved.evaluator.verifyChecks
    case "evaluator.consensus":
      return resolved.evaluator.consensus
    case "systemReminder":
      return resolved.systemReminder
    case "learning.enabled":
      return resolved.learning.enabled
    case "learning.path":
      return resolved.learning.path
    case "update.channel":
      return resolved.update.channel
    case "update.mode":
      return resolved.update.mode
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

/** Normalize a documented default cell to its code counterpart (docs use `unlimited`, `—`, `session model`, `""`). */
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
    ...[
      "model",
      "evaluator.model",
      "evaluator.mode",
      "evaluator.verifyCommand",
      "evaluator.verifyProfile",
      "evaluator.verifyConcurrency",
      "evaluator.verifyChecks",
      "evaluator.consensus",
      "systemReminder",
      "learning.enabled",
      "requireCommit",
      "coordinator",
      "workModels",
    ].map((name) => [name, name] as const),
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

  test("every documented option row in README.md names an option with a code default, and matches it", () => {
    for (const [name, cell] of readmeRows) {
      expect(DOC_TO_CODE_NAMES, `README.md row ${name}`).toContain(name)
      expect(norm(cell), `README.md ${name}`).toBe(norm(codeDefaultFor(name)))
    }
  })

  test("every documented option row in docs/config.html names an option with a code default, and matches it", () => {
    for (const [name, cell] of htmlRows) {
      expect(DOC_TO_CODE_NAMES, `docs/config.html row ${name}`).toContain(name)
      expect(norm(cell), `docs/config.html ${name}`).toBe(norm(codeDefaultFor(name)))
    }
  })

  test("both tables document the same set of options", () => {
    expect([...readmeRows.keys()].sort()).toEqual([...htmlRows.keys()].sort())
  })

  test("resolveConfig({}, {}) resolves the DEFAULTS table to itself", () => {
    expect(resolved.evaluator.maxTranscriptChars).toBe(DEFAULTS.maxTranscriptChars)
    expect(resolved.evaluator.maxOutputTokens).toBe(DEFAULTS.maxOutputTokens)
    expect(resolved.evaluator.timeoutMs).toBe(DEFAULTS.timeoutMs)
    expect(resolved.evaluator.verifyTimeoutMs).toBe(DEFAULTS.verifyTimeoutMs)
    expect(resolved.evaluator.verifyProfile).toBe(DEFAULTS.verifyProfile)
    expect(resolved.evaluator.verifyConcurrency).toBe(DEFAULTS.verifyConcurrency)
    expect(resolved.evaluator.verifyChecks).toEqual([])
    expect(resolved.evaluator.consensus).toBe(DEFAULTS.consensus)
    expect(resolved.maxTurns).toBe(DEFAULTS.maxTurns)
    expect(resolved.stallTurns).toBe(DEFAULTS.stallTurns)
    expect(resolved.checkinMinutes).toBe(DEFAULTS.checkinMinutes)
    expect(resolved.maxIdleCheckins).toBe(DEFAULTS.maxIdleCheckins)
    expect(resolved.maxRetries).toBe(DEFAULTS.maxRetries)
    expect(resolved.maxConditionChars).toBe(DEFAULTS.maxConditionChars)
    expect(resolved.update.channel).toBe(DEFAULTS.updateChannel)
    expect(resolved.update.mode).toBe(DEFAULTS.updateMode)
    expect(resolved.maxLoops).toBe(DEFAULTS.maxLoops)
    expect(resolved.learning.enabled).toBe(true)
    expect(resolved.learning.path).toBe(DEFAULTS.learningPath)
    expect(resolved.commit.branch).toBe(DEFAULTS.commitBranch)
  })

  test("the documented 'unlimited' maxConditionChars is MAX_SAFE_INTEGER in code", () => {
    expect(DEFAULTS.maxConditionChars).toBe(Number.MAX_SAFE_INTEGER)
    expect(norm(readmeRows.get("maxConditionChars"))).toBe(Number.MAX_SAFE_INTEGER)
    expect(norm(htmlRows.get("maxConditionChars"))).toBe(Number.MAX_SAFE_INTEGER)
  })

  test("maxConditionChars: the floor lets 0 and small values through (documented default stays unlimited)", () => {
    expect(resolveConfig({}, {}).maxConditionChars).toBe(Number.MAX_SAFE_INTEGER)
    expect(resolveConfig({ maxConditionChars: 0 }, {}).maxConditionChars).toBe(0)
    expect(resolveConfig({ maxConditionChars: 5 }, {}).maxConditionChars).toBe(5)
  })

  test("evaluator.mode documents 'auto'; 'auto' without a model resolves to 'session'", () => {
    expect(norm(readmeRows.get("evaluator.mode"))).toBe("auto")
    expect(norm(htmlRows.get("evaluator.mode"))).toBe("auto")
    // 'auto' is the option default; with no model configured it resolves to 'session'.
    expect(resolved.evaluator.mode).toBe("session")
  })

  test("requireCommit documents 'true' and resolves to enabled by default", () => {
    expect(norm(readmeRows.get("requireCommit"))).toBe(true)
    expect(norm(htmlRows.get("requireCommit"))).toBe(true)
    expect(resolved.commit.enabled).toBe(true)
  })

  test("model and evaluator.model mocked as unset by default", () => {
    expect(resolved.evaluator.model).toBeUndefined()
    expect(norm(readmeRows.get("model"))).toBeUndefined()
    expect(norm(htmlRows.get("model"))).toBeUndefined()
    expect(norm(readmeRows.get("evaluator.model"))).toBeUndefined()
    expect(norm(htmlRows.get("evaluator.model"))).toBeUndefined()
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

  test("generated check ids skip explicit ids so both configured checks survive resolution", () => {
    const cfg = resolveConfig({
      evaluator: {
        verifyChecks: [
          { id: "custom-2", type: "custom", command: "echo first" },
          { type: "custom", command: "echo second" },
        ],
      },
    }, {})
    // The second check's generated id used to be `custom-2` (from out.length + 1), colliding with the
    // explicit id of the first. resolveVerifyChecks dedupes first-wins, so the second required check
    // was silently dropped. Generated ids must advance past every id already in use.
    expect(cfg.evaluator.verifyChecks.map((c) => c.id)).toEqual(["custom-2", "custom-3"])
    const resolved = resolveVerifyChecks({ configured: cfg.evaluator.verifyChecks, condition: "" })
    expect(resolved.checks.map((c) => [c.id, c.command])).toEqual([
      ["custom-2", "echo first"],
      ["custom-3", "echo second"],
    ])
  })

  test("duplicate explicit check ids are suffixed so both required checks survive", () => {
    const cfg = resolveConfig({
      evaluator: {
        verifyChecks: [
          { id: "same", type: "custom", command: "echo first" },
          { id: "same", type: "custom", command: "echo second" },
        ],
      },
    }, {})
    expect(cfg.evaluator.verifyChecks.map((c) => c.id)).toEqual(["same", "same-2"])
    const resolved = resolveVerifyChecks({ configured: cfg.evaluator.verifyChecks, condition: "" })
    expect(resolved.checks.map((c) => [c.id, c.command])).toEqual([
      ["same", "echo first"],
      ["same-2", "echo second"],
    ])
  })
})
