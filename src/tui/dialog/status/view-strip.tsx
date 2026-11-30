import type { JSX } from "@opentui/solid"
import { TextAttributes } from "@opentui/core"
import { formatDurationCoarse } from "../../../core/ui/format.ts"
import { stateAccentColor, isRetryStuck, activityWord } from "../../../core/ui/hud.ts"
import { type GoalSnapshot } from "../../../core/foundation/types.ts"
import type { HistoryTheme } from "../../history/index.tsx"

/** The dialog's view tab: `overview` paints the goal's state at a glance; `ledger` the iteration history at full length; `dossier` the whole record as rendered Markdown. */
export type GoalView = "overview" | "ledger" | "dossier"

/**
 * The view strip, rendered inside EACH view branch (the branches unmount and remount the whole subtree on a
 * tab flip, and remounted rows paint correctly — a strip with no remounting sibling co-paints at a stale
 * absolute position after the flip). Painted identically in every view: tabs left, status right. The gapped
 * content column spends no gap row on a sibling above the strip because there is none.
 */
export const ViewStrip = (props: {
  goal: GoalSnapshot
  theme: HistoryTheme
  view: GoalView
  onSelect: (view: GoalView) => void
  elapsedMs: () => number
  mono: boolean
}): JSX.Element => {
  // Terminal states carry the same accents as the HUD card so the dialog header never reads muted-gray on an
  // outcome: achieved reads info, impossible and paused read warning, failed reads error (falling back to
  // warning where the theme has no error token).
  const stateColor = () => (props.goal?.status ? stateAccentColor(props.theme, props.goal.status, isRetryStuck(props.goal), props.mono) : props.theme.text.muted)
  const viewTab = (name: GoalView) => (
    <box
      flexDirection="row"
      onMouseUp={(event) => {
        if (event.button !== 0) return
        event.stopPropagation()
        if (props.view !== name) props.onSelect(name)
      }}
    >
      <text wrapMode="none" fg={props.view === name ? props.theme.text.base : props.theme.text.faint} attributes={props.view === name ? TextAttributes.BOLD : undefined}>
        {name}
      </text>
    </box>
  )
  return (
    /* view tabs — overview (default) is the full dashboard as ever: state at a glance plus everything the bar's level (c) names; ledger is the focus view (strip, the state row and the history, nothing else); dossier is the whole record as rendered Markdown (strip, the state row, the copy row and the document, nothing else). Left click switches (the `t` chord in the keymap is the keyboard twin, host-wired); right/middle inert; the active tab paints base+bold, weight is the NO_COLOR contract. */
    <box flexDirection="row" gap={2}>
      {viewTab("overview")}
      <text wrapMode="none" fg={props.theme.text.faint}>{"·"}</text>
      {viewTab("ledger")}
      <text wrapMode="none" fg={props.theme.text.faint}>{"·"}</text>
      {viewTab("dossier")}
      <box flexGrow={1} />
      <text fg={stateColor()} attributes={TextAttributes.BOLD}>
        {props.goal.status === "active" && isRetryStuck(props.goal) ? "stuck" : props.goal.status}
      </text>
      <text fg={props.theme.text.muted}>
        {formatDurationCoarse(props.elapsedMs())} · {props.goal.turns} turn{props.goal.turns === 1 ? "" : "s"}
        {/* Name the hidden activity at this zoom too: judge check, a delegated wait with its child count,
            a queued steer in the host inbox, or a stuck retry. An ordinary active goal adds nothing. */}
        {props.goal.evaluating || props.goal.waiting || props.goal.queued || isRetryStuck(props.goal) ? ` · ${activityWord(props.goal)}` : ""}
      </text>
    </box>
  )
}
