import { For, Show, createSignal } from "solid-js"
import type { JSX } from "@opentui/solid"
import { truncate } from "../../../core/ui/format.ts"
import { stateAccentColor, isRetryStuck } from "../../../core/ui/hud.ts"
import { type GoalSnapshot } from "../../../core/foundation/types.ts"
import { LABEL } from "../../../core/telemetry/history.ts"
import { Affordance } from "../../affordance.tsx"
import { logUiError } from "../../app-helpers.ts"
import type { HistoryTheme } from "../../history/index.tsx"
import { FOREIGN_ROWS_VISIBLE, foreignLiveRows } from "./helpers.ts"

/**
 * elsewhere — live goals held by other sessions in this directory. Switching sessions is the host's
 * business, so with no handler rows paint inert and carry no key chords; when the host wires
 * onViewTranscript a left-click asks the host's router to open that session's transcript route and
 * the row carries an always-mounted `→ transcript` affordance cell. Live means the same
 * predicate the controller and the store use (active | paused) — failed/cleared are terminal, never listed.
 */
export const ElsewhereBlock = (props: {
  overview: boolean
  noticeOthersStale?: () => boolean
  others?: readonly GoalSnapshot[]
  ownSessionID: string | undefined
  theme: HistoryTheme
  mono: boolean
  ascii: boolean
  sessionLabel?: (sessionID: string) => string
  onViewTranscript?: (sessionID: string) => void
  expandedOthers?: () => boolean
  onToggleExpandedOthers?: () => void
}): JSX.Element => {
  const OTHERS_VISIBLE = FOREIGN_ROWS_VISIBLE
  const OTHERS_CONDITION_MAX = 34
  const OTHERS_TAG_MAX = 12
  /** Fixed cell width for the state column so rows align when goals pile up. */
  const OTHERS_STATE_MAX = 7
  const label = (text: string) => (
    <text fg={props.theme.text.faint} flexShrink={0} width={LABEL}>
      {text}
    </text>
  )
  const sessionTag = (sessionID: string): string => {
    const label = props.sessionLabel?.(sessionID) ?? sessionID
    // Width-aware: OTHERS_TAG_MAX counts cells, not UTF-16 code units — a CJK label measured in code units blew the 12-cell tag column and bisected surrogate pairs.
    return truncate(label, OTHERS_TAG_MAX)
  }
  const otherStateLabel = (other: GoalSnapshot): string => truncate(other.status, OTHERS_STATE_MAX)
  const othersLive = () => {
    const rows = foreignLiveRows(props.others, props.ownSessionID)
    return rows.length > 0 ? rows : undefined
  }
  const [othersHovered, setOthersHovered] = createSignal<string | null>(null)
  const [localOthersExpanded, setLocalOthersExpanded] = createSignal(false)
  const [foldHovered, setFoldHovered] = createSignal(false)
  // Controlled when the caller passes `expandedOthers` (the dialog keymap drives it so the `m` chord
  // and the fold row flip the same flag); local state otherwise. Same contract as the rail's fold.
  const othersExpanded = () => props.expandedOthers?.() ?? localOthersExpanded()
  const toggleOthersExpanded = () => {
    try {
      if (props.onToggleExpandedOthers) return props.onToggleExpandedOthers()
      setLocalOthersExpanded((v) => !v)
    } catch (error) {
      logUiError("toggle elsewhere failed", error)
    }
  }
  return (
    <Show when={props.overview}>
      <Show when={props.noticeOthersStale?.()}>
        <text wrapMode="word" fg={props.theme.text.faint}>{"elsewhere unavailable - last known other sessions shown"}</text>
      </Show>
      {/* elsewhere — live goals held by OTHER sessions in this directory; read-only awareness, the host owns session switching, so rows carry no handlers. Overview only; the ledger is a history-focus view, the dossier is the record, whole */}
      <Show when={othersLive()}>
        {(rows) => (
          <box flexDirection="column">
            <box flexDirection="row" gap={2}>
              {label("elsewhere")}
              <text fg={props.theme.text.faint} wrapMode="word" flexGrow={1}>
                {`${rows().length} other session${rows().length === 1 ? "" : "s"} holding live goals${props.onViewTranscript ? " · click a row to open its transcript" : ""}`}
              </text>
            </box>
            <For each={othersExpanded() ? rows() : rows().slice(0, OTHERS_VISIBLE)}>
              {(other, index) => {
                const jump = props.onViewTranscript
                const hovered = () => othersHovered() === other.sessionID
                // Digits ride the keyboard twin contract: rows 1-4 (the chord cap) paint one, beyond the cap paints none — paint order is the contract.
                const digit = () => (index() < FOREIGN_ROWS_VISIBLE ? index() + 1 : undefined)
                return (
                <box flexDirection="row" gap={2} onMouseUp={jump ? (event) => { if (event.button !== 0) return; event.stopPropagation(); try { jump(other.sessionID) } catch (error) { logUiError("open elsewhere transcript failed", error) } } : undefined} onMouseOver={jump ? () => setOthersHovered(other.sessionID) : undefined} onMouseOut={jump ? () => setOthersHovered(null) : undefined}>
                  {jump && digit() !== undefined ? (
                    // The keyboard twin: while the chord route is wired, digits 1-4 in the dialog keymap jump to this row's transcript — the digit says so. Rows past the chord cap paint none.
                    <text wrapMode="none" flexShrink={0} fg={props.theme.text.faint} width={LABEL}>
                      {digit()}
                    </text>
                  ) : (
                    label("")
                  )}
                  <text wrapMode="none" flexShrink={0} fg={stateAccentColor(props.theme, other.status, isRetryStuck(other), props.mono)}>
                    {props.mono ? (other.status === "active" ? "*" : "|") : other.status === "active" ? "●" : "‖"}
                  </text>
                  <text wrapMode="none" flexShrink={0} width={OTHERS_TAG_MAX} fg={props.theme.text.muted}>
                    {sessionTag(other.sessionID)}
                  </text>
                  <text wrapMode="none" flexShrink={0} width={OTHERS_STATE_MAX} fg={props.theme.text.faint}>
                    {otherStateLabel(other)}
                  </text>
                  <text wrapMode="none" flexGrow={1} fg={props.theme.text.muted}>
                    {truncate(other.condition.replace(/\s+/g, " ").trim(), OTHERS_CONDITION_MAX, props.ascii ? "..." : "\u2026")}
                  </text>
                  {jump !== undefined ? (
                    <Affordance theme={props.theme} mono={() => props.mono} verb={props.ascii ? "-> transcript" : "\u2192 transcript"} hovered={hovered()} width={13} />
                  ) : null}
                </box>
                )
              }}
            </For>
            <Show when={rows().length > OTHERS_VISIBLE}>
              <box flexDirection="row" gap={2} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); toggleOthersExpanded() }} onMouseOver={() => setFoldHovered(true)} onMouseOut={() => setFoldHovered(false)}>
                {label("")}
                {/* click-to-expand, the rail-fold grammar: collapsed `+N more` expands the block in-flow; expanded folds back to the chord cap. Mouse-first — the hidden sessions are one click away; the `m` chord (dialog keymap, wired by the host) is the keyboard twin. */}
                <text wrapMode="none" fg={props.theme.text.muted}>
                  {othersExpanded() ? `fold to ${FOREIGN_ROWS_VISIBLE}` : `+${rows().length - OTHERS_VISIBLE} more`}
                </text>
                <Affordance theme={props.theme} mono={() => props.mono} verb={props.onToggleExpandedOthers ? "click · m" : "click"} hovered={foldHovered()} width={9} />
              </box>
            </Show>
          </box>
        )}
      </Show>
    </Show>
  )
}
