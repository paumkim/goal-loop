/**
 * The persistent signal trail: toasts fade, but the workflow notices the host already emits must stay
 * recallable in the /goal dialog. These render the real dialog body with a wired trail and check the
 * newest-three, newest-first contract. Unwired renders are covered by the 29 byte-exact snapshots.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import type { GoalSnapshot, Notice, NoticeKind } from "../../src/core/foundation/types.ts"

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

const goal: GoalSnapshot = {
  version: 1,
  id: "goal_trail",
  sessionID: "ses_trail",
  directory: "/tmp/trail",
  condition: "make the workflow visible",
  status: "active",
  setAt: 0,
  startedAt: 0,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [],
  elapsedMs: 60_000,
  evaluating: false,
  waiting: false,
}

const notice = (kind: NoticeKind, message: string): Notice => ({
  sessionID: "ses_trail",
  kind,
  level: "info",
  title: kind,
  message,
})

const frame = async (trail: readonly Notice[]): Promise<string> => {
  const setup = await testRender(
    () => <StatusDialogBody goal={goal} fallback="no snapshot" theme={theme} elapsedMs={() => 60_000} nowMs={() => 0} onCopyCondition={() => {}} trail={() => trail} />,
    { width: 100, height: 28 },
  )
  await setup.renderOnce()
  const capture = setup.captureCharFrame()
  await setup.renderer.destroy()
  return capture
}

describe("persistent signal trail", () => {
  test("paints the newest three notices, newest first", async () => {
    const out = await frame([
      notice("retry", "oldest retry"),
      notice("checkin", "middle check-in"),
      notice("loop", "loop advanced to v2"),
      notice("error", "judge reply failed: transport"),
    ])
    expect(out).toContain("signals")
    expect(out).toContain("judge reply failed: transport")
    expect(out).toContain("loop advanced to v2")
    expect(out.indexOf("judge reply failed")).toBeLessThan(out.indexOf("loop advanced to v2"))
    expect(out).not.toContain("oldest retry")
  })

  test("an unwired trail paints nothing extra", async () => {
    const out = await frame([])
    expect(out).not.toContain("signals")
  })
})
