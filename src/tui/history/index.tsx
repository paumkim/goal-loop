/**
 * Goal-history rendering for the `/goal` detail dialog: last verdict glyph, totals (evaluated turns,
 * elapsed), per-turn verdict counts and the evaluator verdict trail. Presentational only; every value
 * derives from the live `GoalSnapshot`. Theme tokens only — no borders, no hardcoded RGBA, no absolute
 * positioning. Pure layout math lives in `src/core/telemetry/history.ts` (unit-tested).
 */
import { TextAttributes, type ColorInput } from "@opentui/core"
import { For, Show, createSignal, onCleanup } from "solid-js"
import type { JSX } from "@opentui/solid"
import { LABEL, lastVerdict, relativeTime, trailWindow, verdictCounts, verdictEntryGlyph, verdictStreak } from "../../core/telemetry/history.ts"
import { formatCost, formatDurationCoarse, truncate } from "../../core/ui/format.ts"
import { verdictEntryAccentColor, motionDisabled } from "../../core/ui/hud.ts"
import type { GoalSnapshot, VerdictEntry } from "../../core/foundation/types.ts"
import { Affordance } from "../affordance.tsx"
import { COPY_ACK_MS } from "../constants.ts"
import { logUiError } from "../app-helpers.ts"

/**
 * Stable identity for a verdict row's hover/copy state. Two verdicts can share a `at` timestamp, so
 * keying on `at` alone makes their affordances light up together; the rendered index disambiguates.
 */
export const verdictRowKey = (entry: Pick<VerdictEntry, "at">, index: number): string => `${entry.at}:${index}`

/** Structural subset of the host's ResolvedTheme this component needs; anything ColorInput-typed fits (RGBA or hex string). */
export interface HistoryTheme {
  readonly text: {
    readonly base: ColorInput
    readonly muted: ColorInput
    readonly faint: ColorInput
    readonly feedback: {
      readonly info: { readonly base: ColorInput }
      readonly warning: { readonly base: ColorInput }
      /** Present on the real theme; optional so minimal test themes still fit. Falls back to warning. */
      readonly error?: { readonly base: ColorInput }
      /** Present on many host themes; optional so minimal test themes fit. Falls back to info (the prior paint). */
      readonly success?: { readonly base: ColorInput }
    }
  }
}

const WHY_LIMIT = 3
const WHY_REASON_MAX = 400

const label = (theme: HistoryTheme, text: string) => (
  <text fg={theme.text.faint} flexShrink={0} width={LABEL}>
    {text}
  </text>
)

// Spend attribution: the why ledger stamps the per-turn delta on each verdict. Render the cost only.
// Omitted when the host could not measure (or the turn cost nothing).
const spendSuffix = (entry: { spend?: { readonly cost: number } }) => (entry.spend && entry.spend.cost > 0 ? ` · ${formatCost(entry.spend.cost)}` : "")
const shaSuffix = (entry: { sha?: string }) => (entry.sha ? ` · ${entry.sha.slice(0, 7)}` : "")

/**
 * The why ledger: at most the three most recent verdicts whose reason text is non-empty,
 * oldest first (the trail's own direction). One block per verdict: a short furniture row
 * (glyph, verdict word, turn, relative time, the commit sha the verdict landed on when the
 * host stamped one) and the reason on its own row below it, spanning the full content width
 * like a rail summary. The old inline layout pinned the reason to a far-right column sized to
 * the widest furniture cell, so a long reason wrapped in a narrow strip and left a blank slab
 * across the left half of the dialog. Click-to-copy when the caller wires onCopyReason; an
 * always-mounted affordance cell sits on the short furniture row so the reason owns every
 * cell to the right edge (the grammar shared with the condition/reason rows). The
 * copied acknowledgment rides that furniture row for a beat.
 */
const WhyLedger = (props: {
  theme: HistoryTheme
  history: readonly VerdictEntry[]
  mono?: boolean
  ascii?: () => boolean
  onCopyReason?: (reason: string) => void
  nowMs?: () => number
}): JSX.Element => {
  const theme = () => props.theme
  const mono = () => props.mono === true
  const ascii = () => (props.ascii?.() === true) || motionDisabled(process.env)
  const [hovered, setHovered] = createSignal<string | null>(null)
  const [copied, setCopied] = createSignal<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  const copy = (entry: VerdictEntry, key: string) => {
    if (!props.onCopyReason) return
    try {
      props.onCopyReason(entry.reason)
      setCopied(key)
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setCopied(null), COPY_ACK_MS)
    } catch (error) {
      // Best-effort copy; the fault still reaches the host log.
      logUiError("history copy reason failed", error)
    }
  }
  onCleanup(() => {
    if (timer) clearTimeout(timer)
  })
  const rows = () => props.history.filter((entry) => entry.reason.trim().length > 0).slice(-WHY_LIMIT)
  const now = () => props.nowMs?.() ?? Date.now()
  const furniture = (entry: VerdictEntry) => `${entry.verdict.replace("_", " ")} · turn ${entry.turn} · ${relativeTime(entry.at, now())}${shaSuffix(entry)}${spendSuffix(entry)}`
  return (
    <Show when={rows().length > 0}>
      <For each={rows()}>
        {(entry, index) => {
          const key = verdictRowKey(entry, index())
          const interactive = props.onCopyReason !== undefined
          return (
            <box flexDirection="column" gap={0} onMouseUp={interactive ? (event) => { if (event.button !== 0) return; event.stopPropagation(); copy(entry, key) } : undefined} onMouseOver={interactive ? () => setHovered(key) : undefined} onMouseOut={interactive ? () => setHovered(null) : undefined}>
              {/* furniture stays on its own short row — the verdict word, turn and time are metadata, not a column that squeezes the reason. The copy affordance rides this row so the reason below owns every cell to the right edge. */}
              <box flexDirection="row" gap={2}>
                {label(theme(), index() === 0 ? "why" : "")}
                <text wrapMode="none" flexShrink={0} fg={verdictEntryAccentColor(theme(), entry, mono())} attributes={TextAttributes.BOLD}>
                  {verdictEntryGlyph(entry, ascii())}
                </text>
                <text wrapMode="none" flexShrink={0} fg={theme().text.muted}>
                  {furniture(entry)}
                </text>
                <box flexGrow={1} />
                {interactive ? <Affordance theme={theme()} mono={mono} verb="copy" hovered={hovered() === key} ack={copied() === key ? (ascii() ? "+ copied" : "✓ copied") : null} /> : null}
              </box>
              {/* the reason fills the width under a blank label gutter, like a rail summary: no far-right strip, no blank slab underneath, no affordance reserve. */}
              <box flexDirection="row" gap={2}>
                {label(theme(), "")}
                <text wrapMode="word" flexGrow={1} fg={theme().text.base}>
                  {truncate(entry.reason, WHY_REASON_MAX, ascii() ? "..." : "\u2026")}
                </text>
              </box>
            </box>
          )
        }}
      </For>
    </Show>
  )
}

const VerdictTrail = (props: { theme: HistoryTheme; history: readonly VerdictEntry[]; mono?: boolean; ascii?: () => boolean; onCopyReason?: (reason: string) => void; nowMs?: () => number; dropped?: number }): JSX.Element => {
  const mono = () => props.mono === true
  const ascii = () => (props.ascii?.() === true) || motionDisabled(process.env)
  // Retention cap: when earlier verdicts were dropped from the record, the trail is a window, not the whole story — the caption says so.
  const dropped = () => props.dropped ?? 0
  const trail = () => trailWindow(props.history, 24)
  const total = () => trail().total + dropped()
  // The timeline is a control, not a picture: clicking a dot copies that turn's exact evaluator
  // reason. Dots without a reason (or without the host wiring) stay inert pictures.
  const [copiedTurn, setCopiedTurn] = createSignal<number | null>(null)
  let copiedTimer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    if (copiedTimer) clearTimeout(copiedTimer)
  })
  const interactive = () => props.onCopyReason !== undefined
  const copyAt = (entry: VerdictEntry) => {
    if (!props.onCopyReason || entry.reason.trim().length === 0) return
    try {
      props.onCopyReason(entry.reason)
      setCopiedTurn(entry.turn)
      if (copiedTimer) clearTimeout(copiedTimer)
      copiedTimer = setTimeout(() => setCopiedTurn(null), COPY_ACK_MS)
    } catch (error) {
      // Best-effort copy; the fault still reaches the host log.
      logUiError("history trail copy failed", error)
    }
  }
  const copyHint = (entry: VerdictEntry): boolean => entry.reason.trim().length > 0
  return (
    <Show when={trail().shown.length > 0}>
      <box flexDirection="column" gap={0}>
        <box flexDirection="row" gap={2}>
          {label(props.theme, "trail")}
          <box flexDirection="row" flexShrink={0}>
            <For each={trail().shown}>{(entry) => {
              const copyable = interactive() && copyHint(entry)
              return (
                <box flexDirection="row" onMouseUp={copyable ? (event) => { if (event.button !== 0) return; event.stopPropagation(); copyAt(entry) } : undefined}>
                  <text wrapMode="none" fg={verdictEntryAccentColor(props.theme, entry, mono())}>{verdictEntryGlyph(entry, ascii())}</text>
                </box>
              )
            }}</For>
          </box>
          <text wrapMode="none" fg={props.theme.text.muted} flexShrink={0}>
            {" "}
            {trail().shown.length} of {total()} verdict{total() === 1 ? "" : "s"}{dropped() > 0 ? ` · ${dropped()} older dropped (retention cap)` : ""}
            {(() => {
              const t = copiedTurn()
              return t === null ? "" : (ascii() ? ` · turn ${t} · + copied` : ` · turn ${t} · ✓ copied`)
            })()}
          </text>
        </box>
        <WhyLedger theme={props.theme} history={props.history} mono={props.mono} ascii={props.ascii} onCopyReason={props.onCopyReason} nowMs={props.nowMs} />
      </box>
    </Show>
  )
}

/**
 * Compact history block for a `/goal`: last verdict glyph, totals (evaluated turns, elapsed),
 * per-turn verdict counts, then the shared verdict trail. With no verdicts yet it degrades to a
 * single "no verdicts yet" line plus elapsed.
 */
export const HistoryBlock = (props: {
  goal: GoalSnapshot
  theme: HistoryTheme
  /** Live extrapolated elapsed time in ms. Getter form so it stays reactive. */
  elapsedMs: () => number
  /** Reference clock for the relative-time labels in the why ledger. Getter form so it stays reactive; defaults to Date.now(). */
  nowMs?: () => number
  /** Reduced-color surface (NO_COLOR / TERM=dumb): drop chromatic accents; weight and glyphs carry meaning. */
  mono?: boolean
  /** When set, clicking a why-ledger row copies that verdict's raw reason. The reason carries an always-mounted affordance cell. */
  onCopyReason?: (reason: string) => void
  /** Applied to the root box. The dialog passes -1 to cancel the one-row gap the content column leaves above the section (the gap stays 1 — only this box pulls up). */
  marginTop?: number
}): JSX.Element => {
  const theme = () => props.theme
  const mono = () => props.mono === true
  const nowMs = () => props.nowMs?.() ?? Date.now()
  const ascii = () => motionDisabled(process.env) || mono()
  const history = () => props.goal.history ?? []
  const counts = () => verdictCounts(history())
  const last = () => lastVerdict(history())
  const streak = () => verdictStreak(history())
  const streakSuffix = () => {
    const s = streak()
    // Retention cap: when the whole retained window is one verdict and older entries were dropped, the streak is a lower bound, not an exact count.
    const lowerBound = (props.goal.historyDropped ?? 0) > 0 && s.count >= history().length
    return s.count >= 2 && s.verdict ? ` · ${lowerBound ? "at least " : ""}${s.count}x ${s.verdict.replace("_", " ")} in a row` : ""
  }
  const elapsed = () => formatDurationCoarse(props.elapsedMs())
  const countsText = () => {
    const c = counts()
    const parts = [`${c.met} met`, `${c.not_met} not_met`]
    if (c.impossible > 0) parts.push(`${c.impossible} impossible`)
    if ((props.goal.historyDropped ?? 0) > 0) parts.push("retained turns only")
    return parts.join(" · ")
  }
  return (
    <box flexDirection="column" gap={0} marginTop={props.marginTop}>
      <box flexDirection="row" gap={2}>
        {label(theme(), "history")}
        <Show
          when={last()}
          fallback={
            <text wrapMode="none" fg={theme().text.faint}>
              no verdicts yet · {elapsed()} elapsed
            </text>
          }
        >
          {(entry) => (
            <box flexDirection="row" gap={2} flexGrow={1}>
              <text wrapMode="none" flexShrink={0} fg={verdictEntryAccentColor(theme(), entry(), mono())} attributes={TextAttributes.BOLD}>
                {verdictEntryGlyph(entry(), ascii())}
              </text>
              <text wrapMode="word" fg={theme().text.base} flexGrow={1}>
                {`last ${entry().verdict.replace("_", " ")} (turn ${entry().turn}) · ${props.goal.turns} turn${props.goal.turns === 1 ? "" : "s"} · ${countsText()} · ${elapsed()} elapsed${streakSuffix()}`}
              </text>
            </box>
          )}
        </Show>
      </box>
      <VerdictTrail theme={theme()} history={history()} mono={mono()} ascii={ascii} onCopyReason={props.onCopyReason} nowMs={nowMs} dropped={props.goal.historyDropped} />
    </box>
  )
}
