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
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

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

const captureConsoleError = () => {
  const logged: unknown[][] = []
  const original = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  return {
    logged,
    restore: () => { console.error = original },
    countFor: (text: string) => logged.filter((args) => String(args[0]).includes(text)).length,
  }
}

const mount = (props: {
  onCopyCondition?: () => void
  onCopyReason?: () => void
  onCopyVerify?: () => void
  onCopyDossier?: () => void
  onSaveDossier?: () => void
  onVerifyDossier?: () => VerifyOutcome | undefined
  onReachDossier?: () => unknown
  onSignDossier?: () => unknown
  onSealDossier?: () => unknown
  onCopyDossierSection?: () => void
  onViewChange?: (view: "overview" | "ledger" | "dossier") => void
  goalOverrides?: Partial<GoalSnapshot>
  view?: () => "overview" | "ledger" | "dossier"
}): Promise<Setup> => {
  const node = (): JSX.Element => (
    <StatusDialogBody
      goal={props.goalOverrides ? { ...goal(), ...props.goalOverrides } : goal()}
      fallback="fb"
      theme={theme}
      elapsedMs={() => 1000 * 60 * 12}
      nowMs={() => now}
      view={props.view}
      onCopyCondition={props.onCopyCondition}
      onCopyReason={props.onCopyReason}
      onCopyVerify={props.onCopyVerify}
      onCopyDossier={props.onCopyDossier}
      onSaveDossier={props.onSaveDossier}
      onVerifyDossier={props.onVerifyDossier}
      onReachDossier={props.onReachDossier as never}
      onSignDossier={props.onSignDossier as never}
      onSealDossier={props.onSealDossier as never}
      onCopyDossierSection={props.onCopyDossierSection}
      onViewChange={props.onViewChange}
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

/**
 * Fault injection for every dialog-body error title: a throwing host callback must both paint its
 * fail ack (above) and reach `logUiError` under its own title — a transient glyph alone leaves no
 * trace in the host log.
 */
describe("dialog body host-callback faults log under their exact titles", () => {
  const boom = (message: string) => () => { throw new Error(message) }

  test("copy condition fault logs and paints ! failed", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ onCopyCondition: boom("clipboard blocked") })
    const failedLine = await clickRow(setup, "ship the release notes")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(FAILURE_ACK)
    expect(captured.countFor("goal-loop: copy condition failed")).toBe(1)
  })

  test("copy reason fault logs and paints ! failed", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ onCopyReason: boom("clipboard blocked") })
    const failedLine = await clickRow(setup, "Evaluator: docs build still fails")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(FAILURE_ACK)
    expect(captured.countFor("goal-loop: copy reason failed")).toBe(1)
  })

  test("copy verify fault logs and paints ! failed", async () => {
    const captured = captureConsoleError()
    const setup = await mount({
      onCopyVerify: boom("clipboard blocked"),
      goalOverrides: { lastVerify: { command: "bun test", code: 0, tail: "all green", at: now - 60_000 } },
    })
    // The verify row is multi-line: its affordance cell (and ack) rides the row's first line,
    // and the tail text sits in a nested box — click the row label, assert on the whole frame.
    const at = findIn(setup.captureCharFrame(), "verify")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 1, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    await setup.renderer.destroy()
    captured.restore()
    expect(frame).toContain(FAILURE_ACK)
    expect(captured.countFor("goal-loop: copy verify failed")).toBe(1)
  })

  test("copy dossier fault logs and paints ! failed", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onCopyDossier: boom("clipboard blocked") })
    const failedLine = await clickRow(setup, "the whole record as markdown")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(FAILURE_ACK)
    expect(captured.countFor("goal-loop: copy dossier failed")).toBe(1)
  })

  test("save dossier fault logs and paints ! failed", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onSaveDossier: boom("disk full") })
    const failedLine = await clickRow(setup, "the whole record as a file")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(FAILURE_ACK)
    expect(captured.countFor("goal-loop: save dossier failed")).toBe(1)
  })

  test("verify dossier fault logs and paints the sweep failure ack", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onVerifyDossier: boom("git missing") })
    const failedLine = await clickRow(setup, "the shas the record quotes, checked")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(SWEEP_FAILURE_ACK.trim())
    expect(captured.countFor("goal-loop: verify dossier failed")).toBe(1)
  })

  test("reach dossier fault logs and paints the sweep failure ack", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onReachDossier: boom("git missing") })
    const failedLine = await clickRow(setup, "the shas the record quotes, on this line")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(SWEEP_FAILURE_ACK.trim())
    expect(captured.countFor("goal-loop: reach dossier failed")).toBe(1)
  })

  test("sign dossier fault logs and paints the sweep failure ack", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onSignDossier: boom("git missing") })
    const failedLine = await clickRow(setup, "the shas the record quotes, signed")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(SWEEP_FAILURE_ACK.trim())
    expect(captured.countFor("goal-loop: sign dossier failed")).toBe(1)
  })

  test("seal dossier fault logs and paints the sweep failure ack", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onSealDossier: boom("disk full") })
    const failedLine = await clickRow(setup, "the record, sealed into a file")
    await setup.renderer.destroy()
    captured.restore()
    expect(failedLine).toContain(SWEEP_FAILURE_ACK.trim())
    expect(captured.countFor("goal-loop: seal dossier failed")).toBe(1)
  })

  test("copy dossier section fault logs and paints ! failed on the chip", async () => {
    const captured = captureConsoleError()
    const setup = await mount({ view: () => "dossier", onCopyDossierSection: boom("clipboard blocked") })
    expect(setup.captureCharFrame()).not.toContain(FAILURE_ACK)
    const at = findIn(setup.captureCharFrame(), "verdicts")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    await setup.renderer.destroy()
    captured.restore()
    expect(frame).toContain(FAILURE_ACK)
    expect(captured.countFor("goal-loop: copy dossier section failed")).toBe(1)
  })

  test("a throwing view switch logs switch dialog view failed and the controlled view is unchanged", async () => {
    const captured = captureConsoleError()
    const attempts: string[] = []
    const setup = await mount({
      view: () => "overview",
      onViewChange: (next) => { attempts.push(next); throw new Error("view host gone") },
    })
    const at = findIn(setup.captureCharFrame(), "ledger")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 1, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    await setup.renderer.destroy()
    captured.restore()
    expect(attempts).toEqual(["ledger"])
    expect(captured.countFor("goal-loop: switch dialog view failed")).toBe(1)
    // Controlled view never moved: the overview (condition row) still paints.
    expect(frame).toContain("ship the release notes")
  })
})
