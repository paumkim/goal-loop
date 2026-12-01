import { describe, expect, test } from "bun:test"
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { SID, MemoryStorage, harness } from "./controller-harness.ts"

describe("repeated failure-signature escalation", () => {
  test("keeps the goal active and rotates strategy instead of pausing on consecutive same-signature not_met verdicts", async () => {
    const h = harness()
    await h.set("fix the failing tests")
    h.verdicts.push(
      { verdict: "not_met", reason: "same missing test evidence" },
      { verdict: "not_met", reason: "same missing test evidence" },
      { verdict: "not_met", reason: "same missing test evidence" },
    )
    await h.turn()
    await h.turn()
    await h.turn()

    const goal = h.controller.get(SID)!
    expect(goal.status).toBe("active")
    expect(goal.pauseCause).toBeUndefined()
    expect(goal.reason).toContain("same missing test evidence")
    // A continuation on every turn; the third is the proactive escalation, not a pause.
    expect(h.calls.synthetic).toHaveLength(3)
    const steer = h.calls.synthetic[2]!
    expect(steer.text).toContain("<goal-strategy-escalation")
    expect(steer.text).toContain('count="3"')
    expect(steer.text).toContain("Narrow the scope")
    expect(steer.text).toContain("repeated not_met gap: same missing test evidence")
    expect(steer.text).toContain("do not stop or wait for a user message")
    expect(steer.resume).toBe(true)
    expect(h.notices.some((n) => n.kind === "paused")).toBe(false)
    expect(h.notices.some((n) => n.title === "Repeated failure — rotating strategy")).toBe(true)
  })

  test("rotates to a different strategy on every repeated escalation", async () => {
    const h = harness()
    await h.set("fix the failing tests")
    h.verdicts.push(
      ...Array.from({ length: 5 }, () => ({ verdict: "not_met" as const, reason: "same missing test evidence" })),
    )
    for (let i = 0; i < 5; i++) await h.turn()

    expect(h.controller.get(SID)!.status).toBe("active")
    expect(h.calls.synthetic).toHaveLength(5)
    const steers = h.calls.synthetic.slice(2).map((s) => String(s.text))
    expect(steers[0]).toContain("Rotate strategy now: Narrow the scope")
    expect(steers[1]).toContain("Rotate strategy now: Change the approach")
    expect(steers[2]).toContain("Rotate strategy now: Produce a diagnostic artifact")
    expect(new Set(steers).size).toBe(3)
  })

  test("different failure signatures still trigger the universal diverse-failure escalation", async () => {
    const h = harness()
    await h.set("fix the failing tests")
    h.verdicts.push(
      { verdict: "not_met", reason: "missing typecheck output" },
      { verdict: "not_met", reason: "missing commit hash" },
      { verdict: "not_met", reason: "missing merge evidence" },
    )
    await h.turn()
    await h.turn()
    await h.turn()

    const goal = h.controller.get(SID)!
    expect(goal.status).toBe("active")
    expect(goal.pauseCause).toBeUndefined()
    expect(h.calls.synthetic).toHaveLength(3)
    // Stuck is stuck even when each not_met names a different gap: one universal recognizer, not one signature.
    const steer = h.calls.synthetic[2]!
    expect(steer.text).toContain("<goal-strategy-escalation")
    expect(steer.text).toContain("Recognized no-progress signals: diverse_failure")
    expect(steer.text).toContain("Rotate strategy now:")
  })

  test("a met verdict breaks a repeated failure streak", async () => {
    const h = harness()
    await h.set("fix the failing tests")
    h.verdicts.push(
      { verdict: "not_met", reason: "same missing evidence" },
      { verdict: "not_met", reason: "same missing evidence" },
      { verdict: "met", reason: "done" },
    )
    await h.turn()
    await h.turn()
    await h.turn()

    const goal = h.controller.get(SID)!
    expect(goal.status).toBe("achieved")
    expect(h.calls.synthetic).toHaveLength(2)
  })

  test("persists a diagnostic artifact under .term/goal-loop/diagnostics/ and cites it in the steer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-loop-ctrl-diag-"))
    try {
      const h = harness({}, new MemoryStorage(), { required: false, branch: "dev", reason: "test" }, dir)
      await h.set("fix the failing tests")
      h.verdicts.push(
        { verdict: "not_met", reason: "same missing test evidence" },
        { verdict: "not_met", reason: "same missing test evidence" },
        { verdict: "not_met", reason: "same missing test evidence" },
      )
      await h.turn()
      await h.turn()
      await h.turn()

      const goal = h.controller.get(SID)!
      expect(goal.status).toBe("active")
      expect(goal.pauseCause).toBeUndefined()

      const diagDir = join(dir, ".term", "goal-loop", "diagnostics")
      const files = await readdir(diagDir)
      expect(files.length).toBe(1)
      const steer = h.calls.synthetic[2]!
      expect(steer.text).toContain("<goal-strategy-escalation")
      expect(steer.text).toContain("Diagnostic artifact:")
      expect(steer.text).toContain(join(diagDir, files[0]!))
      const saved = JSON.parse(await readFile(join(diagDir, files[0]!), "utf8"))
      expect(saved.signature).toBeString()
      expect(saved.count).toBe(3)
      expect(saved.reason).toContain("Repeated failure signature detected")
      expect(saved.reason).toContain("rotate strategy")
      expect(Array.isArray(saved.failingChecks)).toBe(true)
      expect(saved.kind).toBe("reason")
      expect(saved.summary).toContain("repeated not_met gap")
      expect(saved.verdictReason).toContain("same missing test evidence")
      expect(saved.sessionID).toBe(SID)
      expect(saved.goalID).toBe(goal.id)
      expect(saved.turn).toBe(3)
      expect(saved.condition).toBe("fix the failing tests")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("a Windows-style fixture directory writes no diagnostic artifact into this checkout", async () => {
    // The default harness directory is "C:/work/project". On POSIX it is not a real path: anchoring it at
    // the repo root made repeated-failure escalation write .term/goal-loop/diagnostics/ into this checkout.
    const logs: Array<{ message: string; extra?: unknown }> = []
    const h = harness({ log: {
      info() {},
      warn: (message: string, extra?: unknown) => void logs.push({ message, extra }),
      error() {},
    } })
    await h.set("fix the failing tests")
    h.verdicts.push(
      { verdict: "not_met", reason: "same missing test evidence" },
      { verdict: "not_met", reason: "same missing test evidence" },
      { verdict: "not_met", reason: "same missing test evidence" },
    )
    await h.turn()
    await h.turn()
    await h.turn()

    const escalation = logs.find((l) => l.message === "repeated failure signature escalated")
    expect(escalation).toBeDefined()
    expect(escalation!.extra).not.toHaveProperty("diagnostic")
    const steer = h.calls.synthetic[2]!
    expect(steer.text).toContain("<goal-strategy-escalation")
    expect(steer.text).not.toContain("Diagnostic artifact:")
  })
})

describe("retry_streak no-progress signal", () => {
  test("retry_streak fires when a not_met verdict lands after consecutive failures", async () => {
    const h = harness({ maxRetries: 100 })
    await h.set("fix the failing tests")
    // Pile up consecutive execution failures; record.retries climbs to 3 before any verdict lands.
    for (let i = 0; i < 3; i++) {
      h.controller.onExecutionStarted(SID)
      h.controller.onExecutionFailed(SID, { message: `connection reset ${i}` })
      await h.clock.advance(60_000)
    }
    expect(h.controller.get(SID)?.retries).toBe(3)
    // A not_met verdict then lands; retries reset, but no-progress recognition must see the pre-reset streak.
    h.verdicts.push({ verdict: "not_met", reason: "still failing" })
    await h.turn()
    const notice = h.notices.find((n) => n.title === "Repeated failure — rotating strategy")
    expect(notice).toBeDefined()
    expect(String(notice?.message)).toContain("retry_streak")
    // A landed verdict clears the streak afterwards.
    expect(h.controller.get(SID)?.retries).toBe(0)
  })
})
