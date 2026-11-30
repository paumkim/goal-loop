import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  classifyTodoCandidates,
  collectTrackedTextFiles,
  dedupeCandidates,
  triageTrackedFiles,
  type ScannedTextFile,
} from "../../src/core/telemetry/todo-candidates.ts"

const file = (path: string, text: string): ScannedTextFile => ({ path, text })

describe("classifyTodoCandidates", () => {
  test("counts raw marker matches before filtering but only emits actionable candidates", () => {
    const files = [
      file("src/runtime/worker.ts", [
        "export const start = () => {",
        "  // TODO: add retry logging for transient failures",
        "  // FIXME: narrow the timeout before release",
        "  const ticket = \".XXXXXX\"",
        "  // HACK: later",
        "}",
      ].join("\n")),
      file("SPEC.md", "// TODO: this is an append-only workstream label, not debt (XXXV, XXX)"),
      file("docs/changelog.html", "<!-- TODO: historical entry XXXVIII -->"),
      file("bun.lock", '"pkg": "sha512-XXXabcDEF+/=abcdefghijklmnopqrstuvwxyz"'),
      file("docs/audits/todo-audit.md", "TODO/FIXME/HACK/XXX are the four markers this task triages."),
    ]
    const result = classifyTodoCandidates(files)

    // Ten raw word-boundary markers across every supplied file: the "before" count precedes the
    // path exclusion (3 in src, 2 in SPEC, 1 in the changelog, 4 in the excluded audit definition).
    expect(result.beforeCount).toBe(10)
    expect(result.afterCount).toBe(2)
    expect(result.candidates.map((candidate) => candidate.marker)).toEqual(["TODO", "FIXME"])
    expect(result.candidates[0]).toMatchObject({
      id: "todo-src-runtime-worker-ts-2",
      path: "src/runtime/worker.ts",
      line: 2,
      payload: "add retry logging for transient failures",
    })
    expect(result.rejected.some((entry) => entry.reason === "no-payload")).toBe(true)
  })

  test("rejects workstream-label lines, hashes and one-word labels", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", [
        "// XXX: historical workstream label",
        "// TODO: XXXVII",
        "// HACK: ABCDEFabcdef0123456789+/=ABCDEFabcdef0123456789+/=",
        "// FIXME: later",
      ].join("\n")),
    ])
    expect(result.candidates).toEqual([])
    expect(result.rejected.map((entry) => entry.reason).sort()).toEqual([
      "no-payload",
      "no-payload",
      "workstream-label",
      "workstream-label",
    ])
  })

  test("accepts dash-delimited payloads and stable ids across CRLF files", () => {
    const result = classifyTodoCandidates([
      file("scripts/audit.ts", "// TODO - report before and after counts\r\n"),
    ])
    expect(result.candidates).toEqual([
      {
        id: "todo-scripts-audit-ts-1",
        marker: "TODO",
        path: "scripts/audit.ts",
        line: 1,
        payload: "report before and after counts",
      },
    ])
  })

  test("ignores lowercase status literals and marker-shaped template tokens", () => {
    const result = classifyTodoCandidates([
      file("src/plugin/commands/shared.ts", 'const status = "todo"; const tmp = ".XXXXXX"'),
    ])
    expect(result.beforeCount).toBe(0)
    expect(result.candidates).toEqual([])
  })

  test("counts a marker mid-sentence as raw but never as an actionable comment", () => {
    const result = classifyTodoCandidates([
      file("src/core/notes.ts", "// the XXX token in this prose is a definition, not debt"),
    ])
    expect(result.beforeCount).toBe(1)
    expect(result.candidates).toEqual([])
  })
})

describe("dedupeCandidates", () => {
  const candidate = {
    id: "todo-src-worker-ts-12",
    marker: "TODO" as const,
    path: "src/worker.ts",
    line: 12,
    payload: "add retry logging for transient failures",
  }

  test("drops candidates whose id or payload is already reserved", () => {
    expect(dedupeCandidates([candidate], ["todo-src-worker-ts-12"])).toEqual([])
    expect(dedupeCandidates([candidate], [], ["Add retry logging for transient failures"])).toEqual([])
  })

  test("keeps distinct candidates and de-dupes repeats by payload", () => {
    const other = {
      ...candidate,
      id: "todo-src-other-ts-4",
      path: "src/other.ts",
      line: 4,
      payload: "trim the stale cache after deploy",
    }
    expect(dedupeCandidates([candidate, other])).toEqual([candidate, other])
    expect(dedupeCandidates([candidate, { ...other, payload: candidate.payload }])).toEqual([candidate])
  })

  test("an empty reservation leaves candidates untouched", () => {
    expect(dedupeCandidates([candidate], [], [])).toEqual([candidate])
  })
})

describe("collectTrackedTextFiles / triageTrackedFiles", () => {
  test("skips binary and excluded tracked paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "todo-triage-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(join(dir, "src", "worker.ts"), "// TODO: add retry logging\n")
      writeFileSync(join(dir, "SPEC.md"), "// TODO: Roman numeral XXXV\n")
      writeFileSync(join(dir, "binary.bin"), Buffer.from([0, 1, 2, 0, 3]))
      execFileSync("git", ["add", "."], { cwd: dir })

      const collected = collectTrackedTextFiles(dir)
      expect(collected.map((entry) => entry.path).sort()).toEqual(["src/worker.ts"])

      const result = triageTrackedFiles(dir)
      expect(result.beforeCount).toBe(1)
      expect(result.afterCount).toBe(1)
      expect(result.candidates[0]?.path).toBe("src/worker.ts")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
