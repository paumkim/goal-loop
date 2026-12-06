/**
 * Host wiring for the dossier find bar: the dialog reports its local find-open signal upward, the TUI
 * feeds that signal to the keymap factory, and single-letter/digit chords yield to typing while the
 * query owns the keyboard. Mounts the real dialog body and clicks the real find row; no mocked dialog.
 *
 * The find-open state is the production `createFindOpenState` factory from `src/tui/app-helpers.ts` —
 * the same object `app.tsx` destructures — so the signal, its setter and its reset are exercised
 * behaviorally here, not through a test-owned signal. Residual accepted trust: `app.tsx` passing the
 * factory members at its call sites (the dialog prop, the keymap layer, the three reset sites) is
 * factory-callsite trust, the same posture as the tui-refresh lease: no harness mounts the app root,
 * so those three one-line pass-throughs have no behavioral equivalent and are not claimed here.
 */
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { RGBA } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import { dialogStatusCommands } from "../../src/core/ui/dialog-keys.ts"
import { createFindOpenState } from "../../src/tui/app-helpers.ts"
import type { HistoryTheme } from "../../src/tui-history.tsx"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

const theme: HistoryTheme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: { info: { base: RGBA.fromHex("#6cb6ff") }, warning: { base: RGBA.fromHex("#e0af3c") } },
  },
}
const now = 1_800_000_000_000
const zero = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
const goal: GoalSnapshot = {
  version: 1,
  id: "goal_find",
  sessionID: "ses_find",
  directory: "/work/project",
  condition: "ship the release notes",
  status: "active",
  setAt: now,
  startedAt: now,
  turns: 1,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline: zero,
  history: [{ turn: 1, verdict: "met", reason: "done", at: now - 1_000 }],
  elapsedMs: 1_000,
  evaluating: false,
  waiting: false,
}
const findIn = (frame: string, needle: string) => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y += 1) {
    const x = lines[y]!.indexOf(needle)
    if (x >= 0) return { x, y }
  }
  return undefined
}

describe("the dossier find bar yields single-key chords to typing", () => {
  test("host signal follows the bar; p/x/c/r and digit chords disarm, scroll keys stay armed", async () => {
    const findState = createFindOpenState()
    const [view, setView] = createSignal<"overview" | "ledger" | "dossier">("dossier")
    let pins = 0
    let transcripts = 0
    const commands = dialogStatusCommands({
      open: () => true,
      findOpen: findState.findOpen,
      session: () => goal.sessionID,
      togglePin: () => { pins += 1 },
      toggleExpanded: () => {},
      condition: () => goal.condition,
      reason: () => goal.reason,
      copy: () => true,
      flashCopied: () => {},
      scrollBy: () => {},
      scrollTo: () => {},
      transcriptFor: (row) => (row === 1 ? "ses_other" : undefined),
      openTranscript: () => { transcripts += 1 },
    })
    const byBind = (bind: string) => commands.find((command) => command.bind === bind)!
    const Harness = (): JSX.Element => (
      <StatusDialogBody goal={goal} fallback="fb" theme={theme} elapsedMs={() => 1_000} nowMs={() => now} view={view} onViewChange={setView} onFindOpenChange={findState.setFindOpen} />
    )
    const setup = await testRender(() => <Harness />, { width: 112, height: 44 })
    await setup.renderOnce()
    expect(findState.findOpen()).toBe(false)
    for (const bind of ["p", "x", "c", "r", "1"]) expect(byBind(bind).enabled()).toBe(true)
    expect(byBind("down").enabled()).toBe(true)

    const open = findIn(setup.captureCharFrame(), "find in the record")
    expect(open).toBeDefined()
    await setup.mockMouse.click(open!.x + 2, open!.y)
    await setup.renderOnce()
    expect(findState.findOpen()).toBe(true)
    for (const bind of ["p", "x", "c", "r", "1"]) {
      expect(byBind(bind).enabled()).toBe(false)
      expect(byBind(bind).run()).toBe(false) // the host keeps dispatching the keystroke to the input
    }
    expect(pins).toBe(0)
    expect(transcripts).toBe(0)
    expect(byBind("down").enabled()).toBe(true) // scroll keys are still dialog keys

    // The production reset (app.tsx close / onClose / teardown) clears a signal the dialog opened,
    // and the chords arm again at once — typing reaches the dialog keys, not the query.
    findState.resetFindOpen()
    await setup.renderOnce()
    expect(findState.findOpen()).toBe(false)
    expect(byBind("p").enabled()).toBe(true)
    expect(byBind("p").run()).not.toBe(false)
    expect(pins).toBe(1)

    const close = findIn(setup.captureCharFrame(), "hide find")
    expect(close).toBeDefined()
    await setup.mockMouse.click(close!.x + 2, close!.y)
    await setup.renderOnce()
    expect(findState.findOpen()).toBe(false)
    expect(byBind("p").enabled()).toBe(true)
    expect(byBind("p").run()).not.toBe(false)
    expect(pins).toBe(2)
    await setup.renderer.destroy()
  })

  test("leaving the dossier tab reports find closed without a second click", async () => {
    const findState = createFindOpenState()
    const [view, setView] = createSignal<"overview" | "ledger" | "dossier">("dossier")
    const Harness = (): JSX.Element => (
      <StatusDialogBody goal={goal} fallback="fb" theme={theme} elapsedMs={() => 1_000} nowMs={() => now} view={view} onViewChange={setView} onFindOpenChange={findState.setFindOpen} />
    )
    const setup = await testRender(() => <Harness />, { width: 112, height: 44 })
    await setup.renderOnce()
    const open = findIn(setup.captureCharFrame(), "find in the record")
    await setup.mockMouse.click(open!.x + 2, open!.y)
    await setup.renderOnce()
    expect(findState.findOpen()).toBe(true)
    setView("overview")
    await setup.renderOnce()
    expect(findState.findOpen()).toBe(false)
    await setup.renderer.destroy()
  })
})
