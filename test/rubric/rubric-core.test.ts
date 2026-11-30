/**
 * Focused behavior pins for the rubric fixes in src/core. Each case exercises the rendered or
 * returned value, not the source text, so a rewrite that keeps the behavior still passes.
 */
import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { classifyFailure } from "../../src/core/errors/index.ts"
import { buildLoopDossier } from "../../src/core/evidence/dossier.ts"
import { scanDossierArtifacts } from "../../src/core/evidence/dossier-index.ts"
import { classifyTodoCandidates, type ScannedTextFile } from "../../src/core/telemetry/todo-candidates.ts"
import { computeScopePolicy, resolveVerifyChecks } from "../../src/core/evidence/verify-matrix.ts"
import * as bootstrap from "../../src/core/foundation/bootstrap.ts"
import { appendLearningEntry, buildGoalTerminalLearningEntry } from "../../src/core/telemetry/learning-log.ts"
import { createGoalMirror } from "../../src/core/judging/mirror.ts"
import type { GoalSnapshot, UsageSnapshot, VerifyCheckEvidence } from "../../src/core/foundation/types.ts"

const now = 1_800_000_000_000
const zero: UsageSnapshot = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goal = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal-rubric",
  sessionID: "ses_rubric",
  directory: "/tmp/rubric",
  condition: "the rubric behavior holds",
  status: "active",
  setAt: now,
  startedAt: now,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [],
  elapsedMs: 0,
  evaluating: false,
  waiting: false,
  ...overrides,
})

describe("classifyFailure label fallback", () => {
  test("an empty or whitespace message is absent: fall through to type, then to unknown error", () => {
    expect(classifyFailure({ message: "   ", type: "weird_type" }).label).toBe("weird_type")
    expect(classifyFailure({ message: "" }).label).toBe("unknown error")
    expect(classifyFailure({ message: " \n\t " }).label).toBe("unknown error")
    expect(classifyFailure({ message: "real failure" }).label).toBe("real failure")
  })
})

describe("dossier verify cell denominator", () => {
  const check = (id: string, required: boolean, pass: boolean): VerifyCheckEvidence => ({
    id,
    type: "typecheck",
    command: "bunx tsc --noEmit",
    required,
    scoped: true,
    pass,
    code: pass ? 0 : 1,
  })
  const withChecks = (checks: VerifyCheckEvidence[], pass: boolean): string =>
    buildLoopDossier(
      goal({
        history: [{ turn: 1, verdict: "met", reason: "r", at: now, verification: { profile: "default", broadGoal: false, pass, checks, missing: [] } }],
      }),
      now,
    )

  test("zero required checks reads 0/0, never a misleading 0/N", () => {
    const doc = withChecks([check("optional", false, true)], true)
    expect(doc).toContain("| 0/0 pass |")
    expect(doc).not.toContain("| 0/1 pass |")
    expect(withChecks([check("optional", false, false)], false)).toContain("| 0/0 fail |")
  })

  test("with required checks the denominator is the required count", () => {
    const doc = withChecks([check("a", true, true), check("b", true, false)], false)
    expect(doc).toContain("| 1/2 fail |")
  })
})

describe("dossier index bounded hash", () => {
  test("scanning hashes the exact bytes of a file larger than one chunk", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubric-index-"))
    try {
      const name = "goal-dossier-20261116-172233.md"
      const body = "x".repeat(200_000) + "tail"
      writeFileSync(join(dir, name), body)
      const scan = scanDossierArtifacts(dir)
      expect(scan.skipped).toBe(0)
      expect(scan.entries).toHaveLength(1)
      expect(scan.entries[0]).toMatchObject({ name, kind: "dossier", bytes: Buffer.byteLength(body, "utf8") })
      expect(scan.entries[0]!.sha256).toBe(createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex"))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("todo candidate before count", () => {
  test("raw markers in excluded files count; only non-excluded paths yield candidates", () => {
    const files: ScannedTextFile[] = [
      { path: "src/a.ts", text: "// TODO: do the real work here" },
      { path: "SPEC.md", text: "// TODO: historical note FIXME: old" },
    ]
    const result = classifyTodoCandidates(files)
    expect(result.beforeCount).toBe(3)
    expect(result.candidates.map((candidate) => candidate.path)).toEqual(["src/a.ts"])
  })
})

describe("verify scope policy shape", () => {
  test("computeScopePolicy no longer carries the unused requiredTypes field", () => {
    const condition = 'improve things\nverify: type=typecheck cmd="bunx tsc --noEmit" id=tc'
    const checks = resolveVerifyChecks({ configured: [], condition }).checks
    const policy = computeScopePolicy({ condition, profile: "default", checks })
    expect(policy).not.toHaveProperty("requiredTypes")
    expect(policy).toHaveProperty("profile")
    expect(policy).toHaveProperty("broadGoal")
    expect(policy).toHaveProperty("reason")
  })
})

describe("dead bootstrap export", () => {
  test("ensureCoordinatorLayout is gone while the live scaffold remains", () => {
    const exports = bootstrap as unknown as Record<string, unknown>
    expect(exports.ensureCoordinatorLayout).toBeUndefined()
    expect(typeof exports.ensureStartupScaffold).toBe("function")
  })
})


/** Capture console.warn for the duration of `run`, always restoring the original sink. */
function warningsDuring(run: () => void): string[] {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]): void => {
    warnings.push(args.map(String).join(" "))
  }
  try {
    run()
  } finally {
    console.warn = original
  }
  return warnings
}

describe("best-effort write failures are logged", () => {
  test("appendLearningEntry reports a failed write through console.warn", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubric-learning-"))
    try {
      const blocked = join(dir, "blocked.jsonl")
      mkdirSync(blocked) // a directory at the target makes appendFileSync fail (EISDIR)
      const entry = buildGoalTerminalLearningEntry(goal({ status: "cleared" }))
      const warnings = warningsDuring(() => expect(() => appendLearningEntry(blocked, entry)).not.toThrow())
      expect(warnings.some((line) => line.includes("learning log append failed"))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("createGoalMirror reports a failed write through console.warn", () => {
    const dir = mkdtempSync(join(tmpdir(), "rubric-mirror-"))
    try {
      mkdirSync(join(dir, "ses_rubric.json")) // rename onto a directory fails
      const warnings = warningsDuring(() => expect(() => createGoalMirror(dir).write(goal())).not.toThrow())
      expect(warnings.some((line) => line.includes("goal mirror write"))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
