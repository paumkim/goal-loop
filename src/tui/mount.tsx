/**
 * The ambient composer mount: the persistent goal pill on the host's jump-to-latest row and the compact
 * HUD card it expands into (`level b` of the TUI's progressive disclosure), plus the TUI-local view state
 * they own — the per-session pin registry, the armed card session, the right-click context menu and its
 * keyboard twin, and the breath phase. Extracted from `app.tsx` so the composition root only wires the
 * server-facing state; every side effect (copy, open dialog, clear, dismiss) stays a callback passed in.
 *
 * The mount is ONE accordion surface: the pill is the persistent stripe and the panel's bottom seam, the
 * panel expands upward anchored at `top={-(1 + cardRows())}`, and left/right click toggle the card or open
 * the dashboard. Everything renders through host primitives and theme tokens; the only absolute box is the
 * indicator's single 1-row stripe on the empty left side of the jump row.
 */
import { Plugin } from "@opencode/plugin/tui"
import { TextAttributes, type ColorInput } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import { createMemo, createSignal, createEffect, Show, ErrorBoundary } from "solid-js"
import { buildLoopDossier } from "../core/evidence/dossier.ts"
import type { GoalSnapshot, WorkLoopSnapshot } from "../core/foundation/types.ts"
import { GoalRpc } from "../runtime/rpc.ts"
import type { GoalSnapshotCacheEntry } from "../core/telemetry/entries.ts"
import { HudCard, hudCardRows, pinBudget, type HudCardTheme } from "./hud/card.tsx"
import { pillModel, pinSuffix, motionDisabled, terminalPill, isRetryStuck, pillMotionNeeded, breathCrest, achievedAckAccentColor, workIdleText, PIN_PREFIX, PIN_MIN_WIDTH, CONTEXT_MENU_COPY_CONDITION, CONTEXT_MENU_COPY_REASON, CONTEXT_MENU_COPY_DOSSIER, CONTEXT_MENU_SAVE_DOSSIER, CONTEXT_MENU_CLEAR, type NeutralTheme } from "../core/ui/hud.ts"
import { cellWidth } from "../core/ui/format.ts"
import { withIntentGlyph, intentWord, activityBadgeCells, intentAccent, intentForActivity, pillActivityIntent, type AgentIntent, type ActivityMap } from "./intent.ts"
import { contextRowsForGoal, createBreathTimer, createHudKeyHandlers, createMountWidthReset, createWorkLoopPoller, elapsedOf, logUiError } from "./app-helpers.ts"

/** The clipboard target names the mount's copy callbacks use; mirrors the composition root's own union. */
type CopyWhat = "condition" | "reason" | "summary" | "verify" | "dossier" | "section"
/** The plugin setup context, derived from the host definition so no subpath import is needed. */
type SetupContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

export interface HudViewDeps {
  /** The live plugin context: theme tokens and the host UI surface. */
  readonly context: SetupContext
  readonly entries: () => Readonly<Record<string, GoalSnapshotCacheEntry>>
  readonly now: () => number
  /** A session's live goal, lazily fetched; undefined when none is armed. */
  readonly live: (sessionID: string | undefined) => GoalSnapshot | undefined
  /** Terminal acknowledgments: the frozen final snapshot per session, kept for a beat after completion. */
  readonly terminalAcks: () => Readonly<Record<string, { goal: GoalSnapshot; at: number }>>
  /** Sessions whose `achieved` flash is live, riding the breath's crest. */
  readonly flashing: () => ReadonlySet<string>
  /** Live per-session tool activity keyed by session id. */
  readonly activity: () => ActivityMap
  readonly statusDialogOpen: () => boolean
  /** Reduced color: no chromatic accents, no motion (NO_COLOR / TERM=dumb). */
  readonly reducedColor: boolean
  readonly openDashboard: (sessionID: string | undefined) => void
  readonly copyToClipboard: (text: string, sessionID: string | undefined, what?: CopyWhat) => boolean
  readonly requestClearGoal: (sessionID: string | undefined) => void
  readonly exportDossier: (sessionID: string | undefined, goal: GoalSnapshot | null | undefined) => void
}

/**
 * Owner of the ambient mount's TUI-local view state and render tree. Registers its render function
 * on the composer-top slot, and returns it with the two HUD keymap layers and the shared accessors the
 * dialog, the completion intake and the global palette need.
 */
export const createHudView = (deps: HudViewDeps) => {
  const { context, entries, now, live, terminalAcks, flashing, activity, statusDialogOpen, reducedColor, openDashboard, copyToClipboard, requestClearGoal, exportDossier } = deps
  // Reduced motion: no breath, no animation. Evaluated once — a user toggling NO_COLOR mid-session gets it on next launch.
  const motionOk = !reducedColor

  // One-per-session pin registry: a pinned condition is appended (truncated) to the ambient pill so it
  // stays visible on the jump row no matter how far the conversation scrolls. Lives at setup scope so the
  // pill, the HUD card and the /goal dialog all read one source. TUI-local by design — a pin is a view
  // preference, not goal state.
  const [pinned, setPinned] = createSignal<ReadonlySet<string>>(new Set())
  const isPinned = (sessionID: string | undefined) => Boolean(sessionID && pinned().has(sessionID))
  const togglePin = (sessionID: string | undefined) => {
    if (!sessionID) return
    setPinned((previous) => {
      const next = new Set(previous)
      if (next.has(sessionID)) next.delete(sessionID)
      else next.add(sessionID)
      return next
    })
  }
  // A pin belongs to the goal it was set on: when the goal completes (or is cleared) the pin drops with it,
  // so a finished goal never silently re-attaches its condition to a new request or new version the next arm.
  const dropPin = (sessionID: string | undefined) => {
    if (!sessionID) return
    setPinned((previous) => {
      if (!previous.has(sessionID)) return previous
      const next = new Set(previous)
      next.delete(sessionID)
      return next
    })
  }

  // The breath phase (0..3). Advances on a slow 600ms tick only while the goal is alive; the dot
  // itself is the only cell that changes. Static (never mounted) under reduced motion.
  const [breathPhase, setBreathPhase] = createSignal(0)

  // Work-loop snapshots, keyed by session, at setup scope — like the pin registry and the
  // composition root's entries/activity signals, they outlive any one slot mount. The poll used
  // to live in a per-render effect, so a host session switch that disposed or hid the slot
  // subtree (tab switch, remount) killed its interval with it: switching away and back painted
  // nothing, and a disposed mount's last text froze while the server kept counting. One
  // setup-scope interval now polls every registered session once a second (deduped by session
  // id) and ticks `workNow` on the same beat, so the countdown keeps moving between successful
  // polls from the last known snapshot. Registration is keyed by the render props object, so a
  // reused slot instance contributes its current session and a remount re-registers without
  // waiting for a poll to paint — the record is already there. `disposeWorkPoll` is the one
  // teardown (plugin cleanup); until then registrations persist by design.
  const [workBySession, setWorkBySession] = createSignal<Readonly<Record<string, WorkLoopSnapshot | null>>>({})
  const [workNow, setWorkNow] = createSignal(Date.now())
  const workSessionOf = new Map<object, () => string | undefined>()
  const workPolls = new Map<string, () => Promise<void>>()
  let workTimer: ReturnType<typeof setInterval> | undefined
  let workDisposed = false
  const pollWorkSession = (sessionID: string): Promise<void> => {
    let poll = workPolls.get(sessionID)
    if (!poll) {
      poll = createWorkLoopPoller({
        readWork: async () => {
          const client = (context as unknown as {
            client?: { rpc?: (definition: typeof GoalRpc) => { work(input: { sessionID: string }, at?: unknown): Promise<{ work?: WorkLoopSnapshot | null }> } }
          }).client
          const rpc = client?.rpc?.(GoalRpc)
          if (!rpc) return undefined
          let at: unknown
          try {
            const location = context.data?.session?.get?.(sessionID)?.location ?? context.location
            if (location) at = { location }
          } catch { /* fall back to no directory routing */ }
          return await rpc.work({ sessionID }, at)
        },
        isCurrent: () => !workDisposed,
        applyResult: (result: { work?: WorkLoopSnapshot | null }) => {
          // Explicit null = not armed (clear); a missing work field must not clear a live paint.
          if (result.work === null) setWorkBySession((previous) => ({ ...previous, [sessionID]: null }))
          else if (result.work) {
            const work = result.work
            setWorkBySession((previous) => ({ ...previous, [sessionID]: work }))
          }
        },
        markTick: () => setWorkNow(Date.now()),
      })
      workPolls.set(sessionID, poll)
    }
    return poll()
  }
  const tickWorkSessions = (): void => {
    setWorkNow(Date.now())
    const sessionIDs = new Set<string>()
    for (const sessionOf of workSessionOf.values()) {
      try {
        const sessionID = sessionOf()
        if (sessionID) sessionIDs.add(sessionID)
      } catch { /* a dead props read must not stop the other sessions' polls */ }
    }
    for (const sessionID of sessionIDs) void pollWorkSession(sessionID)
  }
  const registerWorkSession = (props: object, sessionOf: () => string | undefined): void => {
    if (workDisposed) return
    workSessionOf.set(props, sessionOf)
    if (workTimer === undefined) {
      workTimer = setInterval(tickWorkSessions, 1_000)
      // An idle HUD must never keep a host (or a test) process alive on its own.
      ;(workTimer as { unref?: () => void }).unref?.()
    }
    try {
      const sessionID = sessionOf()
      if (sessionID) void pollWorkSession(sessionID)
    } catch { /* the interval picks the session up on its next beat */ }
  }
  const disposeWorkPoll = (): void => {
    workDisposed = true
    if (workTimer !== undefined) clearInterval(workTimer)
    workTimer = undefined
    workSessionOf.clear()
    workPolls.clear()
  }

  // Claims the empty left side of the host's jump-to-latest row (the 1-row strip directly above the
  // input prompt) for the ambient goal pill: a zero-flow absolute 1-row box at top={-1}. The pill and
  // the card are ONE accordion surface — the pill is the persistent stripe (the panel's bottom seam
  // when open), and left click toggles the compact HUD card (level b — the composer-grammar card
  // expanding upward above the jump row); right click opens the full `/goal` dashboard (level c —
  // same host dialog as `goal.status`). Pinning the condition
  // (card `[pin]` button or `p` in the dialog) appends it to the pill so it survives conversation scroll.
  // The card is dismissible with Esc (keymap layer below), its esc button, or another left click on the pill.
  // When the goal ends, a live→terminal transition leaves a 45s acknowledgment pill on the jump row
  // (see noteTerminal / terminalPill) instead of the pill blinking out; `cleared` stays silent.
  const [getHudSession, setHudSession] = createSignal<string | undefined>(undefined)
  // Right-click context menu on the HUD card: TUI-local view state like the pin and the card itself.
  const [contextOpen, setContextOpen] = createSignal(false)
  // The keyboard arm of the open menu: ↑/↓ move a selection index over the same five rows the mouse paints (disabled rows are skipped — the inert-row contract), enter activates, esc collapses the menu before the card. Reset to the first row on every open.
  const [contextIndex, setContextIndex] = createSignal(0)
  // One row source for both arms: the painted rows (menuRows on the card) and the up/down/Enter rows
  // are this same function's output, so a row can never be clickable but Enter-dead (or the reverse).
  // This mount wires the copy and dossier actions unconditionally, so the rows derive from the goal
  // data alone — there is no wiring half to recheck here.
  const contextRowsFor = (sessionID: string | undefined) => {
    try {
      return contextRowsForGoal(sessionID ? entries()[sessionID]?.goal : undefined)
    } catch {
      return contextRowsForGoal(undefined)
    }
  }
  const hudKeyHandlers = createHudKeyHandlers({ contextOpen, setContextOpen, setContextIndex, getHudSession, setHudSession, contextRowsFor })
  const activateContextMenu = (sessionID: string | undefined) => {
    try {
      if (!sessionID) return
      const goal = entries()[sessionID]?.goal
      const rows = contextRowsFor(sessionID)
      const row = rows[contextIndex()] ?? rows[0]
      if (!row || !row.enabled) return
      switch (row.id) {
        case CONTEXT_MENU_COPY_CONDITION:
          if (goal?.condition) copyToClipboard(goal.condition, sessionID)
          break
        case CONTEXT_MENU_COPY_REASON:
          if (goal?.reason) copyToClipboard(goal.reason, sessionID, "reason")
          break
        case CONTEXT_MENU_COPY_DOSSIER:
          if (goal) copyToClipboard(buildLoopDossier(goal, Date.now()), sessionID, "dossier")
          break
        case CONTEXT_MENU_SAVE_DOSSIER:
          exportDossier(sessionID, goal)
          break
        case CONTEXT_MENU_CLEAR:
          setContextOpen(false)
          setHudSession(undefined)
          requestClearGoal(sessionID)
          return
      }
      // Menu actions collapse the menu, mirroring the mouse path (menuAction in HudCard).
      setContextOpen(false)
      setContextIndex(0)
    } catch (error) {
      // A dead snapshot must never take the key event down — but the fault still belongs in the host log.
      logUiError("hud menu activation failed", error)
    }
  }

  /** The composer-top slot render: the persistent pill stripe and its expanding card panel. */
  const render = (props: { readonly sessionID: string }): JSX.Element => {
    const [hovered, setHovered] = createSignal(false)
    const goal = createMemo(() => {
      try {
        return live(props.sessionID)
      } catch {
        return undefined
      }
    })
    // Completion moment: a live→terminal transition leaves a short-lived acknowledgment
    // snapshot behind so the pill does not blink out (see noteTerminal).
    const terminal = () => {
      try {
        return props.sessionID ? terminalAcks()[props.sessionID]?.goal : undefined
      } catch {
        return undefined
      }
    }
    const showing = () => goal() ?? terminal()
    const elapsed = () => {
      try {
        const g = goal()
        if (!g || !props.sessionID) return 0
        return elapsedOf(g, entries()[props.sessionID]?.receivedAt, now())
      } catch {
        return 0
      }
    }
    // Work-loop idle timer: the setup-scope poll (see registerWorkSession above) owns the
    // interval and the snapshots; this mount only registers its session and reads its own
    // record, so the paint survives this slot's disposal, hiding and remounting alike.
    registerWorkSession(props, () => props.sessionID)
    // Below the 80-column floor the uptime suffix yields before the goal core truncates: the
    // idle countdown itself always paints, `up …` is the luxury segment. mountWidthOr is
    // declared below but only read at paint time, after the mount has measured.
    const workText = (): string => workIdleText(workBySession()[props.sessionID] ?? null, workNow(), mountWidthOr() >= 80)
    const workCells = (): number => {
      const text = workText()
      // +3 is the " · " separator the appended timer paints with; cells, not code units, so the
      // budget never undercounts a wide blocker label.
      return text ? cellWidth(text) + 3 : 0
    }
    // One derivation behind the glyph, the word, the accent and the budget: the same activity intent
    // paints all four, so a delegated wait cannot show a delegating icon with a stale `done` word.
    const pillIntent = (): AgentIntent | undefined => pillActivityIntent(activeIntent(), goal())
    // A live activity word is a separate text node on the same pill row; its cells must come out
    // of the pinned condition's budget too, or a pin + badge paints past the mount.
    const badgeCells = () => {
      const intent = pillIntent()
      return intent ? activityBadgeCells(intent) : 0
    }
    const pill = (applyPinReserve: boolean = true) => {
      try {
        const g = goal()
        // Budget the label to the measured terminal cells: 1-cell right margin (no left padding —
        // the leading icon begins the line at cell 0, one rail with the card's hanging bar),
        // minus the caret cell (▴/▾) that trails the pill on the same row.
        // Walks the degradation ladder (retry → turns) before truncating the core,
        // so an 80-column floor never clips the state the pill exists to show.
        // A live activity word shares the same row as the state text, so it must come out of the
        // same budget: the state degrades through its existing ladder instead of clipping the word.
        // A pinned condition reserves its minimum cell count the same way — the turns segment
        // yields before the core, and the pin truncates into what remains — so pin, badge and work
        // timer coexist on the row instead of the last suffix silently vanishing at tight widths.
        const pinReserve = applyPinReserve && g && isPinned(props.sessionID) ? cellWidth(PIN_PREFIX) + PIN_MIN_WIDTH : 0
        const budget = Math.max(8, mountWidthOr() - 1 - 2 - badgeCells() - workCells() - pinReserve) // -1: right margin; -2: caret cell; the work timer shares this row when armed
        if (g) return pillModel(g, elapsed(), motionDisabled(process.env), budget, motionOk ? breathPhase() : undefined)
        const t = terminal()
        // The acknowledgment renders the frozen final elapsed; the goal is over, no extrapolation.
        // Same cell budget as the live pill: the ack never paints past the row either.
        return t ? terminalPill(t, t.elapsedMs, motionDisabled(process.env), budget) : undefined
      } catch {
        return undefined
      }
    }
    const dimensions = useTerminalDimensions()
    const pinnedNow = () => isPinned(props.sessionID)
    // No leading affordance: the dot begins the line (Workstream XV). The click contract stays —
    // left click toggles the card, right click opens the detail view — it just is not advertised by chrome.
    const pillText = () => {
      const model = pill()
      if (!model) return ""
      const base = model.text
      const g = pinnedNow() ? goal() : undefined
      // The pinned condition rides the jump row so it stays visible while the conversation scrolls;
      // truncated to whatever cells remain after the state prefix. The work timer's cells are
      // reserved beside the badge's: the pin is the flexible tail and yields first, so an armed
      // work loop always paints its timer whole instead of clipping past the mount's right edge.
      // Below the pin's minimum the suffix paints nothing (pinSuffix's own contract) — hand its
      // reserved cells back to the pill ladder instead of truncating the goal core for a pin
      // that never shows.
      if (!g) return base
      const conditionCells = pinBudget(mountWidthOr(), base, badgeCells() + workCells())
      return conditionCells < PIN_MIN_WIDTH ? pill(false)?.text ?? base : base + pinSuffix(g.condition, conditionCells, motionDisabled(process.env))
    }
    // A live tool intent replaces ONLY the pill's leading cell. The breath wave underneath is still what
    // pillModel paints, so the ring, the waiting ring, the stuck dot and the terminal acknowledgments keep
    // their documented grammar — state outranks activity. The override is suppressed on anything but a
    // working, live goal: a paused/waiting/queued/stuck/terminal pill must never borrow a tool's icon.
    const activeIntent = (): AgentIntent | undefined => {
      const intent = props.sessionID ? intentForActivity(activity()[props.sessionID]) : undefined
      if (!intent) return undefined
      const g = goal()
      if (!g || g.status !== "active" || isRetryStuck(g) || g.waiting === true || g.queued === true) return undefined
      return intent
    }
    // Split the single leading cell from the rest of the line so the icon can carry its own accent color.
    // withIntentGlyph owns the swap contract; without a live intent the HUD's own glyph stays untouched.
    // A parent with workers pending keeps the delegation icon through every heartbeat of the wait,
    // instead of falling back to the hollow ring/active breath when `waiting` flips with the last result.
    const pillCells = (): { readonly glyph: string; readonly rest: string } => {
      const text = pillText()
      const override = pillIntent()
      if (!override) return { glyph: text.slice(0, 1), rest: text.slice(1) }
      return withIntentGlyph(text, override, motionDisabled(process.env))
    }
    // The glyph alone is cryptic (a PUA codepoint without a patched font, or a bare ASCII mark under
    // NO_COLOR), so the same colored cell spells the activity out in words. The word is budgeted above;
    // the state text keeps its own neutral color and documented degradation ladder.
    const activityWordText = (): string => {
      const intent = pillIntent()
      return intent ? ` ${intentWord(intent)} ` : ""
    }
    const glyphColor = (): ColorInput => {
      const intent = pillIntent()
      if (!intent || motionDisabled(process.env)) return color()
      switch (intentAccent(intent)) {
        case "info": return context.theme.text.feedback.info.base
        case "warning": return context.theme.text.feedback.warning.base
        case "success": return context.theme.text.feedback.success?.base ?? context.theme.text.feedback.info.base
        case "error": return context.theme.text.feedback.error?.base ?? context.theme.text.feedback.warning.base
        default: return context.theme.text.muted
      }
    }
    // The breath: the ring swells through `◦ ○ ◎ ○` on a 2.4s cycle (crest = ◎) — presence, not animation.
    // It runs while the goal is genuinely alive (working, evaluating or the just-achieved flash)
    // and never otherwise — waiting, paused, stuck and terminal states are static. The crest phase
    // is the only beat that may carry bold (evaluating / flash); plain working never goes bold.
    // Under reduced motion (NO_COLOR / TERM=dumb) the dot paints its static resting face and
    // weight goes permanently to evaluating.
    const workingNow = () => {
      const g = goal()
      return g !== undefined && g.status === "active" && g.waiting !== true && !isRetryStuck(g)
    }
    // The four transient flags are shared by the breath predicate and the crest predicate; only the
    // breath adds plain working. One helper keeps their reactive reads and their OR inputs identical.
    const motionFlags = () => {
      const g = goal()
      return {
        evaluating: g?.evaluating === true,
        flashing: props.sessionID !== undefined && flashing().has(props.sessionID),
      }
    }
    const animated = () => pillMotionNeeded({ ...motionFlags(), working: workingNow() })
    createEffect(createBreathTimer({ animated, motionOk, setPhase: (update) => setBreathPhase(update) }))
    // The crest beat belongs to the transients, never to plain working: an evaluating / flash
    // goal flexes at the top of the breath; an armed-and-working goal does not.
    const transientNow = () => pillMotionNeeded(motionFlags())
    const pillAttrs = () => {
      const hoverBold = hovered() ? TextAttributes.BOLD : 0
      // Reduced motion: no phase ever advances, so weight goes permanently to evaluating —
      // the mono contract keeps weight as a first-class channel.
      const peak = motionOk ? breathCrest(breathPhase()) && transientNow() : motionFlags().evaluating
      const attrs = hoverBold | (peak ? TextAttributes.BOLD : 0)
      return attrs === 0 ? undefined : attrs
    }
    const color = () => {
      if (reducedColor) return context.theme.text.muted
      const tone = pill()?.tone
      if (tone === "paused" || tone === "retrying" || tone === "impossible") return context.theme.text.feedback.warning.base
      if (tone === "failed") return context.theme.text.feedback.error?.base ?? context.theme.text.feedback.warning.base
      if (tone === "evaluating" || tone === "waiting") return context.theme.text.feedback.info.base
      // The completion flash speaks the ledger grammar: worked met flashes green on hosts exposing success, satisfied-at-HEAD stays info blue — absent data never upgrades the paint.
      if (tone === "achieved") return achievedAckAccentColor(context.theme as unknown as NeutralTheme<ColorInput>, (terminal() ?? goal())?.history, false)
      return context.theme.text.muted
    }
    // The card mounts inside the composer (the v2 sidebar sits beside it), so the width is the
    // mount's own resolved width — measured off the outer absolute box and snapped on every layout
    // change (sidebar toggle, terminal resize). useTerminalDimensions() is the full screen, sidebar
    // included; painting at that width ran the card out past the composer into the sidebar region,
    // flush-clipped mid-sentence with no ellipsis. The anchor (top={-(1 + cardRows())}), the row plan and
    // the painted card all agree on this number.
    const [mountWidth, setMountWidth] = createSignal<number | undefined>(undefined)
    const mountWidthOr = () => mountWidth() ?? dimensions().width
    const cardFor = () => {
      const g = showing()
      return g && getHudSession() === props.sessionID ? g : undefined
    }
    // Drop the measured mount width when the card disarms: the probe box unmounts with the card,
    // so a composer resize while the HUD is closed goes unobserved. Without the reset, re-arming
    // paints one layout pass at the stale width (the card into the sidebar region on a shrink)
    // until the probe's first onSizeChange snaps it back. With it, re-open waits for a fresh measure.
    createEffect(createMountWidthReset({ cardArmed: cardFor, reset: (value) => setMountWidth(value) }))
    // Viewport ceiling for the card: one row for the host slot above the prompt, one for the global status line;
    // the row plan drops teaching rows to fit (mirror of ClampedColumn's `height - 1`, with an 8-row floor).
    const maxCardRows = () => Math.max(8, dimensions().height - 2)
    // The panel's body yields one row to the pill stripe beneath it (the accordion's bottom seam),
    // so the total footprint (pill row + body) never exceeds the old one-budget ceiling.
    const maxBodyRows = () => Math.max(8, maxCardRows() - 1)
    // The anchor must measure the same width the card paints with (the mount's width) or the reserved
    // rows drift from the painted rows on wide terminals.
    const cardRows = () => {
      const g = cardFor()
      return g ? hudCardRows(g, contextOpen(), maxBodyRows(), mountWidthOr()) : 0
    }
    const toggleHud = () => {
      try {
        // While the status dialog owns the screen the pill is a no-op — arming the card
        // behind the modal re-creates the dialog-behind-card layering bug.
        if (statusDialogOpen()) return
        setContextOpen(false)
        setHudSession((current) => (props.sessionID && current === props.sessionID ? undefined : props.sessionID))
      } catch (error) { logUiError("hud toggle failed", error) }
    }
    return (
      <ErrorBoundary fallback={() => <box />}>
      <Show when={showing()}>
        {/* The accordion: the pill is the persistent stripe on the jump row and the panel's
            bottom seam — always mounted while showing(). The leading icon begins the line at
            cell 0 (no left padding): it shares the left accent rail with the card's hanging bar
            and the composer's own left bar. Left click toggles the card open or
            closed (the panel expands upward from the pill, anchored at top={-(1 + cardRows())});
            right click opens the dashboard. The caret cell rides the same row: ▴ when the panel
            is collapsed (its content hidden above), ▾ when open (click again to collapse). */}
        <box
          position="absolute"
          top={-1}
          left={0}
          height={1}
          paddingLeft={0}
          flexDirection="row"
          onMouseOver={() => setHovered(true)}
          onMouseOut={() => setHovered(false)}
          onMouseUp={(event) => {
            try {
              if (!props.sessionID) return
              // Right click opens the dashboard directly; left click toggles the card; other buttons are inert.
              if (event.button === 2) openDashboard(props.sessionID)
              else if (event.button === 0) toggleHud()
            } catch (error) { logUiError("hud pill mouse-up failed", error) }
          }}
        >
          <text fg={glyphColor()} wrapMode="none" flexShrink={0} attributes={pillAttrs()}>
            {pillCells().glyph}{activityWordText()}
          </text>
          <text fg={color()} wrapMode="none" attributes={pillAttrs()}>
            {pillCells().rest}
          </text>
          {/* The work timer rides before the caret so the caret stays the row's trailing affordance
              in both postures — armed or not, the row ends the same way. */}
          <Show when={workText()}>
            {(t) => <text fg={context.theme.text.faint} wrapMode="none" flexShrink={0}>{" · "}{t()}</text>}
          </Show>
          <text fg={context.theme.text.faint} wrapMode="none" flexShrink={0}>{cardFor() ? " ▾" : " ▴"}</text>
        </box>
        {/* The accordion's expanding panel: collapses to the persistent pill stripe above, expands
            upward from it. The pill is the panel's bottom seam when open — top={-(1 + cardRows())}
            anchors the body one row above the pill's top={-1} stripe, zIndex=10 keeps it opaque. */}
        <Show when={cardFor()}>
          {(g) => (
            <box
              position="absolute"
              top={-(1 + cardRows())}
              left={0}
              right={0}
              height={cardRows()}
              zIndex={10}
              ref={(el) => {
                // This box is the mount's width probe: left=0 right=0 resolves to exactly the
                // mount, so snapshot it at creation and snap it on every layout pass (sidebar
                // toggle, terminal resize). It must NOT sit behind the width-dependent gate —
                // mounting it is what sets the width.
                el.onSizeChange = () => {
                  const w = el.width
                  if (w > 0) setMountWidth(w)
                }
                const w = el.width
                if (w > 0) setMountWidth(w)
              }}
            >
              {/* The card itself waits for the mount's own width: painting at the terminal's
                  width while the composer sits beside the sidebar is the bug this fixes. */}
              <Show when={mountWidth() !== undefined}>
              <HudCard
                goal={g()}
                width={mountWidthOr()}
                theme={context.theme as unknown as HudCardTheme}
                mono={reducedColor}
                elapsedMs={elapsed}
                onClose={() => { setContextOpen(false); setHudSession(undefined) }}
                onDetails={() => { setContextOpen(false); openDashboard(props.sessionID) }}
                onClear={() => {
                  setContextOpen(false)
                  setHudSession(undefined)
                  requestClearGoal(props.sessionID)
                }}
                onCopyCondition={(condition) => copyToClipboard(condition, props.sessionID)}
                contextOpen={contextOpen()}
                maxRows={maxBodyRows()}
                onToggleContext={() => setContextOpen((v) => { const next = !v; if (next) setContextIndex(0); return next })}
                menuSelected={() => contextIndex()}
                menuRows={() => contextRowsFor(getHudSession())}
                onCloseMenu={() => { setContextOpen(false); setContextIndex(0) }}
                onCopyReason={(reason) => copyToClipboard(reason, props.sessionID, "reason")}
                onCopyDossier={() => { const g = entries()[props.sessionID]?.goal; if (g) copyToClipboard(buildLoopDossier(g, Date.now()), props.sessionID, "dossier") }}
                onSaveDossier={() => exportDossier(props.sessionID, entries()[props.sessionID]?.goal)}
                pinned={pinnedNow()}
                onTogglePin={() => togglePin(props.sessionID)}
              />
              </Show>
            </box>
          )}
        </Show>
      </Show>
        {/* No goal pill owns the jump row: the work timer takes the same 1-row stripe on its own,
            so an armed loop is visible even in a session with no /goal. */}
        <Show when={!showing() ? workText() : ""}>
          {(t) => (
            <box position="absolute" top={-1} left={0} height={1}>
              <text fg={context.theme.text.muted} wrapMode="none">{t()}</text>
            </box>
          )}
        </Show>
      </ErrorBoundary>
    )
  }

  /**
   * Mounts the two HUD keymap layers: Esc dismisses the card (collapsing the menu first), and ↑/↓/Enter
   * drive the card's context menu. Same posture as the dialog: only enabled while the surface is open, so
   * the keys never intercept prompt editing and never contend with the modal's Esc.
   */
  const registerLayers = (keymap: SetupContext["keymap"]): void => {
    // Esc dismisses the compact HUD card. It also disarms while the status dialog owns the screen —
    // the deeper zoom level eats Esc first (no priority contest).
    keymap.layer(() => ({
      mode: "global",
      priority: 100,
      enabled: () => getHudSession() !== undefined && !statusDialogOpen(),
      commands: [
        {
          id: "goal.hud.dismiss",
          title: "Goal HUD: dismiss",
          group: "Goal",
          bind: "escape",
          enabled: () => getHudSession() !== undefined && !statusDialogOpen(),
          run: () => hudKeyHandlers.dismiss(),
        },
      ],
    }))
    // ↑/↓/enter over the card's context menu — the keyboard twin of right-click + left-click. Enabled
    // only while the menu is open (and the dialog does not own the screen), so the keys never intercept
    // prompt editing; esc rides the dismiss layer above, which collapses the menu before the card.
    keymap.layer(() => ({
      mode: "global",
      priority: 100,
      enabled: () => getHudSession() !== undefined && !statusDialogOpen() && contextOpen(),
      commands: [
        {
          id: "goal.hud.menu-up",
          title: "Goal HUD menu: move up",
          group: "Goal",
          bind: "up",
          enabled: () => contextOpen(),
          run: () => hudKeyHandlers.menuUp(),
        },
        {
          id: "goal.hud.menu-down",
          title: "Goal HUD menu: move down",
          group: "Goal",
          bind: "down",
          enabled: () => contextOpen(),
          run: () => hudKeyHandlers.menuDown(),
        },
        {
          id: "goal.hud.menu-activate",
          title: "Goal HUD menu: activate the selected row",
          group: "Goal",
          bind: "enter",
          enabled: () => contextOpen(),
          run: () => activateContextMenu(getHudSession()),
        },
      ],
    }))
  }

  // Claim the composer-top slot for the pill stripe and its expanding card.
  context.ui.slot({ append: "session.composer.top", render })

  return {
    render,
    registerLayers,
    getHudSession,
    setHudSession,
    setContextOpen,
    setContextIndex,
    contextOpen,
    isPinned,
    togglePin,
    dropPin,
    dispose: disposeWorkPoll,
  }
}