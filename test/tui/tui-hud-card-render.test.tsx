/**
 * HudCard render states, the row-plan ceiling, arming, spend in the why ledger and menu selection paint.
 */
import { hudTheme as theme, now, hudGoal as plainGoal, renderInteractive as render, findIn as find } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { RGBA, TextAttributes } from "@opentui/core"
import { HudCard } from "../../src/hud-card.tsx"
import { HistoryBlock } from "../../src/tui-history.tsx"
import { hudArmEnabled } from "../../src/core/ui/hud.ts"

describe("cardRowPlan under a ceiling (render)", () => {
  // fresh goal with one spend estimate: hint + spend both painted by default
  const hinted = () =>
    plainGoal({ turns: 0, history: [], spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 } })

  test("under a ceiling the teaching hint gives way to the rows below it", async () => {
    const { frame } = await render(() => (
      <HudCard goal={hinted()} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={8} />
    ), 80, 12)
    expect(frame).not.toContain("the evaluator reads only the transcript") // teaching row dropped
    expect(frame).toContain("spend") // cost row still painted
    expect(frame).toContain("esc")
  })

  test("tightened further, the spend row also gives way — the actions row never does", async () => {
    const { frame } = await render(() => (
      <HudCard goal={hinted()} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={6} />
    ), 80, 12)
    expect(frame).not.toContain("the evaluator reads only the transcript")
    expect(frame).not.toContain("spend")
    expect(frame).toContain("clear goal")
    expect(frame).toContain("esc")
  })

  test("a brutal ceiling drops the remediation — the actions row and esc always survive", async () => {
    const hot = plainGoal({ turns: 0, history: [], retries: 4 })
    const { frame } = await render(() => (
      <HudCard goal={hot} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={6} />
    ), 80, 12)
    expect(frame).not.toContain("failed turns in a row") // remediation (last rung) gave way
    expect(frame).toContain("esc") // the dismiss affordance never drops
  })

  test("a ceiling with one row to spare keeps the remediation", async () => {
    const hot = plainGoal({ turns: 0, history: [], retries: 4 })
    const { frame } = await render(() => (
      <HudCard goal={hot} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} maxRows={8} />
    ), 80, 12)
    expect(frame).toContain("failed turns in a row")
    expect(frame).toContain("esc")
  })

  test("under mono the last-verdict row paints the ASCII glyph, not Unicode", async () => {
    const { frame } = await render(() => (
      <HudCard goal={plainGoal({ turns: 3 })} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} mono />
    ), 80, 12)
    expect(frame).toContain("+")
    expect(frame).not.toContain("✓")
    expect(frame).toContain("met · this turn")
  })

  test("without a ceiling every row paints — nothing regresses", async () => {
    const { frame } = await render(() => (
      <HudCard goal={hinted()} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ), 80, 14)
    expect(frame).toContain("the evaluator reads only the transcript")
    expect(frame).toContain("spend")
  })
})

describe("HudCard", () => {
  test("armed state renders condition, now row, last verdict and both actions", async () => {
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("condition")
    expect(frame).toContain("make every loop iter")
    expect(frame).toContain("now")
    expect(frame).toContain("active")
    expect(frame).toContain("last")
    expect(frame).toContain("met")
    expect(frame).toContain("[details]")
    expect(frame).toContain("[clear goal]")
    expect(frame).toContain("[esc]")
    expect(frame).not.toContain("fix")
    await setup.renderer.destroy()
  })
  test("stuck-retrying state renders the stuck word and the retry remediation", async () => {
    const goal = plainGoal({ retries: 4 })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("stuck")
    expect(frame).toContain("4 failed turns in a row")
    expect(frame).not.toContain("active")
    await setup.renderer.destroy()
  })

  test("a stuck retry renders the exact remediation, never a vague warning", async () => {
    const goal = plainGoal({ retries: 4 })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("fix")
    expect(frame).toContain("4 failed turns in a row")
    expect(frame).toContain("check provider quota")
    await setup.renderer.destroy()
  })

  test("a snapshot with spend renders the spend row with tokens and cost", async () => {
    const goal = plainGoal({ spend: { cost: 0.42, input: 120_000, output: 8_400, reasoning: 0, cacheRead: 30_000, cacheWrite: 0 } })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("spend")
    expect(frame).toContain("in ·")
    expect(frame).toContain("out")
    expect(frame).toContain("$0.42")
    await setup.renderer.destroy()
  })

  test("the spend row never clips its cost at the clamp-floor width — cached drops, the cost stays whole", async () => {
    const spend = { cost: 0.9, input: 1_480_000, output: 2_100, reasoning: 0, cacheRead: 739_000, cacheWrite: 0 }
    const narrow = await render(() => (
      <HudCard goal={plainGoal({ spend })} theme={theme} elapsedMs={() => 1000 * 60 * 42} nowMs={() => now} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} width={52} />
    ), 52, 12)
    expect(narrow.frame).toContain("2.22M in")
    expect(narrow.frame).toContain("$0.90")
    expect(narrow.frame).not.toContain("cached")
    const wide = await render(() => (
      <HudCard goal={plainGoal({ spend })} theme={theme} elapsedMs={() => 1000 * 60 * 42} nowMs={() => now} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ), 80, 12)
    expect(wide.frame).toContain("739k cached")
    expect(wide.frame).toContain("$0.90")
  })

  test("a snapshot without spend renders no spend row — the row is a promise, not a placeholder", async () => {
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).not.toContain("spend")
    await setup.renderer.destroy()
  })

  test("failed state renders the reset remediation", async () => {
    const goal = plainGoal({ status: "failed", reason: "provider exploded" })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("fix")
    expect(frame).toContain("/goal clear")
    expect(frame).toContain("failed")
    expect(frame).not.toContain("active")
    await setup.renderer.destroy()
  })

  test("achieved terminal goal renders a truthful now row, never a live-looking one", async () => {
    const goal = plainGoal({ status: "achieved", turns: 9, reason: "all checks pass" })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 38} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).toContain("achieved")
    expect(frame).not.toContain("active")
    await setup.renderer.destroy()
  })

  test("clicking the condition row copies the full condition", async () => {
    let copied: string | undefined
    const goal = plainGoal()
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={(c) => { copied = c }} />
    ))
    const at = find(frame, "make every loop")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x + 2, at!.y)
    await setup.renderOnce()
    expect(copied).toBe(goal.condition)
    await setup.renderer.destroy()
  })

  test("clicking [details], [clear goal] and [esc] fires the wired callbacks", async () => {
    const fired: string[] = []
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => fired.push("close")} onDetails={() => fired.push("details")} onClear={() => fired.push("clear")} onCopyCondition={() => {}} />
    ))
    const details = find(frame, "[details]")
    const clear = find(frame, "[clear goal]")
    const esc = find(frame, "[esc]")
    expect(details && clear && esc).toBeDefined()
    await setup.mockMouse.click(details!.x + 2, details!.y)
    await setup.mockMouse.click(clear!.x + 2, clear!.y)
    await setup.mockMouse.click(esc!.x + 2, esc!.y)
    await setup.renderOnce()
    expect(fired).toEqual(["details", "clear", "close"])
    await setup.renderer.destroy()
  })

  test("unpinned card renders [pin]; clicking it fires onTogglePin", async () => {
    const fired: string[] = []
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} pinned={false} onTogglePin={() => fired.push("pin")} />
    ))
    expect(frame).toContain("[pin]")
    expect(frame).not.toContain("[unpin]")
    const pin = find(frame, "[pin]")
    expect(pin).toBeDefined()
    await setup.mockMouse.click(pin!.x + 1, pin!.y)
    await setup.renderOnce()
    expect(fired).toEqual(["pin"])
    await setup.renderer.destroy()
  })

  test("pinned card renders [unpin]; clicking it fires onTogglePin", async () => {
    const fired: string[] = []
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} pinned={true} onTogglePin={() => fired.push("unpin")} />
    ))
    expect(frame).toContain("[unpin]")
    const unpin = find(frame, "[unpin]")
    expect(unpin).toBeDefined()
    await setup.mockMouse.click(unpin!.x + 2, unpin!.y)
    await setup.renderOnce()
    expect(fired).toEqual(["unpin"])
    await setup.renderer.destroy()
  })

  test("without onTogglePin the card renders no pin button (back-compat)", async () => {
    const { frame, setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ))
    expect(frame).not.toContain("[pin]")
    expect(frame).not.toContain("[unpin]")
    await setup.renderer.destroy()
  })
})

describe("hudArmEnabled", () => {
  test("the card arms only with a live goal and no dialog owning the screen", () => {
    expect(hudArmEnabled(true, false)).toBe(true)
    expect(hudArmEnabled(false, false)).toBe(false)
    expect(hudArmEnabled(true, true)).toBe(false)
    expect(hudArmEnabled(false, true)).toBe(false)
  })
})

describe("zero-work met verdicts in the card", () => {
  test("the card's last-verdict row paints the hollow glyph for a zero-tool met landing", async () => {
    const goal = plainGoal({ history: [{ turn: 1, verdict: "met", reason: "already held at HEAD", at: now - 1000 * 60 * 3, toolCalls: 0 }] })
    const { frame, setup } = await render(() => (
      <HudCard goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 3} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} />
    ), 80, 12)
    expect(frame).toContain("○")
    expect(frame).toContain("met")
    await setup.renderer.destroy()
  })
})

describe("per-turn spend in the why ledger", () => {
  const spend = (cost: number) => ({ cost, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 })

  test("each verdict row paints its own turn's cost beside the timing furniture", async () => {
    const goal = plainGoal({
      history: [
        { turn: 1, verdict: "not_met", reason: "not yet", at: now - 1000 * 60 * 9, toolCalls: 4, spend: spend(0.31) },
        { turn: 2, verdict: "met", reason: "already held at HEAD", at: now - 1000 * 60 * 3, toolCalls: 0, spend: spend(0.42) },
      ],
    })
    const setup = await testRender(() => <HistoryBlock goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />, { width: 112, height: 24 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("$0.31")
    expect(frame).toContain("$0.42")
    await setup.renderer.destroy()
  })

  test("the reason column aligns across rows despite verdict and turn-width variance", async () => {
    const goal = plainGoal({
      history: [
        { turn: 3, verdict: "met", reason: "short-verdict-row", at: now - 1000 * 60 * 9, toolCalls: 4 },
        { turn: 29, verdict: "not_met", reason: "wide-not-met-row", at: now - 1000 * 60 * 3, toolCalls: 0 },
      ],
    })
    const setup = await testRender(() => <HistoryBlock goal={goal} theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />, { width: 112, height: 24 })
    await setup.renderOnce()
    const lines = setup.captureCharFrame().split("\n")
    const a = lines.findIndex((l) => l.includes("short-verdict-row"))
    const b = lines.findIndex((l) => l.includes("wide-not-met-row"))
    expect(a).toBeGreaterThanOrEqual(0)
    expect(b).toBeGreaterThanOrEqual(0)
    expect(lines[a]!.indexOf("short-verdict-row")).toBe(lines[b]!.indexOf("wide-not-met-row"))
    await setup.renderer.destroy()
  })

  test("a verdict from a record without spend paints no cost at all", async () => {
    const setup = await testRender(() => <HistoryBlock goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 2} nowMs={() => now} />, { width: 112, height: 24 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).not.toContain("$")
    await setup.renderer.destroy()
  })
})

describe("HudCard context menu — keyboard selection paints like hover", () => {
  test("a controlled menuSelected paints exactly that row bold; leaving the menu unwired defaults the first row", async () => {
    const { setup } = await render(() => (
      <HudCard goal={plainGoal({ reason: "evaluator stuck" })} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} onCopyReason={() => {}} contextOpen={true} menuSelected={() => 1} />
    ))
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const byText = (needle: string) => spans.find((span) => span.text === needle)
    const reasonRow = byText("copy evaluator reason")
    expect(reasonRow).toBeDefined()
    // Color arm: the selected row paints base; the resting rows keep their resting hues (muted / faint) — never an underline.
    expect((reasonRow!.fg as RGBA).equals(RGBA.fromHex("#e8e8e8"))).toBe(true)
    expect((byText("copy condition")!.fg as RGBA).equals(RGBA.fromHex("#a0a0a0"))).toBe(true)
    expect((byText("copy dossier")!.fg as RGBA).equals(RGBA.fromHex("#6f6f6f"))).toBe(true) // disabled row stays faint — inert never lights up
    expect((reasonRow!.attributes & TextAttributes.UNDERLINE) === 0).toBe(true)
    await setup.renderer.destroy()
  })

  test("the clear row paints bold under the selection, hue stays the danger contract (mono keeps the word)", async () => {
    const { setup } = await render(() => (
      <HudCard goal={plainGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} onClose={() => {}} onDetails={() => {}} onClear={() => {}} onCopyCondition={() => {}} mono={true} contextOpen={true} menuSelected={() => 4} />
    ), 80, 18)
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const clearRow = spans.find((span) => span.text === "clear goal")
    expect(clearRow).toBeDefined()
    expect(clearRow!.attributes & TextAttributes.BOLD).not.toBe(0)
    await setup.renderer.destroy()
  })
})
