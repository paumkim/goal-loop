/**
 * HudCard context meter, why row, and the fresh-goal evaluator teaching hint.
 */
import { dialogTheme as theme, now, snapshotGoal, plainGoal, renderFrame as render, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import { HudCard, hudCardRows } from "../../src/hud-card.tsx"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

describe("HUD card context meter row", () => {
  test("renders the bar and the honest ratio against the model window", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal({ contextSize: 95_000, contextLimit: 150_000 })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("context")
    expect(frame).toContain("~95k of 150k")
    expect(frame).toContain("63%")
    expect(frame).toContain("█".repeat(10))
  })

  test("the hot band (≥80% of the window) renders the warning copy", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal({ contextSize: 140_000, contextLimit: 150_000 })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("93%")
    expect(frame).toContain("█".repeat(15))
  })

  test("under mono the bar paints the ASCII glyph, never Unicode", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal({ contextSize: 95_000, contextLimit: 150_000 })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} mono />)
    expect(frame).toContain("#".repeat(10))
    expect(frame).not.toContain("█")
  })

  test("a snapshot without a model window renders the bare estimate, no bar", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal({ contextSize: 95_000 })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("~95k tokens")
    expect(frame).not.toContain("of 150k")
  })

  test("a snapshot without an estimate omits the row entirely", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).not.toContain("context")
  })

  test("under a ceiling the context row paints after spend and drops before the last-verdict row", async () => {
    // spend + hint + context + why available: full = 6 core + 4 = 10; at 8 the hint and spend rows have given way, context has not
    const spendFirst = snapshotGoal({ turns: 0, history: [], spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 }, contextSize: 95_000 })
    expect(hudCardRows(spendFirst, false, 8)).toBe(8)
    const kept = await render(() => <HudCard goal={spendFirst} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={8} />)
    expect(kept).toContain("context") // spend and hint dropped; context kept
    expect(kept).not.toContain("spend")
    // verdicts-bearing goal without spend: at a two-row-short ceiling the context and why rows give way, the last-verdict row stays
    const lastFirst = snapshotGoal({ contextSize: 95_000, spend: undefined })
    expect(hudCardRows(lastFirst, false, 7)).toBe(7)
    const lastKept = await render(() => <HudCard goal={lastFirst} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={7} />)
    expect(lastKept).not.toContain("context")
    expect(lastKept).toContain("not met") // the last-verdict row survived
  })
})

describe("HUD card why row", () => {
  test("paints the evaluator's reason, whitespace-collapsed to one line", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal({ reason: "docs build\n  still\tfails" })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("why")
    expect(frame).toContain("docs build still fails")
  })

  test("clicking the row copies the collapsed reason when the host wires onCopyReason", async () => {
    let copied: string | undefined
    const setup = await testRender(() => <HudCard goal={snapshotGoal({ reason: "flaky test in ci" })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} onCopyReason={(r) => { copied = r }} />, { width: 80, height: 16 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findIn(frame, "flaky test in ci")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe("flaky test in ci")
    await setup.renderer.destroy()
  })

  test("without onCopyReason the row paints inert — and clicks are inert", async () => {
    const setup = await testRender(() => <HudCard goal={snapshotGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />, { width: 80, height: 16 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("why")
    expect(frame).toContain("Evaluator: docs build still fails")
    const at = findIn(frame, "Evaluator: docs build still fails")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("Evaluator: docs build still fails")
    await setup.renderer.destroy()
  })

  test("a blank reason omits the row entirely", async () => {
    const frame = await render(() => <HudCard goal={snapshotGoal({ reason: "   " })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).not.toContain("why")
  })

  test("a reason longer than the budget truncates with the ellipsis, never wraps", async () => {
    // pinned to an 80-column terminal (cardWidth(80) = 64, the 64-cell design) so the ellipsis lands at the 39-cell condition budget
    const frame = await render(() => <HudCard goal={snapshotGoal({ reason: "x".repeat(60) })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />, 80, 40)
    expect(frame).toContain("x".repeat(38) + "…")
    expect(frame).not.toContain("x".repeat(39))
  })

  test("under a ceiling the why row drops after context and before the last-verdict row", async () => {
    // verdicts-bearing goal: 6 core + context 1 + why 1 + last 1 = 9; at 8 the context row has given way, at 7 the why row has too
    const metered = snapshotGoal({ contextSize: 95_000, spend: undefined })
    const kept = await render(() => <HudCard goal={metered} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={8} />)
    expect(kept).toContain("why")
    expect(kept).not.toContain("context")
    const dropped = await render(() => <HudCard goal={metered} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={7} />)
    expect(dropped).not.toContain("why")
    expect(dropped).toContain("not met") // the last-verdict row survived
  })
})

describe("HUD card copy acknowledgment (rows flip ✓ copied)", () => {
  test("clicking the condition row flips its affordance to ✓ copied", async () => {
    const setup = await testRender(() => <HudCard goal={snapshotGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />, { width: 80, height: 16 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("✓ copied")
    const at = findIn(frame, "ship the release notes")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame().split("\n")[at!.y]).toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("clicking the why row flips its affordance to ✓ copied", async () => {
    const setup = await testRender(() => <HudCard goal={snapshotGoal({ reason: "flaky test in ci" })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} onCopyReason={() => {}} />, { width: 80, height: 16 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("✓ copied")
    const at = findIn(frame, "flaky test in ci")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame().split("\n")[at!.y]).toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("one acknowledgment at a time: the copied cell never leaks to the other row", async () => {
    const setup = await testRender(() => <HudCard goal={snapshotGoal({ reason: "flaky test in ci" })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} onCopyReason={() => {}} />, { width: 80, height: 16 })
    await setup.renderOnce()
    const at = findIn(setup.captureCharFrame(), "ship the release notes")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame.split("✓ copied").length - 1).toBe(1)
    expect(frame).toContain("flaky test in ci")
    await setup.renderer.destroy()
  })

  test("under mono the acknowledgment paints the ASCII twin", async () => {
    const setup = await testRender(() => <HudCard goal={snapshotGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} mono />, { width: 80, height: 16 })
    await setup.renderOnce()
    const at = findIn(setup.captureCharFrame(), "ship the release notes")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("+ copied")
    expect(frame).not.toContain("✓ copied")
    await setup.renderer.destroy()
  })
})

describe("evaluator teaching hint (fresh goal)", () => {
  const fresh = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => plainGoal({ turns: 0, history: [], reason: undefined, spend: undefined, ...overrides })

  test("the dialog shows the hint row while the goal is fresh", async () => {
    const frame = await render(() => <StatusDialogBody goal={fresh()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />)
    expect(frame).toContain("hint")
    expect(frame).toContain("the evaluator reads only the transcript")
    expect(frame).toContain("it cannot run commands")
  })

  test("the dialog drops the hint once a turn is recorded", async () => {
    const frame = await render(() => <StatusDialogBody goal={plainGoal({ turns: 1 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />)
    expect(frame).not.toContain("it cannot run commands")
  })

  test("the card hint fits a fresh goal — and the card renders it", async () => {
    const freshCard = snapshotGoal({ turns: 0, history: [], reason: undefined, spend: undefined })
    expect(hudCardRows(freshCard)).toBe(7)
    const frame = await render(() => <HudCard goal={freshCard} theme={theme} elapsedMs={() => 1000 * 60 * 2} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />)
    expect(frame).toContain("hint")
    expect(frame).toContain("the evaluator reads only the transcript")
  })
})
