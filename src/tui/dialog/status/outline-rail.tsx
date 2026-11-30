import { For } from "solid-js"
import type { JSX } from "@opentui/solid"
import { TextAttributes } from "@opentui/core"
import type { DossierOutlineEntry } from "../../../core/evidence/dossier-outline.ts"
import type { HistoryTheme } from "../../history/index.tsx"
import { rowAck } from "./helpers.ts"

/**
 * The outline rail — one chip per `## ` section; left-click quotes that section verbatim. Inert chrome when the
 * host does not wire the callback: no rail, the document paints exactly as before. No hover state — pinned
 * byte-identical resting frame; the clicked chip paints `✓ copied` in place for the acknowledgment window.
 */
export const OutlineRail = (props: {
  outline: readonly DossierOutlineEntry[]
  copied: string | null
  failed: string | null
  ascii: boolean
  theme: HistoryTheme
  onCopySection: (entry: DossierOutlineEntry) => void
}): JSX.Element => (
  <box flexDirection="column" gap={0} flexShrink={0} width={14}>
    <For each={props.outline}>{(entry) => {
      const ack = () => rowAck(`section:${entry.id}`, props.copied, props.failed, props.ascii ? "+ copied" : "✓ copied")
      return (
        <box flexDirection="row" gap={1} flexShrink={0} width={14} onMouseUp={(event) => { if (event.button !== 0) return; event.stopPropagation(); props.onCopySection(entry) }}>
          <text wrapMode="none" fg={ack() !== null ? props.theme.text.base : props.theme.text.faint} attributes={ack() !== null ? TextAttributes.BOLD : undefined}>
            {ack() ?? entry.label}
          </text>
        </box>
      )
    }}</For>
  </box>
)
