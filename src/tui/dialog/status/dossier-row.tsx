import type { JSX } from "@opentui/solid"
import { TextAttributes, type ColorInput } from "@opentui/core"
import { segmentLine } from "../../../core/ui/find.ts"
import type { DossierLineKind } from "../../../core/evidence/dossier-view.ts"
import type { HistoryTheme } from "../../history/index.tsx"

/**
 * The dossier view's paint grammar: weight and tone carry meaning, never hue alone; the words are the NO_COLOR
 * contract. Structural markers were lifted by the classifier — what paints here is the record. With a non-blank
 * find query, a matching line paints as segmented text (matches bold in the feedback tone — the NO_COLOR
 * contract is the weight) and a non-matching line demotes to faint wholesale; blank query is byte-identical to
 * the un-searched paint.
 */
export const DossierRow = (props: {
  line: { kind: DossierLineKind; text: string }
  theme: HistoryTheme
  /** The live find query (blank when the bar is closed). */
  query: string
  /** Whether this line matched the live find query (false when blank). */
  matched: boolean
}): JSX.Element => {
  const active = () => props.query.trim().length > 0
  const matchLine = () => active() && props.matched
  const dimmed = () => active() && !matchLine()
  // One text run, finding-aware: the un-searched paint (fg/weight unchanged), the dimmed paint (faint, no weight), or the segmented paint (non-match segments keep their tone, matches ride bold + feedback). The bullet gutter stays faint in every arm.
  const run = (fg: ColorInput, bold: boolean, wrap: "word" | "none", grow?: true): JSX.Element => {
    const normal = bold ? TextAttributes.BOLD : undefined
    return (
      <text
        wrapMode={wrap}
        flexShrink={0}
        flexGrow={grow ? 1 : 0}
        fg={active() && dimmed() ? props.theme.text.faint : fg}
        attributes={active() && dimmed() ? undefined : normal}
      >
        {active() && matchLine()
          ? segmentLine(props.line.text, props.query).map((segment) =>
              segment.match ? <strong>{segment.text}</strong> : segment.text,
            )
          : props.line.text}
      </text>
    )
  }
  switch (props.line.kind) {
    case "title":
      return run(props.theme.text.base, true, "word")
    case "section":
      return run(props.theme.text.base, true, "word")
    case "quote":
      return run(props.theme.text.faint, false, "word")
    case "fence":
      return run(props.theme.text.faint, false, "word")
    case "table":
      // Table rows wrap like every other dossier line: the record is the whole record. The host scrollbox
      // clips horizontally, so nowrap silently dropped the row's right edge on narrow panes.
      return run(props.theme.text.muted, false, "word")
    case "bullet":
      return (
        <box flexDirection="row" gap={1} flexShrink={0}>
          <text wrapMode="none" flexShrink={0} fg={props.theme.text.faint}>{"·"}</text>
          {run(props.theme.text.base, false, "word", true)}
        </box>
      )
    case "blank":
      return (
        <text wrapMode="none" flexShrink={0}>
          {" "}
        </text>
      )
    case "body":
    default:
      return run(props.theme.text.base, false, "word")
  }
}
