/**
 * The armed work loop's idle timer on the composer stripe. The pill and card this row used to share
 * with were deleted with the goal HUD, so only the work timer's own contract remains: the full
 * timer paints inside the mount, it advances while the display stays put, it survives a session
 * switch round-trip, and a remount repaints from the setup-scope poll record even when the new
 * mount's own poll never answers. Requires the solid preload (test/bunfig.toml).
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { createHudView, type HudViewDeps } from "../../src/tui/mount.tsx"
import { workIdleText } from "../../src/core/ui/hud.ts"
import { cellWidth } from "../../src/core/ui/format.ts"
import type { WorkLoopSnapshot } from "../../src/core/foundation/types.ts"
import type { ActivityMap } from "../../src/tui/intent.ts"
import { hudTheme } from "./render-fixtures.tsx"

const WIDTH = 80
const countingWork: WorkLoopSnapshot = { armed: true, idleSinceMs: Date.now() - 12_000, armedAtMs: Date.now() - 65_000, reportSeen: true }

/**
 * Repaint until the frame shows what the test is waiting for. The work poll is one async RPC hop,
 * so a fixed sleep races the rest of the suite on a loaded machine; a bounded wait cannot.
 */
const paintUntil = async (
  setup: Awaited<ReturnType<typeof testRender>>,
  ready: (frame: string) => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<string> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    if (ready(frame)) return frame
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const mountWorkRow = async (args: { readonly work?: WorkLoopSnapshot | null; readonly width?: number; readonly activity?: () => ActivityMap; readonly failAfterFirst?: boolean } = {}) => {
  const width = args.width ?? WIDTH
  const work = args.work === undefined ? countingWork : args.work
  let calls = 0
  const client = {
    rpc: () => ({
      work: async () => {
        calls += 1
        if (args.failAfterFirst && calls > 1) throw new Error("rpc.invalid_output")
        return { work }
      },
    }),
  }
  const hud = createHudView({
    context: { theme: hudTheme, location: undefined, data: { session: { get: () => undefined } }, client, ui: { slot: () => {} } } as unknown as HudViewDeps["context"],
    activity: args.activity ?? (() => ({})),
  })
  const setup = await testRender(
    () => (
      <box width={width} height={40} flexDirection="column">
        <box height={20}><text>{" "}</text></box>
        <box width={width} height={20} flexDirection="column">
          {hud.render({ sessionID: "ses_workonly" })}
        </box>
      </box>
    ),
    { width, height: 40 },
  )
  await setup.renderOnce()
  const frame = await paintUntil(setup, (text) => work === null || text.includes("work idle"), "the work idle row")
  return { setup, frame, dispose: hud.dispose }
}

const workRowOf = (frame: string): string => {
  const row = frame.split("\n").find((line) => /work idle \d+:\d{2} \/ 1:00 /.test(line))
  expect(row, "the jump row must paint the full work idle timer").toBeDefined()
  return row!.trimEnd()
}

describe("the work idle timer on the jump row (real mount, counting work loop)", () => {
  test("the timer paints whole inside the mount, with no goal chrome beside it", async () => {
    const { setup, frame, dispose } = await mountWorkRow()
    try {
      const row = workRowOf(frame)
      expect(cellWidth(row)).toBeLessThanOrEqual(WIDTH)
      expect(row.trim()).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s$/)
      // The goal pill that used to share this stripe is retired: no caret, no state word.
      expect(row).not.toContain("goal active")
      expect(row).not.toContain("▴")
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("the work timer owns the stripe alone, exactly as workIdleText paints it", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ work: countingWork })
    try {
      const row = workRowOf(frame)
      expect(row.trim()).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s$/)
      expect(workIdleText(countingWork, Date.now())).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s$/)
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("nothing armed paints no work text", async () => {
    const { setup, frame, dispose } = await mountWorkRow({ work: null })
    try {
      expect(frame).not.toContain("work idle")
      expect(frame).not.toContain("work armed")
    } finally {
      await setup.renderer.destroy()
      dispose()
    }
  })

  test("the session going active replaces the idle countdown at once, ahead of the poll", async () => {
    const [act, setAct] = createSignal<ActivityMap>({})
    const { setup, frame, dispose } = await mountWorkRow({ work: countingWork, activity: () => act() })
    try {
      expect(workRowOf(frame)).toMatch(/^work idle \d+:\d{2} \/ 1:00 · work · up \d+m \d{2}s$/)
      // Execution started locally (`thinking`): the row flips to the plain active text now,
      // even though the polled snapshot still carries the idle clock.
      setAct({ ses_workonly: { calls: {}, notice: "thinking" } })
      const active = await paintUntil(setup, (frame) => !frame.includes("work idle") && /work · up \d+m \d{2}s/.test(frame), "the active work text")
      expect(active).not.toContain("work idle")
      expect(active).toMatch(/work · up \d+m \d{2}s/)
      // An outcome notice is a finished turn, not live execution: the idle paint stands.
      setAct({ ses_workonly: { calls: {}, notice: "done" } })
      expect(await paintUntil(setup, (frame) => frame.includes("work idle"), "the idle paint after an outcome notice")).toContain("work idle")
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
      activity: () => ({}),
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

  test("a failing poll freezes the painted countdown instead of counting a stale snapshot", async () => {
    const idleSinceMs = Date.now() - 7_000
    const { setup, dispose } = await mountWorkRow({
      work: { armed: true, idleSinceMs, armedAtMs: idleSinceMs - 118_000, reportSeen: true },
      failAfterFirst: true,
    })
    try {
      const first = idleSecondsOf(setup.captureCharFrame())
      // Every poll after the first fails: no fresh snapshot, so the clock must not advance
      // (it used to count up forever and only the next summary report reset it).
      expect(idleSecondsOf(await settle(setup, 2_300))).toBe(first)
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
      expect(idleSecondsOf(await paintUntil(setup, (frame) => frame.includes("work idle"), "the ses_a timer"))).toBeGreaterThanOrEqual(7)
      setCurrentSid("ses_b")
      const away = await paintUntil(setup, (frame) => !frame.includes("work idle"), "the row to clear for ses_b")
      expect(away).not.toContain("work idle")
      setCurrentSid("ses_a")
      const back = await paintUntil(setup, (frame) => frame.includes("work idle"), "the ses_a timer after switching back")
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
      expect(idleSecondsOf(await paintUntil(first, (frame) => frame.includes("work idle"), "the first mount's timer"))).toBeGreaterThanOrEqual(7)
      await first.renderer.destroy()
      hang = true // the new mount's poll hangs forever; only the setup-scope record can paint
      const second = await testRender(() => renderTree({ sessionID: "ses_a" }), { width: WIDTH, height: 40 })
      try {
        await second.renderOnce()
        const frame = await paintUntil(second, (frame) => frame.includes("work idle"), "the remount's timer from the poll record")
        expect(idleSecondsOf(frame)).toBeGreaterThanOrEqual(7)
      } finally {
        await second.renderer.destroy()
      }
    } finally {
      hud.dispose()
    }
  }, 30_000)
})
