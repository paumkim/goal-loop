/**
 * The dossier doors must resolve the goal's directory, not the directory the TUI process happened to
 * start in. A render-level click through the HUD's "save dossier file" row drives the real action with
 * a goal whose directory differs from process.cwd(); the remaining command tests pin the same rule for
 * every other door, including the two that have no goal argument (attest and index).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDossierActions } from "../../src/tui-actions.ts"
import { HudCard, type HudCardTheme } from "../../src/hud-card.tsx"
import { exportSealedDossier } from "../../src/core/dossier-seal.ts"
import type { GoalSnapshot } from "../../src/core/types.ts"

const theme: HudCardTheme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: { info: { base: RGBA.fromHex("#6cb6ff") }, warning: { base: RGBA.fromHex("#e0af3c") } },
  },
}

const now = 1_800_000_000_000
const zero = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goalAt = (directory: string): GoalSnapshot => ({
  version: 1,
  id: "goal_dir_test",
  sessionID: "ses_dir_test",
  directory,
  condition: "ship the release notes",
  status: "achieved",
  reason: "met: notes published",
  setAt: now - 60_000,
  startedAt: now - 60_000,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [{ turn: 1, verdict: "met", reason: "notes published", at: now - 1_000, toolCalls: 3 }],
  loopHistory: [{ version: 1, condition: "notes", summary: "Published.", reason: "met", turns: 1, toolCalls: 3, endedAt: now - 1_000, sha: "a".repeat(40) }],
  elapsedMs: 60_000,
  evaluating: false,
  waiting: false,
  loopEnabled: true,
  loopIteration: 1,
  loopMaxLoops: 1,
  loopNotProgress: 0,
})

const harness = (hostDirectory: string | undefined = process.cwd()) => {
  const toasts: string[] = []
  const reports: string[] = []
  const errors: string[] = []
  const actions = createDossierActions({
    copyToClipboard: (report) => { reports.push(report); return true },
    safeToast: (options) => toasts.push(`${options.title}: ${options.message}`),
    toastError: (title, error) => errors.push(`${title}: ${String(error)}`),
    directory: hostDirectory,
  })
  return { actions, toasts, reports, errors }
}

const findIn = (frame: string, needle: string) => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y += 1) {
    const x = lines[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  return undefined
}

let goalDir: string
beforeEach(() => { goalDir = mkdtempSync(join(tmpdir(), "dossier-goal-dir-")) })
afterEach(() => { rmSync(goalDir, { recursive: true, force: true }) })

describe("dossier actions resolve the goal session directory", () => {
  test("render: clicking 'save dossier file' writes under the goal directory, not the TUI cwd", async () => {
    expect(goalDir.startsWith(process.cwd())).toBe(false)
    const { actions, toasts, errors } = harness() // host directory is process.cwd() on purpose
    const goal = goalAt(goalDir)
    const Harness = () => {
      const [open, setOpen] = createSignal(false)
      return (
        <HudCard
          goal={goal}
          theme={theme}
          elapsedMs={() => 60_000}
          onClose={() => {}}
          onDetails={() => {}}
          onClear={() => {}}
          onCopyCondition={() => {}}
          contextOpen={open()}
          onToggleContext={() => setOpen((v) => !v)}
          onCloseMenu={() => setOpen(false)}
          onCopyDossier={() => {}}
          onSaveDossier={() => actions.exportDossier("ses_dir_test", goal)}
        />
      )
    }
    const setup = await testRender(() => <Harness />, { width: 80, height: 40 })
    await setup.renderOnce()
    const at = findIn(setup.captureCharFrame(), "condition")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y, 2)
    await setup.renderOnce()
    const row = findIn(setup.captureCharFrame(), "save dossier file")
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x + 2, row!.y)
    await setup.renderOnce()
    await setup.renderer.destroy()
    expect(errors).toEqual([])
    expect(toasts.join("\n")).toContain(join(goalDir, "goal-dossier-"))
    expect(readdirSync(goalDir).some((name) => name.startsWith("goal-dossier-"))).toBe(true)
  })

  test("every goal-bearing action writes or probes under the goal directory", () => {
    const goal = goalAt(goalDir)
    // File doors name the path in their toast; the three probe doors carry it in the copied report.
    for (const run of [
      (a: ReturnType<typeof harness>["actions"]) => a.exportDossier("ses_dir_test", goal),
      (a: ReturnType<typeof harness>["actions"]) => a.reviewRecordAction("ses_dir_test", goal),
      (a: ReturnType<typeof harness>["actions"]) => a.spendLedgerAction("ses_dir_test", goal),
      (a: ReturnType<typeof harness>["actions"]) => a.sealRecordAction("ses_dir_test", goal),
    ]) {
      const h = harness()
      run(h.actions)
      expect(h.errors).toEqual([])
      expect(h.toasts.join("\n")).toContain(goalDir)
    }
    for (const run of [
      (a: ReturnType<typeof harness>["actions"]) => a.verifyRecordAction("ses_dir_test", goal),
      (a: ReturnType<typeof harness>["actions"]) => a.reachRecordAction("ses_dir_test", goal),
      (a: ReturnType<typeof harness>["actions"]) => a.signRecordAction("ses_dir_test", goal),
    ]) {
      const h = harness()
      run(h.actions)
      expect(h.errors).toEqual([])
      expect(h.reports).toHaveLength(1)
      expect(h.reports[0]!).toContain(goalDir)
    }
    const files = readdirSync(goalDir)
    expect(files.some((name) => name.startsWith("goal-dossier-"))).toBe(true)
    expect(files.some((name) => name.startsWith("goal-dossier-review-"))).toBe(true)
    expect(files.some((name) => name.startsWith("goal-spend-ledger-"))).toBe(true)
    expect(files.some((name) => name.startsWith("goal-dossier-sealed-"))).toBe(true)
  })

  test("attest and index use the goal directory when no host location is available", () => {
    const goal = goalAt(goalDir)
    exportSealedDossier(goal, now, goalDir, { verify: () => true, reach: () => true, sign: () => true })
    const { actions, toasts, reports, errors } = harness(undefined)
    actions.attestSealedDossierAction("ses_dir_test", goal)
    // The index has no goal argument, so it falls back to the host-provided directory.
    harness(goalDir).actions.dossierIndexAction("ses_dir_test")
    expect(errors).toEqual([])
    expect(toasts.join("\n")).not.toContain("no sealed dossier")
    expect(reports.join("\n")).toContain(goalDir)
    expect(existsSync(join(goalDir, readdirSync(goalDir).find((name) => name.startsWith("goal-dossier-index-"))!))).toBe(true)
  })
})
