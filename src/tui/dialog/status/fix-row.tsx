import type { JSX } from "@opentui/solid"
import { fixAccentColor } from "../../../core/ui/hud.ts"
import { LABEL } from "../../../core/telemetry/history.ts"
import type { HistoryTheme } from "../../history/index.tsx"

/**
 * The failure-first row, extracted so the overview and the ledger tab paint the identical row from
 * one source. Painted only when a remedy exists (callers gate on it); exact remediation, never a
 * vague warning. On the overview it rides inside the dashboard column between the hint and the verify
 * gate; on the ledger it is the one row the focus view keeps — a failed, paused or stuck goal is never
 * opened onto a tab without its remedy.
 */
export const FixRow = (props: { theme: HistoryTheme; mono: () => boolean; fix: { readonly text: string; readonly tone: "warning" | "error" } }): JSX.Element => (
  <box flexDirection="row" gap={2}>
    <text fg={props.theme.text.faint} flexShrink={0} width={LABEL}>
      fix
    </text>
    <text wrapMode="word" flexGrow={1} fg={fixAccentColor(props.theme, props.fix.tone === "error" ? "error" : "warning", props.mono())}>
      {props.fix.text}
    </text>
  </box>
)
