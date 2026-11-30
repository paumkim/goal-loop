import { Show } from "solid-js"
import type { JSX } from "@opentui/solid"
import { TextAttributes, type InputRenderable } from "@opentui/core"
import { matchLabel } from "../../../core/ui/find.ts"
import { LABEL } from "../../../core/telemetry/history.ts"
import type { HistoryTheme } from "../../history/index.tsx"

/**
 * The dossier's live spotlight. Mouse-first: a `find` row toggles the find bar (an inline input, a running count,
 * and a close button); closing unmounts the bar and resets the query, so a stale query can never ride a hidden
 * bar. No chord, no footer furniture; the row is the discovery surface.
 */
export const FindBar = (props: {
  open: boolean
  hovered: boolean
  closeHovered: boolean
  count: number
  theme: HistoryTheme
  mono: boolean
  onToggle: () => void
  onClose: () => void
  setHovered: (hovered: boolean) => void
  setCloseHovered: (hovered: boolean) => void
  setQuery: (query: string) => void
  setRef: (el: InputRenderable) => void
}): JSX.Element => {
  const label = (text: string) => (
    <text fg={props.theme.text.faint} flexShrink={0} width={LABEL}>
      {text}
    </text>
  )
  return (
    <>
      {/* the find row — the dossier's live spotlight. One click opens the bar (an inline input, a running count, and a close button); one click closes it and resets the query. Mouse-first, no chord — the row is the discovery surface */}
      {/* zIndex 1 — the sibling dossier rows above mount after this one in the hit grid's claim order and their text rects spill one cell past their painted line, shadowing this row's cells. The hit grid awards a cell to the last render pass over it, so this row sorts last on purpose */}
      <box flexDirection="row" gap={2} zIndex={1} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); props.onToggle() }} onMouseOver={() => props.setHovered(true)} onMouseOut={() => props.setHovered(false)}>
        {label("find")}
        <text wrapMode="word" flexGrow={1} fg={props.open || props.hovered ? props.theme.text.base : props.theme.text.faint}>
          {props.open ? "hide find" : "find in the record"}
        </text>
      </box>
      <Show when={props.open}>
        <box flexDirection="row" gap={2}>
          {label("query")}
          <input ref={(el) => props.setRef(el)} flexGrow={1} placeholder="type to find..." onInput={(value: string) => props.setQuery(value)} />
          <text wrapMode="none" flexShrink={0} fg={props.count > 0 ? props.theme.text.base : props.theme.text.faint} attributes={props.count > 0 ? TextAttributes.BOLD : undefined}>
            {matchLabel(props.count)}
          </text>
          <box flexDirection="row" onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); props.onClose() }} onMouseOver={() => props.setCloseHovered(true)} onMouseOut={() => props.setCloseHovered(false)}>
            <text wrapMode="none" fg={props.closeHovered ? props.theme.text.base : props.theme.text.muted} attributes={props.closeHovered && props.mono ? TextAttributes.BOLD : undefined}>close</text>
          </box>
        </box>
      </Show>
    </>
  )
}
