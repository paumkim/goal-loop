import { afterEach, describe, expect, test } from "bun:test"
import { chmodSync } from "node:fs"
import { normalizeConditionText } from "../../src/core/ui/format.ts"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import {
  FAILURE_SIGNATURE_REPEAT_THRESHOLD,
  STRATEGY_ROTATION,
  buildRepeatedFailureDiagnosticArtifact,
  detectRepeatedFailureSignature,
  failingChecksOf,
  failureEscalationReason,
  failureSignatureOf,
  persistFailureDiagnosticArtifact,
  recognizeNoProgress,
  strategyForRepeat,
  summarizeFailureSignature,
} from "../../src/core/judging/failure-signature.ts"

describe("normalizeConditionText", () => {
  test("matches the canonical fold byte-for-byte, including no-op collapse removal", () => {
    // Independent implementation of the documented fold as it existed in both call sites: the extra
    // whitespace collapse is retained here to prove removing it changed no output.
    const oracle = (value: string) =>
      value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ")
    const cases = [
      "",
      "   ",
      "Iteration 3: ship the thing — verify /check 3! (v2)",
      "a\tb\nc",
      "Café — 日本語 🚀",
      "a  b   c",
      "\u00a0x\u00a0",
      "—",
    ]
    for (const value of cases) expect(normalizeConditionText(value)).toBe(oracle(value))
  })
})

const notMet = (reason: string, extra: Record<string, unknown> = {}) => ({
  verdict: "not_met" as const,
  reason,
  ...extra,
})

describe("failureSignatureOf", () => {
  test("a bounded signature never ends on half a surrogate pair", () => {
    const sig = failureSignatureOf({ verdict: "not_met", reason: "x".repeat(499) + "\u{1F600}tail" })
    expect(sig?.key).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  test("returns undefined for non-not_met verdicts", () => {
    expect(failureSignatureOf({ verdict: "met", reason: "ok" })).toBeUndefined()
    expect(failureSignatureOf({ verdict: "impossible", reason: "no" })).toBeUndefined()
  })

  test("uses normalized reason when no verification failure dominates", () => {
    const a = failureSignatureOf(notMet("Missing  test  output!!"))
    const b = failureSignatureOf(notMet("missing test output"))
    expect(a?.kind).toBe("reason")
    expect(a?.key).toBe(b?.key)
  })

  test("distinguishes different reason signatures", () => {
    const a = failureSignatureOf(notMet("missing typecheck evidence"))
    const b = failureSignatureOf(notMet("missing commit evidence"))
    expect(a?.key).not.toBe(b?.key)
  })

  test("uses verification matrix signature for failing checks", () => {
    const sig = failureSignatureOf(
      notMet("verification failed", {
        verification: {
          profile: "default",
          broadGoal: false,
          pass: false,
          checks: [
            { id: "typecheck", type: "typecheck", command: "bunx tsc --noEmit", required: true, scoped: true, pass: false, code: 1, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 10 },
          ],
          missing: ["typecheck"],
        },
      }),
    )
    expect(sig?.kind).toBe("verification")
    expect(sig?.key).toContain("verify:")
    expect(sig?.key).toContain("typecheck")
  })

  test("unscoped required check fails both the signature and diagnostic paths", () => {
    const info = notMet("verification failed", {
      verification: {
        profile: "default",
        broadGoal: true,
        pass: false,
        checks: [
          { id: "lint", type: "lint", command: "bun run lint", required: true, scoped: false, pass: true, code: 0, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 5 },
        ],
        missing: [],
        coverageReasons: ["broad goal requires scoped lint evidence"],
      },
    })
    const sig = failureSignatureOf(info)
    expect(sig?.kind).toBe("verification")
    expect(sig?.key).toContain("lint")
    expect(failingChecksOf(info).find((c) => c.id === "lint")).toMatchObject({ unscoped: true, pass: true })
  })

  test("same verification failure yields same signature", () => {
    const make = () =>
      failureSignatureOf(
        notMet("gate failed", {
          verification: {
            profile: "default",
            broadGoal: false,
            pass: false,
            checks: [
              { id: "build", type: "build", command: "bun run build", required: true, scoped: true, pass: false, code: 2, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 10 },
            ],
            missing: ["build"],
          },
        }),
      )
    const sig = make()
    expect(sig?.kind).toBe("verification")
    // Pin the signature bytes, not just two identical calls: the check id/type/exit code/scoping and
    // the missing list must all be encoded, or escalation could silently stop recognizing this failure.
    expect(sig?.key).toBe("verify:build|build|2|f|r|s|x#missing:build#coverage:")
  })

  test("different failing verification checks yield different signatures", () => {
    const a = failureSignatureOf(
      notMet("failed", {
        verification: {
          profile: "default",
          broadGoal: false,
          pass: false,
          checks: [{ id: "build", type: "build", command: "bun run build", required: true, scoped: true, pass: false, code: 2, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 1 }],
          missing: ["build"],
        },
      }),
    )
    const b = failureSignatureOf(
      notMet("failed", {
        verification: {
          profile: "default",
          broadGoal: false,
          pass: false,
          checks: [{ id: "tests", type: "tests", command: "bun test", required: true, scoped: true, pass: false, code: 1, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 1 }],
          missing: ["tests"],
        },
      }),
    )
    expect(a?.key).not.toBe(b?.key)
  })

  test("legacy verify failure produces verification signature", () => {
    const sig = failureSignatureOf(notMet("verify failed", { verify: { command: "bun run check", code: 1 } }))
    expect(sig?.kind).toBe("verification")
    expect(sig?.key).toContain("legacy:")
  })
})

describe("detectRepeatedFailureSignature", () => {
  test("returns undefined below threshold", () => {
    const history = [notMet("same gap"), notMet("same gap")]
    const detected = detectRepeatedFailureSignature(history.slice(0, -1), history[1]!, 3)
    expect(detected).toBeUndefined()
  })

  test("detects threshold consecutive same reason signatures", () => {
    const history = [notMet("same gap"), notMet("same gap"), notMet("same gap")]
    const detected = detectRepeatedFailureSignature(history.slice(0, -1), history[2]!, 3)
    expect(detected).toBeDefined()
    expect(detected!.count).toBe(3)
    expect(detected!.kind).toBe("reason")
  })

  test("uses default threshold", () => {
    const entries = Array.from({ length: FAILURE_SIGNATURE_REPEAT_THRESHOLD }, () => notMet("unchanged missing evidence"))
    const detected = detectRepeatedFailureSignature(entries.slice(0, -1), entries.at(-1)!)
    expect(detected).toBeDefined()
    expect(detected!.count).toBe(FAILURE_SIGNATURE_REPEAT_THRESHOLD)
  })

  test("breaks on different signature", () => {
    const history = [notMet("gap A"), notMet("gap A"), notMet("gap B"), notMet("gap B"), notMet("gap B")]
    const detected = detectRepeatedFailureSignature(history.slice(0, -1), history[4]!, 3)
    expect(detected).toBeDefined()
    expect(detected!.count).toBe(3)
  })

  test("breaks on met verdict in history", () => {
    const history = [
      notMet("same gap"),
      { verdict: "met" as const, reason: "ok" },
      notMet("same gap"),
      notMet("same gap"),
    ]
    const detected = detectRepeatedFailureSignature(history.slice(0, -1), notMet("same gap"), 3)
    expect(detected).toBeUndefined()
  })

  test("detects repeated verification gate failures", () => {
    const mk = () =>
      notMet("verification failed", {
        verification: {
          profile: "default",
          broadGoal: false,
          pass: false,
          checks: [{ id: "tests", type: "tests", command: "bun test", required: true, scoped: true, pass: false, code: 1, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 5 }],
          missing: ["tests"],
        },
      })
    const history = [mk(), mk(), mk()]
    const detected = detectRepeatedFailureSignature(history.slice(0, -1), history[2]!, 3)
    expect(detected).toBeDefined()
    expect(detected!.kind).toBe("verification")
    expect(detected!.count).toBe(3)
  })
})

describe("the bounded reason-normalization memo", () => {
  test("cold and warm failure signatures equal an uncached oracle", () => {
    // Independent reimplementation of the original fold — no cache.
    const oracle = (text: string) =>
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ")
    const reasons = [
      "MISSING verifier output (30s) — see the 4-part prompt",
      "missing   verifier  output  (30s)",
      "Evaluator request was stripped by the goal grammar",
      "İstanbul 魚🐟 — repeated 12 hrs later",
      "   ",
      "x".repeat(300),
    ]
    for (const reason of reasons) {
      // Two passes per reason: the second hits the memo for both the reason and its normalized form.
      for (let pass = 0; pass < 2; pass++) {
        const sig = failureSignatureOf(notMet(reason))
        expect(sig?.kind).toBe("reason")
        expect(sig?.key.startsWith("reason:")).toBe(true)
        // The signature's normalized reason must equal the oracle's fold (clamped as in the source).
        const norm = oracle(reason)
        expect(sig?.key.includes(norm.slice(0, 200))).toBe(true)
      }
    }
    // A history of repeated reasons still detects the same repeated-signature count cold and warm.
    const history = Array.from({ length: 6 }, () => notMet("MISSING verifier output (30s)"))
    for (let pass = 0; pass < 2; pass++) {
      expect(detectRepeatedFailureSignature(history, notMet("MISSING verifier output (30s)"))?.count).toBe(7)
    }
  })
})

describe("failure escalation helpers", () => {
  test("summarizes verification failures", () => {
    const summary = summarizeFailureSignature(
      notMet("failed", {
        verification: {
          profile: "default",
          broadGoal: false,
          pass: false,
          checks: [{ id: "typecheck", type: "typecheck", label: "Typecheck", command: "bunx tsc --noEmit", required: true, scoped: true, pass: false, code: 1, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 1 }],
          missing: ["typecheck"],
        },
      }),
      "verification",
    )
    expect(summary.toLowerCase()).toContain("typecheck")
  })

  test("builds escalation reason with required guidance", () => {
    const reason = failureEscalationReason({ signature: "x", count: 3, kind: "reason", summary: "repeated not_met gap: missing tests" })
    expect(reason).toContain("Repeated failure signature detected")
    expect(reason).toContain("3 consecutive")
    expect(reason).toContain("rotate strategy")
    expect(reason).toContain("diagnostic artifact")
    expect(reason).toContain("instead of re-arming the same approach")
  })

  test("strategyForRepeat rotates by streak length against an independent index oracle", () => {
    // Independent oracle: the rotation starts at the threshold and advances one slot per extra repeat, cycling.
    const expectedIndex = (count: number) => (count - FAILURE_SIGNATURE_REPEAT_THRESHOLD) % STRATEGY_ROTATION.length
    const detectedFor = (count: number, kind: "reason" | "verification") => {
      const entries = Array.from({ length: count }, () =>
        kind === "reason"
          ? notMet("same gap")
          : notMet("verify failed", { verify: { command: "bun run check", code: 1 } }),
      )
      return detectRepeatedFailureSignature(entries.slice(0, -1), entries.at(-1)!, FAILURE_SIGNATURE_REPEAT_THRESHOLD)!
    }
    const strategies = new Set<string>()
    for (let count = FAILURE_SIGNATURE_REPEAT_THRESHOLD; count < FAILURE_SIGNATURE_REPEAT_THRESHOLD + 2 * STRATEGY_ROTATION.length; count++) {
      const outcome = strategyForRepeat(detectedFor(count, "reason"))
      expect(outcome.index).toBe(expectedIndex(count))
      expect(outcome.strategy).toBe(STRATEGY_ROTATION[expectedIndex(count)]!)
      expect(outcome.strategy.trim()).toBe(outcome.strategy) // the steer is one clean line, not padded
      strategies.add(outcome.strategy)
    }
    // A full cycle offers distinct approaches, then repeats — never the same steer twice in a row.
    expect(strategies.size).toBe(STRATEGY_ROTATION.length)
    for (let count = FAILURE_SIGNATURE_REPEAT_THRESHOLD; count < FAILURE_SIGNATURE_REPEAT_THRESHOLD + STRATEGY_ROTATION.length; count++) {
      expect(strategyForRepeat(detectedFor(count, "reason")).strategy).not.toBe(strategyForRepeat(detectedFor(count + 1, "reason")).strategy)
    }
    // Rotation is universal: a verification signature and a reason signature at the same count get the same strategy.
    expect(strategyForRepeat(detectedFor(5, "verification")).strategy).toBe(strategyForRepeat(detectedFor(5, "reason")).strategy)
  })
})

describe("repeated failure diagnostic artifacts", () => {
  const dirs: string[] = []
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  test("failingChecksOf extracts matrix failures and missing/unscoped checks", () => {
    const checks = failingChecksOf(
      notMet("verification failed", {
        verification: {
          profile: "broad",
          broadGoal: true,
          pass: false,
          checks: [
            { id: "typecheck", type: "typecheck", label: "Typecheck", command: "bunx tsc --noEmit", required: true, scoped: true, pass: false, code: 2, timedOut: false, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 10, tail: "TS2322" },
            { id: "tests", type: "tests", label: "Tests", command: "bun test", required: true, scoped: false, pass: true, code: 0, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 20 },
            { id: "lint", type: "lint", label: "Lint", command: "bun run lint", required: true, scoped: true, pass: true, code: 0, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 5 },
          ],
          missing: ["tests"],
          coverageReasons: ["broad goal requires scoped tests evidence"],
        },
      }),
    )
    expect(checks).toHaveLength(2)
    expect(checks.find((c) => c.id === "typecheck")).toMatchObject({ pass: false, code: 2, command: "bunx tsc --noEmit", tail: "TS2322" })
    expect(checks.find((c) => c.id === "tests")).toMatchObject({ missing: true, unscoped: true, pass: true })
  })

  test("failingChecksOf extracts legacy verify command failures", () => {
    const checks = failingChecksOf(notMet("verify failed", { verify: { command: "bun run check", code: 1, tail: "boom" } }))
    expect(checks).toEqual([{ id: "verify-command", type: "legacy", command: "bun run check", code: 1, tail: "boom", pass: false, required: true, scoped: true, source: "legacy", evidenceMode: "command", runState: "executed" }])
  })

  test("buildRepeatedFailureDiagnosticArtifact captures signature, count, reason, failing checks, and context", () => {
    const info = notMet("same gap", {
      verification: {
        profile: "default",
        broadGoal: false,
        pass: false,
        checks: [{ id: "tests", type: "tests", label: "Tests", command: "bun test", required: true, scoped: true, pass: false, code: 1, source: "configured", evidenceMode: "command", runState: "executed", durationMs: 3 }],
        missing: ["tests"],
      },
    })
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    const artifact = buildRepeatedFailureDiagnosticArtifact({
      detected,
      escalationReason: failureEscalationReason(detected),
      info,
      atMs: 1_700_000_000_000,
      turn: 4,
      sessionID: "ses_1",
      goalID: "goal_1",
      condition: "fix tests",
      directory: "/tmp/project",
    })
    expect(artifact.signature).toBe(detected.signature)
    expect(artifact.count).toBe(3)
    expect(artifact.reason).toContain("rotate strategy")
    expect(artifact.failingChecks).toHaveLength(1)
    expect(artifact.failingChecks[0]).toMatchObject({ id: "tests", pass: false, code: 1 })
    expect(artifact.kind).toBe("verification")
    expect(artifact.summary.toLowerCase()).toContain("tests")
    expect(artifact.verdictReason).toBe("same gap")
    expect(artifact.at).toBe("2023-11-14T22:13:20.000Z")
    expect(artifact.turn).toBe(4)
    expect(artifact.sessionID).toBe("ses_1")
    expect(artifact.goalID).toBe("goal_1")
    expect(artifact.condition).toBe("fix tests")
    expect(artifact.verificationMissing).toEqual(["tests"])
  })

  test("buildRepeatedFailureDiagnosticArtifact omits a non-finite turn instead of serializing null", () => {
    const info = notMet("same gap")
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    for (const turn of [NaN, Infinity, -Infinity]) {
      const artifact = buildRepeatedFailureDiagnosticArtifact({ detected, escalationReason: "r", info, atMs: 1_700_000_000_000, turn })
      expect(artifact.turn).toBeUndefined()
      expect(JSON.stringify(artifact)).not.toContain('"turn":null')
    }
  })

  test("persistFailureDiagnosticArtifact writes JSON under .goal-loop/diagnostics/", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-diag-"))
    dirs.push(dir)
    const info = notMet("same missing evidence")
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    const file = persistFailureDiagnosticArtifact({
      directory: dir,
      detected,
      escalationReason: failureEscalationReason(detected),
      info,
      atMs: 1_700_000_000_000,
      turn: 5,
      sessionID: "ses_diag",
      goalID: "goal_diag",
      condition: "fix it",
    })
    expect(file).toBeDefined()
    expect(file!).toContain(".goal-loop/diagnostics/")
    const files = await readdir(join(dir, ".goal-loop", "diagnostics"))
    expect(files.length).toBe(1)
    expect(files[0]).toContain("ses_diag")
    expect(files[0]).toContain("-repeated-failure.json")
    const saved = JSON.parse(await readFile(file!, "utf8"))
    expect(saved.signature).toBe(detected.signature)
    expect(saved.count).toBe(3)
    expect(saved.reason).toContain("diagnostic artifact")
    expect(Array.isArray(saved.failingChecks)).toBe(true)
    expect(saved.verdictReason).toBe("same missing evidence")
  })

  test("a stuck streak overwrites one artifact per (session, signature) instead of one file per turn", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-diag-bound-"))
    dirs.push(dir)
    const diagDir = join(dir, ".goal-loop", "diagnostics")
    const write = (reason: string, count: number, turn: number, atMs: number) => {
      const info = notMet(reason)
      return persistFailureDiagnosticArtifact({
        directory: dir,
        detected: { signature: `reason:${reason}`, count, kind: "reason", summary: `repeated not_met gap: ${reason}` },
        escalationReason: failureEscalationReason({ signature: `reason:${reason}`, count, kind: "reason", summary: `repeated not_met gap: ${reason}` }),
        info,
        atMs,
        turn,
        sessionID: "ses_bound",
        goalID: "goal_bound",
        condition: "fix it",
      })!
    }
    // Independent oracle: 12 escalations of one signature and 3 of another must leave exactly 2 files,
    // not 15. Each write carries the latest count/turn/at in the one surviving artifact.
    const first = write("same gap", 3, 3, 1_700_000_000_000)
    for (let turn = 4; turn <= 14; turn++) write("same gap", turn, turn, 1_700_000_000_000 + turn * 1000)
    const other = write("different gap", 3, 5, 1_700_000_000_000)
    const files = await readdir(diagDir)
    expect(files.length).toBe(2)
    expect(files).toContain(first.split("/").at(-1)!)
    expect(files).toContain(other.split("/").at(-1)!)
    expect(first).not.toBe(other)
    const saved = JSON.parse(await readFile(first, "utf8"))
    expect(saved.count).toBe(14)
    expect(saved.turn).toBe(14)
    expect(saved.signature).toBe("reason:same gap")
    // Repeating the same session/signature returns the same path — the steer cites a stable artifact.
    expect(write("same gap", 15, 15, 1_700_000_000_000)).toBe(first)
    expect(await readdir(diagDir)).toHaveLength(2)
  })

  test("a failed diagnostic artifact write is reported through onError and still returns undefined", async () => {
    // A regular file where the project directory belongs makes the diagnostics mkdir fail (ENOTDIR):
    // the escalation evidence is lost, so the failure must surface instead of folding silently to
    // undefined while the caller points the user at an artifact that was never written.
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-diag-fail-"))
    dirs.push(dir)
    const fileAsDirectory = join(dir, "not-a-directory")
    await writeFile(fileAsDirectory, "x")
    const info = notMet("same missing evidence")
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    const reported: unknown[] = []
    const persisted = persistFailureDiagnosticArtifact({
      directory: fileAsDirectory,
      detected,
      escalationReason: failureEscalationReason(detected),
      info,
      sessionID: "ses_diag_fail",
      onError: (error) => {
        reported.push(error)
      },
    })
    expect(persisted).toBeUndefined()
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("ENOTDIR")
  })

  test("a throwing onError hook does not break a failed diagnostic artifact write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-diag-hook-"))
    dirs.push(dir)
    const fileAsDirectory = join(dir, "not-a-directory")
    await writeFile(fileAsDirectory, "x")
    const info = notMet("same missing evidence")
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    expect(
      persistFailureDiagnosticArtifact({
        directory: fileAsDirectory,
        detected,
        escalationReason: failureEscalationReason(detected),
        info,
        sessionID: "ses_diag_hook",
        onError: () => {
          throw new Error("hook failed")
        },
      }),
    ).toBeUndefined()
  })

  test("a vanished diagnostics directory is recreated on the next artifact write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-diag-retry-"))
    dirs.push(dir)
    const info = notMet("same missing evidence")
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    const persist = (turn: number) =>
      persistFailureDiagnosticArtifact({
        directory: dir,
        detected,
        escalationReason: failureEscalationReason(detected),
        info,
        atMs: 1_700_000_000_000 + turn,
        turn,
        sessionID: "ses_retry",
        goalID: "goal_retry",
        condition: "fix it",
      })
    const first = persist(1)
    expect(first).toBeDefined()
    await rm(join(dir, ".goal-loop"), { recursive: true, force: true })
    // The ensured directory is gone: the one retry must recreate it and overwrite the stable artifact.
    const second = persist(2)
    expect(second).toBe(first)
    expect(JSON.parse(await readFile(second!, "utf8")).turn).toBe(2)
  })

  test("a retry that cannot recreate the diagnostics directory surfaces through onError", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-diag-retry-fail-"))
    dirs.push(dir)
    const info = notMet("same missing evidence")
    const detected = detectRepeatedFailureSignature([info, info], info, 3)!
    const reported: unknown[] = []
    const persist = () =>
      persistFailureDiagnosticArtifact({
        directory: dir,
        detected,
        escalationReason: failureEscalationReason(detected),
        info,
        sessionID: "ses_retry_fail",
        onError: (error) => void reported.push(error),
      })
    persist() // ensures the directory
    await rm(join(dir, ".goal-loop"), { recursive: true, force: true })
    chmodSync(dir, 0o500) // the retry's mkdir now fails
    try {
      expect(persist()).toBeUndefined()
    } finally {
      chmodSync(dir, 0o700)
    }
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("EACCES")
  })

  test("writes nothing in a protected root (home)", async () => {
    const home = await mkdtemp(join(tmpdir(), "goal-loop-diag-home-"))
    dirs.push(home)
    const savedHome = process.env.HOME
    const savedOverride = process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    process.env.HOME = home
    delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
    try {
      const info = notMet("same missing evidence")
      const detected = detectRepeatedFailureSignature([info, info], info, 3)!
      expect(
        persistFailureDiagnosticArtifact({
          directory: home,
          detected,
          escalationReason: failureEscalationReason(detected),
          info,
          sessionID: "ses_home",
        }),
      ).toBeUndefined()
      await expect(readdir(join(home, ".goal-loop"))).rejects.toThrow()
    } finally {
      process.env.HOME = savedHome
      if (savedOverride === undefined) delete process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT
      else process.env.GOAL_LOOP_ALLOW_PROTECTED_ROOT = savedOverride
    }
  })
})

describe("recognizeNoProgress (universal stuck detection)", () => {
  const base = { tools: 1, retries: 0, stall: 0 }

  test("alternating failure signatures are still recognized as stuck (diverse_failure)", () => {
    // Independent oracle: three not_met turns with different reasons used to evade escalation entirely.
    const history = [notMet("missing tests"), notMet("missing commit"), notMet("missing merge")]
    const got = recognizeNoProgress({ info: notMet("missing type"), history, ...base })
    expect(got).toBeDefined()
    expect(got!.signals).toContain("diverse_failure")
    expect(got!.signals).not.toContain("repeated_signature")
    expect(got!.count).toBe(4)
    expect(got!.summary).toContain("4 not_met turns")
    expect(got!.summary).toContain("diverse_failure")
  })

  test("one recurring signature reports both repeated and diverse signals", () => {
    const history = [notMet("same gap"), notMet("same gap")]
    const got = recognizeNoProgress({ info: notMet("same gap"), history, ...base })!
    expect([...got.signals].sort()).toEqual(["diverse_failure", "repeated_signature"])
    expect(got.count).toBe(3)
    expect(got.kind).toBe("reason")
  })

  test("zero-tool reporting turns are recognized even below the failure threshold", () => {
    const history = [notMet("gap one", { toolCalls: 0 })]
    const active = recognizeNoProgress({ info: notMet("gap two"), history, ...base, tools: 0 })!
    expect(active.signals).toContain("zero_tool_turn")
    expect(active.count).toBe(2)
    const working = recognizeNoProgress({ info: notMet("gap two"), history, ...base, tools: 2 })
    expect(working).toBeUndefined()
  })

  test("retry and stall signals are recognized from scalar state", () => {
    const info = notMet("gap")
    expect(recognizeNoProgress({ info, history: [], ...base, retries: 3 })!.signals).toEqual(["retry_streak"])
    expect(recognizeNoProgress({ info, history: [], ...base, stall: 4 })!.signals).toEqual(["stall"])
    // The count is the max across signals — an independent oracle for mixed state.
    const mixed = recognizeNoProgress({ info, history: [], ...base, retries: 2, stall: 5 })!
    expect(mixed.signals).toEqual(["stall"])
    expect(mixed.count).toBe(5)
  })

  test("a met verdict and sub-threshold state are not stuck", () => {
    expect(recognizeNoProgress({ info: { verdict: "met", reason: "done" }, history: [], ...base })).toBeUndefined()
    expect(recognizeNoProgress({ info: notMet("gap"), history: [notMet("gap")], ...base })).toBeUndefined()
  })

  test("recognition is universal across signature kinds", () => {
    const verification = {
      verdict: "not_met" as const,
      reason: "gate failed",
      verify: { command: "bun run check", code: 1 },
    }
    const got = recognizeNoProgress({ info: verification, history: [verification, verification], ...base })!
    expect(got.kind).toBe("verification")
    expect(got.signals).toContain("repeated_signature")
    expect(got.summary).toContain("verification")
  })
})
