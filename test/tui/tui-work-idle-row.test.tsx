/**
 * The armed work loop's idle timer on the jump row, in both mount postures: appended to the goal
 * pill's stripe when a goal shows, and alone on the same stripe when none does. The pinned case is
 * the regression this suite exists for: the pinned-condition suffix used to budget only the activity
 * badge, so with `work` armed the row painted past the mount and the host clipped the whole work
 * timer off the right edge. Requires the solid preload (test/bunfig.toml).
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { workIdleText } from "../../src/core/ui/hud.ts"
import { cellWidth } from "../../src/core/ui/format.ts"
import type { GoalSnapshot, WorkLoopSnapshot } from "../../src/core/foundation/types.ts"
import { hudGoal, hudTheme, now } from "./render-fixtures.tsx"

const WIDTH = 80
const countingWork: WorkLoopSnapshot = { armed: true, idleSinceMs: Date.now() - 12_000, reportSeen: true }

const mountWorkRow = async (args: {
  /** Absent / undefined: no goal pill owns the row (the alone work-timer posture). */
  readonly goal?: GoalSnapshot | undefined
  readonly work?: WorkLoopSnapshot | null
  readonly pinned?: boolean
  readonly cardOpen?: boolean
  readonly width?: number
}) => {
  const width = args.width ?? WIDTH
  const goal = args.goal
  const sessionID = goal?.sessionID ?? "ses_workonly"
  const work = args.work === undefined ? countingWork : args.work
  const client = { rpc: () => ({ work: async () => ({ work }) }) }
  const hud = createHudView({
    context: { theme: hudTheme, location: undefined, data: { session: { get: () => undefined } }, client, ui: { slot: () => {} } } as unknown as HudViewDeps["context"],
    entries: () => (goal ? { [goal.sessionID]: { goal, receivedAt: now } } : {}),
    now: () => now + 1000 * 60 * 12,
    live: () => goal,
    terminalAcks: () => ({}),
    flashing: () => new Set<string>(),
    activity: () => ({}),
    statusDialogOpen: () => false,
    reducedColor: false,
    openDashboard: () => {},
    copyToClipboard: () => true,
    requestClearGoal: () => {},
    exportDossier: () => {},
  })
  if (args.pinned) hud.togglePin(sessionID)
  if (args.cardOpen) hud.setHudSession(sessionID)
  const setup = await testRender(
    () => (
      <box width={width} height={40} flexDirection="column">
        <box height={20}><text>{" "}</text></box>
        <box width={width} height={20} flexDirection="column">
          {hud.render({ sessionID })}
        </box>
      </box>
    ),
    { width, height: 40 },
  )
  await setup.renderOnce()
  // The work poll is one async RPC hop; give it a beat, then repaint from the polled snapshot.
  await new Promise((resolve) => setTimeout(resolve, 80))
  await setup.renderOnce()
  return { setup, frame: setup.captureCharFrame() }
}

const workRowOf = (frame: string): string => {
  const row = frame.split("\n").find((line) => /work idle \d+:\d{2} \/ 1:00 /.test(line))
  expect(row, "the jump row must paint the full work idle timer").toBeDefined()
  return row!.trimEnd()
}

describe("the work idle timer on the jump row (real mount, counting work loop)", () => {
  test("goal active: the pill stripe shows the full timer inside the mount, caret last", async () => {
    const { setup, frame } = await mountWorkRow({ goal: hudGoal() })
    try {
      const row = workRowOf(frame)
      expect(row).toContain("goal active")
      expect(cellWidth(row)).toBeLessThanOrEqual(WIDTH)
      // The caret is the row's trailing affordance: it rides after the work timer, never between
      // the pill text and the timer.
      expect(row.indexOf("▴")).toBeGreaterThan(row.indexOf("/ 1:00"))
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work ▴$/)
    } finally {
      await setup.renderer.destroy()
    }
  })

  test("goal active and pinned: the pin truncates to fit and the work timer still paints whole", async () => {
    const { setup, frame } = await mountWorkRow({ goal: hudGoal(), pinned: true })
    try {
      const row = workRowOf(frame)
      expect(row).toContain("goal active")
      expect(row).toContain("pin:")
      expect(cellWidth(row)).toBeLessThanOrEqual(WIDTH)
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work ▴$/)
    } finally {
      await setup.renderer.destroy()
    }
  })

  test("narrow and pinned: a pin that cannot fit yields its cells back instead of mangling the goal core", async () => {
    const { setup, frame } = await mountWorkRow({ goal: hudGoal(), pinned: true, width: 60 })
    try {
      const row = workRowOf(frame)
      expect(row).toContain("goal active ·")
      expect(row).not.toContain("goal…")
      expect(cellWidth(row)).toBeLessThanOrEqual(60)
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work ▴$/)
    } finally {
      await setup.renderer.destroy()
    }
  })

  test("card open: the pill seam under the card still carries the work timer", async () => {
    const { setup, frame } = await mountWorkRow({ goal: hudGoal(), cardOpen: true })
    try {
      expect(frame).toContain("[details]")
      const row = workRowOf(frame)
      expect(row).toContain("▾")
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work ▾$/)
    } finally {
      await setup.renderer.destroy()
    }
  })

  test("no goal pill: the work timer owns the stripe alone, exactly as workIdleText paints it", async () => {
    const { setup, frame } = await mountWorkRow({ goal: undefined, work: countingWork })
    try {
      expect(frame).not.toContain("goal active")
      const row = workRowOf(frame)
      expect(row).not.toContain("▴")
      expect(row.trim()).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work$/)
      expect(workIdleText(countingWork, Date.now())).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work$/)
    } finally {
      await setup.renderer.destroy()
    }
  })

  test("nothing armed paints no work text in either posture", async () => {
    const { setup, frame } = await mountWorkRow({ goal: hudGoal(), work: null })
    try {
      expect(frame).toContain("goal active")
      expect(frame).not.toContain("work idle")
      expect(frame).not.toContain("work armed")
    } finally {
      await setup.renderer.destroy()
    }
  })
})
