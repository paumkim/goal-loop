/**
 * A plain `/goal` must paint no chrome from the retired judge-driven loop: no loop rail/pips, no
 * `◎ loop` state word, no compaction marker. The render is real (the same test renderer harness the
 * other dialog tests use) and is anchored on surviving content, so it cannot pass on an empty frame.
 * The pure HUD helpers are pinned too: the retired compact/menu exports are gone and the context menu
 * still has exactly its five surviving rows.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import * as Hud from "../../src/core/ui/hud.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

const ROOT = join(import.meta.dir, "..", "..")
const now = 1_800_000_000_000
const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

const theme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: {
      info: { base: RGBA.fromHex("#6cb6ff") },
      warning: { base: RGBA.fromHex("#e0af3c") },
      error: { base: RGBA.fromHex("#ff6c6c") },
    },
  },
}

/** Long verdict trail, but a plain goal: no loop flags or loop-only fields anywhere on the record. */
const plainGoal = (): GoalSnapshot => ({
  version: 1,
  id: "goal_plain_tui",
  sessionID: "ses_plain_tui",
  directory: "/repo",
  condition: "make the verifier pass at the current HEAD",
  status: "active",
  reason: "Evaluator: not met — two checks still fail",
  setAt: now - 1000 * 60 * 90,
  startedAt: now - 1000 * 60 * 90,
  turns: 9,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline,
  history: Array.from({ length: 9 }, (_, index) => ({
    turn: index + 1,
    verdict: index === 8 ? "met" : "not_met",
    reason: `verdict ${index + 1}: evidence from turn ${index + 1}`,
    at: now - 1000 * 60 * (9 - index),
    toolCalls: index + 2,
  })),
  elapsedMs: 1000 * 60 * 90,
  evaluating: false,
  waiting: false,
})

const frame = async (goal: GoalSnapshot): Promise<string> => {
  const setup = await testRender(
    () => <StatusDialogBody goal={goal} fallback="no snapshot" theme={theme} elapsedMs={() => 1000 * 60 * 90} nowMs={() => now} />,
    { width: 112, height: 44 },
  )
  await setup.renderOnce()
  const captured = setup.captureCharFrame()
  await setup.renderer.destroy()
  return captured
}

describe("plain /goal dialog has no loop chrome", () => {
  test("a long verdict trail renders history without loop pips or a compact marker", async () => {
    const out = await frame(plainGoal())
    expect(out).toContain("history")
    expect(out).toContain("trail")
    expect(out).toContain("make the verifier pass")
    expect(out).not.toContain("◎ loop")
    expect(out).not.toContain("loop v")
    expect(out).not.toContain("compact")
    expect(out).not.toContain("re-anchor")
  })
})

describe("HUD helper surface after loop-chrome removal", () => {
  test("the retired compact/menu helpers are not exported", () => {
    const exported = Object.keys(Hud)
    expect(exported.length, "the HUD facade must still export live helpers").toBeGreaterThan(10)
    for (const name of ["isCompactHot", "compactMarker", "landingSuffix"]) {
      expect(exported, `hud exports ${name}`).not.toContain(name)
    }
    const source = readFileSync(join(ROOT, "src", "core", "ui", "hud.ts"), "utf8")
    expect(source).not.toContain("isCompactHot")
    expect(source).not.toContain("compactMarker")
    expect(source).not.toContain("landingSuffix")
  })

  test("contextMenuRows still returns exactly the five plain-goal rows", () => {
    expect(Hud.contextMenuRows({ hasReason: true, hasDossier: true }).map((row) => row.text)).toEqual([
      "copy condition",
      "copy evaluator reason",
      "copy dossier",
      "save dossier file",
      "clear goal",
    ])
    // With both affordances present, no row is inert — the retired "copy summary" slot is gone.
    expect(Hud.contextMenuRows({ hasReason: true, hasDossier: true }).every((row) => row.enabled)).toBe(true)
  })
})
