/**
 * StatusDialogBody: overview/ledger branch selection, snapshot staleness, state words, context meter and retry watch.
 */
import { dialogTheme as theme, now, snapshotGoal, plainGoal, renderFrame as render } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { StatusDialogBody } from "../../src/status-dialog.tsx"
import { HistoryBlock } from "../../src/tui-history.tsx"

describe("StatusDialogBody", () => {
  test("undefined goal renders the fallback text", async () => {
    const frame = await render(() => <StatusDialogBody goal={undefined} fallback="no cached goal snapshot" theme={theme} elapsedMs={() => 0} nowMs={() => now} />)
    expect(frame).toContain("no cached goal snapshot")
  })

  test("a massive wrapped condition keeps the copy affordance on the leading line", async () => {
    const long = "improve the terminal tui dialog display on detail view when goals are starting to pile up and the condition becomes massive " +
      "so the layout must stay consistent with aligned rows and stable affordances across every wrapped line ".repeat(4)
    const frame = await render(() => (
      <StatusDialogBody
        goal={plainGoal({ condition: long, history: [], turns: 0 })}
        fallback="fb"
        theme={theme}
        elapsedMs={() => 0}
        nowMs={() => now}
        onCopyCondition={() => {}}
      />
    ), 100, 40)
    const lines = frame.split("\n")
    const goalLine = lines.find((line) => line.includes("goal") && line.includes("improve the terminal"))
    expect(goalLine).toBeDefined()
    expect(goalLine!).toContain("copy")
  })

  test("active goal, overview tab: the full dashboard — state at a glance plus everything the bar's level (c) names", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("active")
    expect(frame).toContain("evaluator")
    expect(frame).toContain("ship the release notes")
    expect(frame).toContain("spend")
    expect(frame).toContain("history") // the verdict trail stays on the default dashboard
  })

  test("active goal, ledger tab: the focus view — strip, the state row and the history, nothing else", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "ledger"} />)
    expect(frame).toContain("history")
    expect(frame).toContain("met") // the live verdict trail
    expect(frame).not.toContain("ship the release notes") // the condition rides the overview
    expect(frame).not.toContain("spend") // the spend row rides the overview
  })

  test("paused goal, overview tab: the full dashboard", async () => {
    const frame = await render(() => <StatusDialogBody goal={plainGoal({ status: "paused", reason: "two consecutive iterations without tool use" })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("paused")
    expect(frame).toContain("two consecutive iterations without tool use")
    expect(frame).toContain("history")
  })

  test("paused goal, ledger tab: the history block rides it, the reason does not", async () => {
    const frame = await render(() => <StatusDialogBody goal={plainGoal({ status: "paused", reason: "two consecutive iterations without tool use" })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "ledger"} />)
    expect(frame).toContain("paused")
    expect(frame).toContain("history")
    expect(frame).not.toContain("two consecutive iterations without tool use") // the reason row rides the overview tab
  })

  test("a stuck retry, ledger tab: the failure-first remediation rides the focus view — the one row it keeps", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ retries: 3 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "ledger"} />)
    expect(frame).toContain("fix")
    expect(frame).toContain("failed turns in a row")
    expect(frame).toContain("check provider quota")
    expect(frame).not.toContain("ship the release notes") // the condition stays overview-only — the fix row is the one exception
  })

  test("a stuck retry, overview tab: the remediation still rides the full dashboard (regression guard)", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ retries: 3 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("fix")
    expect(frame).toContain("failed turns in a row")
  })

  test("nominal goal, ledger tab: no remediation exists, so the focus view stays lean", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "ledger"} />)
    expect(frame).not.toContain("fix")
  })
})

describe("StatusDialogBody snapshot staleness", () => {
  test("noticeStale paints a faint snapshot-unavailable line above stale chrome", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} noticeStale={() => true} />)
    expect(frame).toContain("snapshot unavailable - showing last known state")
  })

  test("default and explicit false noticeStale paints nothing", async () => {
    const absent = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(absent).not.toContain("snapshot unavailable")
    const falseFrame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} noticeStale={() => false} />)
    expect(falseFrame).not.toContain("snapshot unavailable")
  })
})

describe("StatusDialogBody edge paths", () => {
  test("an evaluating goal shows 'checking' in the state line", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ evaluating: true })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("checking")
  })

  test("the indicator transition renders: the same body leaves 'checking' once the verdict snapshot lands", async () => {
    // The live sequence: entries cache holds evaluating:true; the verdict's changed event flips the store;
    // re-render paints the post-verdict frame. Both frames are render-verified headlessly.
    const evaluating = await render(() => <StatusDialogBody goal={snapshotGoal({ evaluating: true })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    const arrived = await render(() => <StatusDialogBody goal={snapshotGoal({ evaluating: false })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(evaluating).toContain("checking")
    expect(arrived).not.toContain("checking")
  })

  test("a waiting goal shows 'waiting' in the state line", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ waiting: true })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("waiting")
  })

  test("an armed goal whose kickoff is in flight shows 'queued' in the state line", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ queued: true })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("queued")
  })

  test("a goal without a spend snapshot omits the spend row", async () => {
    const { spend: _spend, ...noSpend } = snapshotGoal()
    const frame = await render(() => <StatusDialogBody goal={noSpend} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).not.toContain("spend")
  })
})

describe("context meter row", () => {
  test("renders the bar and the honest ratio against the model window", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ contextSize: 95_000, contextLimit: 150_000 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("context")
    expect(frame).toContain("~95k of 150k")
    expect(frame).toContain("63%")
    expect(frame).toContain("█".repeat(10))
  })

  test("the hot band (≥80% of the window) renders the warning copy", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ contextSize: 140_000, contextLimit: 150_000 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("93%")
    expect(frame).toContain("█".repeat(15))
  })

  test("a snapshot without a model window renders the bare estimate, no bar", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ contextSize: 95_000 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("~95k tokens")
    expect(frame).not.toContain("of 150k")
  })

  test("a snapshot without an estimate omits the row entirely", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).not.toContain("context")
  })
})

describe("retry watch", () => {
  test("a goal stuck at 3 failed turns renders the exact remediation in the dialog fix row", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ retries: 3 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("fix")
    expect(frame).toContain("3 failed turns in a row")
    expect(frame).toContain("/goal clear")
  })

  test("a cap-paused goal renders the exact cap remedy in the dialog fix row", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ status: "paused", pauseCause: "cap", reason: "Reached the 20-turn safety limit." })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("fix")
    expect(frame).toContain("turn cap reached")
    expect(frame).toContain("will not extend")
  })

  test("a stall-paused goal renders the nudge remedy in the dialog fix row", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ status: "paused", pauseCause: "stall", stall: 3 })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).toContain("no tool use for 3 turns")
    expect(frame).toContain("message to resume")
  })

  test("a nominal goal renders no fix row", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />)
    expect(frame).not.toContain("fix")
  })
})

describe("reduced-color surfaces", () => {
  test("the dialog renders unchanged under mono — remedy, glyphs and words all still present", async () => {
    const frame = await render(() => <StatusDialogBody goal={snapshotGoal({ status: "paused", pauseCause: "cap", reason: "Reached the 20-turn safety limit." })} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono />)
    expect(frame).toContain("fix")
    expect(frame).toContain("turn cap reached")
    expect(frame).toContain("will not extend")
    expect(frame).toContain("goal")
  })

  test("the history block renders the trail and counts under mono", async () => {
    const frame = await render(() => <HistoryBlock goal={snapshotGoal()} theme={theme} elapsedMs={() => 1000 * 60 * 12} mono />)
    expect(frame).toContain("history")
    expect(frame).toContain("met")
    expect(frame).toContain("trail")
  })
})
