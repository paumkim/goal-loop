/**
 * Focused regression for the residual UX gap in checklist iteration 5: host toasts do not render
 * above the status modal, so a throwing copy/save/verify/reach/sign/seal/section handler used to be
 * invisible (`catch { // Best-effort. }`). The failure now lands in the row's always-mounted
 * affordance cell for the same window as its success twin. Uses the same @opentui/solid `testRender`
 * harness as tui-render.test.tsx, including its mock mouse to drive the real row handlers.
 */
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { StatusDialogBody, FAILURE_ACK, SWEEP_FAILURE_ACK, rowAck } from "../../src/status-dialog.tsx"
import type { HistoryTheme } from "../../src/tui-history.tsx"
import type { GoalSnapshot } from "../../src/core/types.ts"

const theme: HistoryTheme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: {
      info: { base: RGBA.fromHex("#6cb6ff") },
      warning: { base: RGBA.fromHex("#e0af3c") },
    },
  },
}

const now = 1_800_000_000_000
const goal = (): GoalSnapshot => ({
  version: 1,
  id: "goal_failure_test",
  sessionID: "ses_test",
  directory: "/tmp/test",
  condition: "ship the release notes",
  status: "active",
  reason: "Evaluator: docs build still fails",
  setAt: now - 1000 * 60 * 42,
  startedAt: now - 1000 * 60 * 42,
  turns: 4,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
  history: [{ turn: 1, verdict: "met", reason: "done", at: now - 1000 * 60 * 2 }],
  loopEnabled: false,
  loopNotProgress: 0,
  elapsedMs: 1000 * 60 * 12,
  evaluating: false,
  waiting: false,
  spend: { cost: 0.42, input: 182_000, output: 21_400, reasoning: 3_100, cacheRead: 96_000, cacheWrite: 0 },
})

type Setup = Awaited<ReturnType<typeof testRender>>
const findIn = (frame: string, needle: string): { x: number; y: number } | undefined => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y += 1) {
    const x = lines[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  return undefined
}
const clickRow = async (setup: Setup, needle: string): Promise<string> => {
  const at = findIn(setup.captureCharFrame(), needle)
  expect(at).toBeDefined()
  await setup.mockMouse.click(at!.x + 4, at!.y)
  await setup.renderOnce()
  return setup.captureCharFrame().split("\n")[at!.y]!
}

const mount = (props: {
  onCopyCondition?: () => void
  onSaveDossier?: () => void
  onVerifyDossier?: () => VerifyOutcome | undefined
  view?: () => "overview" | "ledger" | "dossier"
}): Promise<Setup> => {
  const node = (): JSX.Element => (
    <StatusDialogBody
      goal={goal()}
      fallback="fb"
      theme={theme}
      elapsedMs={() => 1000 * 60 * 12}
      nowMs={() => now}
      view={props.view}
      onCopyCondition={props.onCopyCondition}
      onSaveDossier={props.onSaveDossier}
      onVerifyDossier={props.onVerifyDossier}
    />
  )
  return testRender(node, { width: 112, height: 44 }).then(async (setup) => { await setup.renderOnce(); return setup })
}

type VerifyOutcome = { readonly unique: number; readonly present: number; readonly missing: number; readonly unknown: number }
const allResolved: VerifyOutcome = { unique: 6, present: 6, missing: 0, unknown: 0 }

describe("in-modal failure acknowledgment (mouse-driven, same affordance cell as the success ack)", () => {
  test("a throwing copy callback paints ! failed in the condition row; a successful one still paints ✓ copied", async () => {
    const failing = await mount({ onCopyCondition: () => { throw new Error("clipboard blocked") } })
    const rest = failing.captureCharFrame()
    expect(rest).not.toContain(FAILURE_ACK)
    const failedLine = await clickRow(failing, "ship the release notes")
    expect(failedLine).toContain(FAILURE_ACK)
    expect(failedLine).not.toContain("✓ copied")
    await failing.renderer.destroy()

    const ok = await mount({ onCopyCondition: () => {} })
    const okLine = await clickRow(ok, "ship the release notes")
    expect(okLine).toContain("✓ copied")
    expect(okLine).not.toContain(FAILURE_ACK)
    await ok.renderer.destroy()
  })

  test("a throwing save callback paints ! failed in the save row; a successful one still paints ✓ saved", async () => {
    const failing = await mount({ view: () => "dossier", onSaveDossier: () => { throw new Error("disk full") } })
    expect(failing.captureCharFrame()).not.toContain(FAILURE_ACK)
    const failedLine = await clickRow(failing, "the whole record as a file")
    expect(failedLine).toContain(FAILURE_ACK)
    expect(failedLine).not.toContain("✓ saved")
    await failing.renderer.destroy()

    const ok = await mount({ view: () => "dossier", onSaveDossier: () => {} })
    const okLine = await clickRow(ok, "the whole record as a file")
    expect(okLine).toContain("✓ saved")
    expect(okLine).not.toContain(FAILURE_ACK)
    await ok.renderer.destroy()
  })

  test("a throwing sweep reuses its own ack signal: the verify row shows ! failed; success still shows the outcome", async () => {
    const failing = await mount({ view: () => "dossier", onVerifyDossier: () => { throw new Error("git missing") } })
    expect(failing.captureCharFrame()).not.toContain(FAILURE_ACK)
    const failedLine = await clickRow(failing, "the shas the record quotes, checked")
    expect(failedLine).toContain(SWEEP_FAILURE_ACK.trim())
    expect(failedLine).not.toContain("✓ 6/6 resolve")
    await failing.renderer.destroy()

    const ok = await mount({ view: () => "dossier", onVerifyDossier: () => allResolved })
    const okLine = await clickRow(ok, "the shas the record quotes, checked")
    expect(okLine).toContain("✓ 6/6 resolve")
    expect(okLine).not.toContain(FAILURE_ACK)
    await ok.renderer.destroy()
  })

  test("rowAck is pure: resting is null, failure beats a stale success for the same key, other rows untouched", () => {
    expect(rowAck("condition", null, null, "✓ copied")).toBeNull()
    expect(rowAck("condition", "condition", null, "✓ copied")).toBe("✓ copied")
    expect(rowAck("condition", null, "condition", "✓ copied")).toBe(FAILURE_ACK)
    expect(rowAck("condition", "condition", "condition", "✓ copied")).toBe(FAILURE_ACK)
    // A different row's ack never leaks into this row.
    expect(rowAck("condition", "reason", "reason", "✓ copied")).toBeNull()
    expect(rowAck("reason", "reason", "reason", "✓ copied")).toBe(FAILURE_ACK)
  })
})
