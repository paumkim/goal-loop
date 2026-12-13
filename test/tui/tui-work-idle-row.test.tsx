/**
 * The armed work loop's idle timer on the jump row, in both mount postures: appended to the goal
 * pill's stripe when a goal shows, and alone on the same stripe when none does. The pinned case is
 * the regression this suite exists for: the pinned-condition suffix used to budget only the activity
 * badge, so with `work` armed the row painted past the mount and the host clipped the whole work
 * timer off the right edge. The second suite pins the always-visible contract: the row keeps
 * ticking on one display, survives a session switch round-trip, and repaints after a remount from
 * the setup-scope poll record even when the new mount's own poll never answers. Requires the solid
 * preload (test/bunfig.toml).
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { workIdleText } from "../../src/core/ui/hud.ts"
import { cellWidth } from "../../src/core/ui/format.ts"
import type { GoalSnapshot, WorkLoopSnapshot } from "../../src/core/foundation/types.ts"
import { hudGoal, hudTheme, now } from "./render-fixtures.tsx"

const WIDTH = 80
const countingWork: WorkLoopSnapshot = { armed: true, idleSinceMs: Date.now() - 12_000, armedAtMs: Date.now() - 65_000, reportSeen: true }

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
  return { setup, frame: setup.captureCharFrame(), dispose: hud.dispose }
}

const workRowOf = (frame: string): string => {
  const row = frame.split("\n").find((line) => /work idle \d+:\d{2} \/ 1:00 /.test(line))
  expect(row, "the jump row must paint the full work idle timer").toBeDefined()
  return row!.trimEnd()
}

describe("the work idle timer on the jump row (real mount, counting work loop)", () => {
  test("goal active: the pill stripe shows the full timer inside the mount, caret last", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ goal: hudGoal() })
    try {
      const row = workRowOf(frame)
      expect(row).toContain("goal active")
      expect(cellWidth(row)).toBeLessThanOrEqual(WIDTH)
      // The caret is the row's trailing affordance: it rides after the work timer, never between
      // the pill text and the timer.
      expect(row.indexOf("▴")).toBeGreaterThan(row.indexOf("/ 1:00"))
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s ▴$/)
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("goal active and pinned: the pin truncates to fit and the work timer still paints whole", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ goal: hudGoal(), pinned: true })
    try {
      const row = workRowOf(frame)
      expect(row).toContain("goal active")
      expect(row).toContain("pin:")
      expect(cellWidth(row)).toBeLessThanOrEqual(WIDTH)
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s ▴$/)
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("narrow and pinned: a pin that cannot fit yields its cells back instead of mangling the goal core", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ goal: hudGoal(), pinned: true, width: 60 })
    try {
      const row = workRowOf(frame)
      expect(row).toContain("goal active ·")
      expect(row).not.toContain("goal…")
      expect(cellWidth(row)).toBeLessThanOrEqual(60)
      // Below the 80-column floor the uptime suffix yields before the goal core truncates.
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work ▴$/)
      expect(row).not.toContain("· up ")
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("card open: the pill seam under the card still carries the work timer", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ goal: hudGoal(), cardOpen: true })
    try {
      expect(frame).toContain("[details]")
      const row = workRowOf(frame)
      expect(row).toContain("▾")
      expect(row.trim()).toMatch(/work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s ▾$/)
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("no goal pill: the work timer owns the stripe alone, exactly as workIdleText paints it", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ goal: undefined, work: countingWork })
    try {
      expect(frame).not.toContain("goal active")
      const row = workRowOf(frame)
      expect(row).not.toContain("▴")
      expect(row.trim()).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s$/)
      expect(workIdleText(countingWork, Date.now())).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s$/)
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("nothing armed paints no work text in either posture", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ goal: hudGoal(), work: null })
    try {
      expect(frame).toContain("goal active")
      expect(frame).not.toContain("work idle")
      expect(frame).not.toContain("work armed")
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })
})

describe("the work timer stays visible: ticking, session switches and remounts", () => {
  const idleSecondsOf = (frame: string): number => {
    const row = frame.split("\n").find((line) => line.includes("work idle"))
    expect(row, "the jump row must paint the work idle timer").toBeDefined()
    const match = row!.match(/work idle (\d+):(\d{2}) \/ 1:00 · work · up (\d+)m (\d{2})s/)
    expect(match, "the row must carry idle elapsed and uptime").not.toBeNull()
    return Number(match![1]) * 60 + Number(match![2])
  }

  const mountSwitchable = (args: {
    readonly workFor: (sessionID: string) => WorkLoopSnapshot | null
    readonly hang?: () => boolean
  }) => {
    const hud = createHudView({
      context: {
        theme: hudTheme,
        location: undefined,
        data: { session: { get: () => undefined } },
        client: {
          rpc: () => ({
            work: async (input: { sessionID: string }) =>
              args.hang?.() ? await new Promise<never>(() => {}) : { work: args.workFor(input.sessionID) },
          }),
        },
        ui: { slot: () => {} },
      } as unknown as HudViewDeps["context"],
      entries: () => ({}),
      now: () => now,
      live: () => undefined,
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
    const renderTree = (props: { readonly sessionID: string }) => (
      <box width={WIDTH} height={40} flexDirection="column">
        <box height={20}><text>{" "}</text></box>
        <box width={WIDTH} height={20} flexDirection="column">{hud.render(props)}</box>
      </box>
    )
    return { hud, renderTree }
  }

  const settle = async (setup: Awaited<ReturnType<typeof testRender>>, ms: number): Promise<string> => {
    await new Promise((resolve) => setTimeout(resolve, ms))
    await setup.renderOnce()
    return setup.captureCharFrame()
  }

  test("the painted idle seconds advance while the display stays put (never a frozen row)", async () => {
    const idleSinceMs = Date.now() - 7_000
    const { setup, dispose } = await mountWorkRow({
      goal: undefined,
      work: { armed: true, idleSinceMs, armedAtMs: idleSinceMs - 118_000, reportSeen: true },
    })
    try {
      const first = idleSecondsOf(setup.captureCharFrame())
      const frame = await settle(setup, 2_300)
      expect(idleSecondsOf(frame)).toBeGreaterThanOrEqual(first + 2)
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  }, 30_000)

  test("switching sessions away and back brings the work timer back", async () => {
    const idleSinceMs = Date.now() - 7_000
    const armed: WorkLoopSnapshot = { armed: true, idleSinceMs, armedAtMs: idleSinceMs - 65_000, reportSeen: true }
    const { hud, renderTree } = mountSwitchable({ workFor: (sessionID) => (sessionID === "ses_a" ? armed : null) })
    const [currentSid, setCurrentSid] = createSignal("ses_a")
    const setup = await testRender(() => renderTree({ get sessionID() { return currentSid() } }), { width: WIDTH, height: 40 })
    try {
      await setup.renderOnce()
      expect(idleSecondsOf(await settle(setup, 250))).toBeGreaterThanOrEqual(7)
      setCurrentSid("ses_b")
      const away = await settle(setup, 350)
      expect(away).not.toContain("work idle")
      setCurrentSid("ses_a")
      const back = await settle(setup, 350)
      expect(idleSecondsOf(back)).toBeGreaterThanOrEqual(7)
    } finally {
      await setup.renderer.destroy()
      hud.dispose()
    }
  }, 30_000)

  test("a remount repaints from the poll record even when its own poll never answers", async () => {
    const idleSinceMs = Date.now() - 7_000
    const armed: WorkLoopSnapshot = { armed: true, idleSinceMs, armedAtMs: idleSinceMs - 65_000, reportSeen: true }
    let hang = false
    const { hud, renderTree } = mountSwitchable({ workFor: () => armed, hang: () => hang })
    const first = await testRender(() => renderTree({ sessionID: "ses_a" }), { width: WIDTH, height: 40 })
    try {
      await first.renderOnce()
      expect(idleSecondsOf(await settle(first, 250))).toBeGreaterThanOrEqual(7)
      await first.renderer.destroy()
      hang = true // the new mount's poll hangs forever; only the setup-scope record can paint
      const second = await testRender(() => renderTree({ sessionID: "ses_a" }), { width: WIDTH, height: 40 })
      try {
        await second.renderOnce()
        const frame = await settle(second, 250)
        expect(idleSecondsOf(frame)).toBeGreaterThanOrEqual(7)
      } finally {
        await second.renderer.destroy()
      }
    } finally {
      hud.dispose()
    }
  }, 30_000)
})
