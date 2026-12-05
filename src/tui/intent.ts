import { cellWidth } from "../core/ui/format.ts"
import { waitingOnSubagents } from "../core/ui/hud.ts"
import type { GoalSnapshot } from "../core/foundation/types.ts"

/**
 * Live activity icons for the ambient pill — pure data, no I/O, no theme, no host types, so the mapping
 * is unit-testable headlessly. Split out of the TUI entry into its own module so the mapping can be tested
 * without loading the component; the compiled TUI bundles this module the same way it bundled the entry.
 *
 * Two arms, mirroring the HUD's other glyph families:
 *   - `nerd` is the Nerd Font glyph (Unicode Private Use Area). It needs a patched font to render; without
 *     one the host paints tofu. The caller chooses this arm; nothing auto-detects fonts.
 *   - `ascii` is the portable arm, used under reduced color (NO_COLOR / TERM=dumb): strictly ASCII so it
 *     survives every terminal, with done/error demoted to `+` / `x` like the HUD's terminal acknowledgments.
 *
 * The original snippet carried a raw `\x1b[38;5;N m` per intent. Those codes are deliberately absent:
 * goal-loop paints through host theme tokens and drops every chromatic accent under NO_COLOR, so raw ANSI
 * would break theming. `intentAccent` returns a theme-token *key* instead; the renderer resolves it.
 */

export type AgentIntent =
  | "thinking"
  | "reading"
  | "writing"
  | "executing"
  | "web"
  | "memory"
  | "waiting"
  | "done"
  | "error"
  | "delegating"

interface IntentVisual {
  readonly nerd: string
  readonly ascii: string
  readonly label: string
}

/** One intent per row; the nerd codepoints are the exact glyphs from the design snippet. */
export const AGENT_ICONS: Record<AgentIntent, IntentVisual> = {
  thinking:  { nerd: "\udb81\udea9", ascii: "*", label: "Thinking" },
  reading:   { nerd: "\udb80\ude1e", ascii: "?", label: "Reading" },
  writing:   { nerd: "\udb80\udfeb", ascii: "~", label: "Editing" },
  executing: { nerd: "\uf489",       ascii: "$", label: "Running" },
  web:       { nerd: "\udb81\udd9f", ascii: "@", label: "Fetching" },
  memory:    { nerd: "\udb80\udeda", ascii: "#", label: "Context" },
  waiting:   { nerd: "\udb80\udfe4", ascii: "!", label: "Approval" },
  done:      { nerd: "\udb80\udd2c", ascii: "+", label: "Done" },
  error:     { nerd: "\udb80\udd56", ascii: "x", label: "Failed" },
  // The parent handing work to a background subagent/shell. `task` is the host's tool name for a
  // delegated child; showing it as "thinking" hid the one activity that most changes what the user
  // should expect (the parent will go quiet while the child runs, and the verdict is deferred).
  delegating: { nerd: "\uf0c0",       ascii: "&", label: "Delegating" },
} as const

/** Tool-name → intent. Order matters: the first matching family wins. Case-insensitive; unknown names think. */
const READ = /read|grep|find|ls|cat|glob|inspect/
const WRITE = /write|edit|patch|replace|create|delete/
const EXEC = /bash|exec|run|shell|test|build/
const WEB = /web|search|fetch|curl|http|scrape/
const MEMORY = /memory|rag|embed|compact|history/
const DELEGATE = /task|subagent|delegate|spawn|agent/

export const resolveToolIntent = (toolName: string): AgentIntent => {
  const name = typeof toolName === "string" ? toolName.toLowerCase() : ""
  if (DELEGATE.test(name)) return "delegating"
  if (READ.test(name)) return "reading"
  if (WRITE.test(name)) return "writing"
  if (EXEC.test(name)) return "executing"
  if (WEB.test(name)) return "web"
  if (MEMORY.test(name)) return "memory"
  return "thinking"
}

/** The leading cell for an intent. Unknown intents fall back to thinking rather than painting nothing. */
export const intentGlyph = (intent: AgentIntent, ascii: boolean = false): string =>
  (AGENT_ICONS[intent] ?? AGENT_ICONS.thinking)[ascii ? "ascii" : "nerd"]

/**
 * Split a rendered pill line into its leading cell and the remainder, substituting an intent glyph for
 * the cell the HUD painted. All HUD glyphs are BMP (one UTF-16 unit) and every nerd glyph is one PUA cell,
 * so `slice(1)` never splits a surrogate pair and the caret/pinned-condition budget math is unchanged.
 */
export const withIntentGlyph = (text: string, intent: AgentIntent, ascii: boolean = false): { readonly glyph: string; readonly rest: string } => ({
  glyph: intentGlyph(intent, ascii),
  rest: text.slice(1),
})

/**
 * The readable activity word that rides the pill beside its leading icon. Derived from the icon's own
 * label so the glyph and the word can never drift apart; the label is the one place a human can tell
 * "reading" from "thinking" when the font is plain ASCII and color is off.
 */
export const intentWord = (intent: AgentIntent): string =>
  (AGENT_ICONS[intent] ?? AGENT_ICONS.thinking).label.toLowerCase()

/** Cells the activity word claims from the pill budget: the word plus its leading and trailing spaces. */
export const activityBadgeCells = (intent: AgentIntent): number =>
  cellWidth(` ${intentWord(intent)} `)

/** Theme-token key for the glyph's accent. The renderer resolves the key; no raw color escapes this module. */
export const intentAccent = (intent: AgentIntent): "muted" | "info" | "warning" | "error" | "success" => {
  switch (intent) {
    case "reading":
    case "web":
    case "delegating": return "info"
    case "writing":
    case "executing":
    case "waiting": return "warning"
    case "done": return "success"
    case "error": return "error"
    default: return "muted"
  }
}

/**
 * A host event reduced to the one thing the pill cares about: which activity is happening right now.
 * The TUI layer translates the typed event stream into these signals; the fold below stays pure so the
 * lifecycle — including long-running tools and parallel calls — is testable without a host or a timer.
 */
export type IntentSignal =
  | { readonly type: "tool-input"; readonly sessionID: string; readonly callID: string; readonly name: string }
  | { readonly type: "tool-progress"; readonly sessionID: string; readonly callID: string }
  | { readonly type: "tool-success" | "tool-failed"; readonly sessionID: string; readonly callID: string }
  | { readonly type: "permission-asked" | "permission-replied"; readonly sessionID: string }
  | { readonly type: "execution-started" | "execution-succeeded" | "execution-failed" | "execution-interrupted"; readonly sessionID: string }

/** Per-session live activity: running tools keyed by call id, plus one transient approval/outcome notice. */
export interface ToolActivity {
  readonly calls: Readonly<Record<string, AgentIntent>>
  readonly notice: AgentIntent | undefined
}

export const NO_ACTIVITY: ToolActivity = { calls: {}, notice: undefined }
export type ActivityMap = Readonly<Record<string, ToolActivity>>

/**
 * Fold one signal into the activity map. Insertion order is meaningful: `Object.keys` yields the calls in
 * the order they started, so the newest still-running tool wins on the pill. Completion events remove that
 * call, which lets the icon fall back to the next running tool — or to the breath when none is left.
 */
export const applyIntentSignal = (map: ActivityMap, signal: IntentSignal): ActivityMap => {
  const current = map[signal.sessionID] ?? NO_ACTIVITY
  let next: ToolActivity
  switch (signal.type) {
    case "tool-input":
      next = { calls: { ...current.calls, [signal.callID]: resolveToolIntent(signal.name) }, notice: undefined }
      break
    case "tool-progress":
      // A progress beat means the tool is still doing work. If the TUI mounted mid-call we never saw its
      // name, but "executing" is a truthful fallback for an in-flight tool of unknown family.
      next = signal.callID in current.calls
        ? current
        : { calls: { ...current.calls, [signal.callID]: "executing" }, notice: current.notice }
      break
    case "tool-success": {
      if (!(signal.callID in current.calls)) { next = current; break }
      const calls = { ...current.calls }
      delete calls[signal.callID]
      next = { calls, notice: current.notice }
      break
    }
    case "tool-failed": {
      const calls = { ...current.calls }
      delete calls[signal.callID]
      next = { calls, notice: "error" }
      break
    }
    case "permission-asked":
      next = { calls: current.calls, notice: "waiting" }
      break
    case "permission-replied":
      next = current.notice === "waiting" ? { calls: current.calls, notice: undefined } : current
      break
    case "execution-started":
      next = { calls: {}, notice: "thinking" }
      break
    case "execution-succeeded":
      next = { calls: {}, notice: "done" }
      break
    case "execution-failed":
      next = { calls: {}, notice: "error" }
      break
    case "execution-interrupted":
      next = NO_ACTIVITY
      break
  }
  if (next === current) return map
  // An entry with no running calls and no notice paints exactly like an absent one, so drop it
  // instead of keeping it: sessions come and go, and the map must not grow by one per session seen.
  if (next.notice === undefined && Object.keys(next.calls).length === 0) {
    if (!(signal.sessionID in map)) return map
    const pruned = { ...map }
    delete pruned[signal.sessionID]
    return pruned
  }
  return { ...map, [signal.sessionID]: next }
}

/** The icon to paint: an explicit notice (approval/outcome) outranks the newest still-running tool. */
export const intentForActivity = (activity: ToolActivity | undefined): AgentIntent | undefined => {
  if (!activity) return undefined
  if (activity.notice) return activity.notice
  const ids = Object.keys(activity.calls)
  const newest = ids[ids.length - 1]
  return newest === undefined ? undefined : activity.calls[newest]
}

/**
 * The pill's one activity-intent derivation, shared by the glyph, the word, the accent and the cell
 * budget so they can never disagree. A parent with delegated workers pending wears `delegating` even
 * while its heartbeats keep the goal's state word `active`, and even when a just-returned subagent tool
 * left a transient `done` notice: the outstanding wait is the story, not the last result. A plain active
 * goal falls straight through to the tool-derived intent, unchanged.
 */
export const pillActivityIntent = (live: AgentIntent | undefined, snapshot: GoalSnapshot | undefined): AgentIntent | undefined =>
  snapshot !== undefined && waitingOnSubagents(snapshot) ? "delegating" : live

/**
 * How long a transient outcome notice (thinking / done / error / approval) rides the pill before it fades.
 * An in-flight tool is NOT on this timer: its icon lives on the host's tool-result lifecycle instead —
 * armed by `tool-input` and retired by `tool-success` / `tool-failed`. A delegated `task` can stay pending
 * for minutes while its child prepares, and the pill must keep naming that work instead of falling back
 * to the "goal active" breath before a single tool result has been emitted.
 */
export const INTENT_TTL_MS = 4_000

/**
 * Fade a session's transient notice without touching its in-flight calls. Pure so the timer contract is
 * testable headlessly: a delegated call's icon survives every expiry beat until its actual result lands.
 * When no calls remain either, the faded entry is dropped rather than kept as an empty shell.
 */
export const fadeNotice = (map: ActivityMap, sessionID: string): ActivityMap => {
  const current = map[sessionID]
  if (current === undefined || current.notice === undefined) return map
  if (Object.keys(current.calls).length === 0) {
    const pruned = { ...map }
    delete pruned[sessionID]
    return pruned
  }
  return { ...map, [sessionID]: { calls: current.calls, notice: undefined } }
}

/**
 * Drop activity entries whose session is not in the known-session set. An in-flight-only entry has
 * no fade timer, so a dropped host terminal event (the failure the reconnect catch-up and the
 * stale-chrome tick already defend against) would strand it — and its icon — for the life of the
 * TUI. A session with no entries-cache entry can never paint an icon (the pill requires an active
 * goal from that cache), so pruning it loses nothing paintable; the next tool signal re-creates
 * the entry. Returns the same reference when nothing is pruned, so the tick does not re-render.
 */
export const pruneActivityMapToKnownSessions = (
  map: ActivityMap,
  knownSessions: Readonly<Record<string, unknown>>,
): ActivityMap => {
  let pruned: Record<string, ToolActivity> | undefined
  for (const sessionID of Object.keys(map)) {
    if (sessionID in knownSessions) continue
    pruned ??= { ...map }
    delete pruned[sessionID]
  }
  return pruned ?? map
}

/** Signals that arm a transient notice. Everything else describes a call that lives until its own result. */
export const NOTICE_SIGNALS: ReadonlySet<IntentSignal["type"]> = new Set([
  "permission-asked",
  "execution-started",
  "execution-succeeded",
  "execution-failed",
  "tool-failed",
])
