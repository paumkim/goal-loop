/**
 * Terminal UI for goal-loop: a compact goal indicator painted on the left side of the host's jump-to-latest
 * row (directly above the input prompt, claimed through the `session.composer.top` slot), verdict toasts and
 * notifications, the `/goal` status dialog, and palette actions. Purely presentational; all state lives in the
 * server plugin and arrives over RPC. Everything renders through the host's own UI primitives and theme tokens;
 * the one exception is the indicator's single absolute 1-row box, which lands on the empty left side of the
 * host's jump row without adding a line. The detail view goes through `ui.dialog.show` (host backdrop, Esc
 * handling, sizing); transitions go through `ui.toast.show`.
 */
import { Plugin } from "@opencode/plugin/tui"
import type { ScrollBoxRenderable } from "@opentui/core"
import { TextAttributes, type ColorInput } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import type { JSX } from "@opentui/solid"
import { createSignal, ErrorBoundary } from "solid-js"
import { goalGlyph } from "../core/ui/format.ts"
import { buildLoopDossier } from "../core/evidence/dossier.ts"
import { isLive, isPlanningSnapshot, type GoalSnapshot, type Notice } from "../core/foundation/types.ts"
import { userFacingError } from "./error.ts"
import { StatusDialogBody, foreignLiveRows, FOREIGN_ROWS_VISIBLE } from "./dialog/status.tsx"
import { DialogFooter, type HudCardTheme } from "./hud/card.tsx"
import { scrollbarTrackOptions, type HostScrollbarTheme } from "../core/ui/scrollbar.ts"
import { motionDisabled, staleUnprovenSessionIDs, staleRecentlyTerminalSessionIDs, expiredTerminalSessionIDs, TERMINAL_ACK_MS, ACK_FLASH_MS } from "../core/ui/hud.ts"
import { preserveCarriedFields, applySnapshot, goalsEqual, dropSessions, shouldKeepPlanningPlaceholder, isStalePlanningPull, type GoalSnapshotCacheEntry } from "../core/telemetry/entries.ts"
import { makeGoalRefresh } from "../core/ui/repull.ts"
import { pumpRpcEvent } from "../core/ui/rpc-pump.ts"
import { createGoalMirror } from "../core/judging/mirror.ts"
import { createDossierActions } from "./actions.ts"
import { registerGlobalKeymap } from "./keymap.ts"
import { COPY_ACK_MS, TOAST_COPY_MS, TOAST_DIALOG_ERROR_MS, TOAST_ERROR_MS, TOAST_NOTICE_MS, TOAST_WARNING_MS } from "./constants.ts"
import { GoalRpc } from "../runtime/rpc.ts"
import { dialogStatusCommands } from "../core/ui/dialog-keys.ts"
import { parseChangedEvent, parseListGoalOutput, parseNotice, sameDirectory } from "../core/coordinator/wire.ts"
import { applyIntentSignal, INTENT_TTL_MS, fadeNotice, NOTICE_SIGNALS, type IntentSignal, type ActivityMap } from "./intent.ts"
import { createTimerBookkeeping, logUiError, refreshThenStorage, elapsedOf } from "./app-helpers.ts"
import { createHudView } from "./mount.tsx"
export { refreshThenStorage }

type Entry = GoalSnapshotCacheEntry

const TICK_MS = 15_000
// A judge-reply failure arrives as kind "error" (the hooks emitter), not as a terminal verdict. Without it
// here, that notice was dropped for every session except the current one — the exact failure a worker needs
// to see from another tab. Level alone cannot decide: status/info notices from peers stay quiet.
const ATTENTION_KINDS: ReadonlySet<string> = new Set(["achieved", "impossible", "failed", "paused", "error"])

/**
 * Host xlarge dialogs size to their content and can outgrow the terminal; clamping the column to the
 * viewport (minus one row) keeps the header and hint pinned while the scrollbox gives way. The terminal
 * dimensions hook only works inside a rendered component (plugins mount before the renderer exists), so
 * the clamp lives in its own tiny component rendered by the dialog, never in plugin setup.
 */
const ClampedColumn = (props: { children?: JSX.Element }) => {
  const dimensions = useTerminalDimensions()
  return (
    <box flexDirection="column" height="100%" maxHeight={Math.max(8, dimensions().height - 1)} paddingLeft={1} paddingRight={1} paddingBottom={0} gap={1}>
      {props.children}
    </box>
  )
}

export default Plugin.define({
  id: "goal-loop.tui",
  setup(context) {
    const timers = createTimerBookkeeping()
    const rpc = context.client.rpc(GoalRpc)
    const [entries, setEntries] = createSignal<Readonly<Record<string, Entry>>>({})
    const [now, setNow] = createSignal(Date.now())
    const [statusDialogOpen, setStatusDialogOpen] = createSignal(false)
    // Elsewhere — the live goals OTHER sessions hold in this directory, for the dialog's \`elsewhere\` block.
    // Setup-scope TUI-local state like the pin registry: a read-only view, never stored. Refreshed when the
    // dialog opens and whenever any goal `changed` event lands while it is open; the host owns session
    // switching, so the block carries no actions.
    const [others, setOthers] = createSignal<readonly GoalSnapshot[]>([])
    // Live tool activity, keyed by session — the icon that rides the ambient pill's leading cell. This is
    // view-local like the pin registry: no server state, no RPC, no mirror write. The host's typed event
    // stream is the only source of truth (`session.tool.called` has no tool name; `session.tool.input.started`
    // does), and every signal is folded through the pure reducer above. In-flight calls retire on the host's
    // tool-result events, the same stream that drives the host's own tool output: a delegated `task` keeps its
    // delegating icon through the child's whole "preparing" phase instead of timing out into the breath.
    // Only outcome notices get a local fade timer, since no result event ever clears them.
    const [activity, setActivity] = createSignal<ActivityMap>({})
    const noteSignal = (signal: IntentSignal): void => {
      const sid = signal.sessionID
      if (!sid) return
      setActivity((previous) => applyIntentSignal(previous, signal))
      if (!NOTICE_SIGNALS.has(signal.type)) return
      timers.noteIntent(sid, INTENT_TTL_MS, () => setActivity((previous) => fadeNotice(previous, sid)))
    }
    timers.trackDisposers(
      // The only event carrying a tool name: the family decides the glyph (read → reading, bash → running).
      context.data.on("session.tool.input.started", (event) => noteSignal({ type: "tool-input", sessionID: event.data.sessionID, callID: event.data.id, name: event.data.name })),
      // A progress beat means the tool is still working, even when its input started long ago.
      context.data.on("session.tool.progress", (event) => noteSignal({ type: "tool-progress", sessionID: event.data.sessionID, callID: event.data.id })),
      context.data.on("session.tool.success", (event) => noteSignal({ type: "tool-success", sessionID: event.data.sessionID, callID: event.data.id })),
      context.data.on("session.tool.failed", (event) => noteSignal({ type: "tool-failed", sessionID: event.data.sessionID, callID: event.data.id })),
      // Permission prompts are the one approval-shaped intent: the agent is blocked on a human, not working.
      context.data.on("permission.asked", (event) => noteSignal({ type: "permission-asked", sessionID: event.data.sessionID })),
      context.data.on("permission.replied", (event) => noteSignal({ type: "permission-replied", sessionID: event.data.sessionID })),
      context.data.on("session.execution.started", (event) => noteSignal({ type: "execution-started", sessionID: event.data.sessionID })),
      context.data.on("session.execution.succeeded", (event) => noteSignal({ type: "execution-succeeded", sessionID: event.data.sessionID })),
      context.data.on("session.execution.failed", (event) => noteSignal({ type: "execution-failed", sessionID: event.data.sessionID })),
      context.data.on("session.execution.interrupted", (event) => noteSignal({ type: "execution-interrupted", sessionID: event.data.sessionID })),
    )
    const sessionLabel = (sessionID: string): string => {
      try {
        return context.data.session.get(sessionID)?.title ?? sessionID
      } catch {
        return sessionID.slice(-12)
      }
    }
    // The foreign-goals list has its own liveness flag. Sharing the OWN-get stale flag made a list failure
    // print "snapshot unavailable" over a perfectly fresh local snapshot, while a stale list stayed silent.
    const [dialogOthersStale, setDialogOthersStale] = createSignal(false)
    const refreshOthers = (): Promise<void> =>
      rpc.list({}).then((result) => {
        const goals = parseListGoalOutput(result)
        if (!goals) {
          // An unusable payload is a failed refresh, not a successful empty list: say so in the
          // dialog instead of leaving the last-known foreign goals on screen as if they were fresh.
          logUiError("refresh-others", "unparseable foreign-goals payload")
          setDialogOthersStale(true)
          return
        }
        setOthers(goals)
        setDialogOthersStale(false)
      }).catch((error) => {
        logUiError("refresh-others", error)
        setDialogOthersStale(true)
      })
    /**
     * Persistent signal trail. A toast fades in seconds and the transcript scrolls away, so judge-reply
     * failures and retry/queue-loop/steer notices used to be impossible to recall from the UI. Keep a bounded
     * per-session tail of the notices that already arrive over RPC; the dialog paints the newest few.
     * TUI-local and additive — absent in headless renders, so no pinned frame changes.
     */
    const NOTICE_TRAIL_CAP = 8
    const [noticeTrail, setNoticeTrail] = createSignal<Readonly<Record<string, readonly Notice[]>>>({})
    const noteNotice = (notice: Notice): void => {
      setNoticeTrail((previous) => {
        const tail = [...(previous[notice.sessionID] ?? []), notice].slice(-NOTICE_TRAIL_CAP)
        return { ...previous, [notice.sessionID]: tail }
      })
    }
    const [statusDialogSession, setStatusDialogSession] = createSignal<string | undefined>(undefined)
    const [foreignMoreExpanded, setForeignMoreExpanded] = createSignal(false)
    /** View tab: `overview` paints the goal's state at a glance; `ledger` the iteration history at full length; `dossier` the whole record as rendered Markdown. TUI-local, like the pin registry — the strip in the body flips it, the `t` chord cycles it. */
    const [dialogView, setDialogView] = createSignal<"overview" | "ledger" | "dossier">("overview")
    /** Set when the dialog's live get-RPC rejects; the body renders a faint "snapshot unavailable" line so stale chrome can never pass as fresh. */
    const [dialogNoticeStale, setDialogNoticeStale] = createSignal(false)
    // The dossier's find bar owns single-key chords while open. The dialog reports its local state here;
    // the keymap factory reads this signal, and closing the dialog resets it so chords re-arm at once.
    const [statusFindOpen, setStatusFindOpen] = createSignal(false)
    const [scrollRef, setScrollRef] = createSignal<ScrollBoxRenderable | undefined>(undefined)
    const requested = new Set<string>()
    // Bound the one-shot marker set: unlike the entries cache it has no cap, so a long-lived TUI over
    // months of session churn would grow it without limit. Clearing wholesale is safe — a re-ensured
    // session just re-pulls once through the same path.
    const REQUESTED_CAP = 256

    const statusBody = (sessionID: string, fallback: string) => {
      const entry = () => entries()[sessionID]
      const goal = () => entry()?.goal ?? undefined
      const elapsed = () => {
        const g = goal()
        return g ? elapsedOf(g, entry()?.receivedAt, now()) : 0
      }
      // One typed props object instead of a 25-lambda JSX line — same values, same handler wiring.
      // onFindOpenChange stays in the JSX below: the host's two-way find-bar contract pins that prop there.
      const bodyProps: Parameters<typeof StatusDialogBody>[0] = {
        goal: goal(),
        fallback,
        theme: context.theme,
        elapsedMs: elapsed,
        nowMs: () => now(),
        onCopyCondition: (condition) => copyToClipboard(condition, sessionID),
        onCopyReason: (reason) => copyToClipboard(reason, sessionID, "reason"),
        onCopyVerify: (tail) => copyToClipboard(tail, sessionID, "verify"),
        onCopyDossier: () => { const g = entries()[sessionID]?.goal; if (g) copyToClipboard(buildLoopDossier(g, Date.now()), sessionID, "dossier") },
        onSaveDossier: () => { const g = entries()[sessionID]?.goal; exportDossier(sessionID, g) },
        onVerifyDossier: () => { const g = entries()[sessionID]?.goal; return verifyRecordAction(sessionID, g) },
        onReachDossier: () => { const g = entries()[sessionID]?.goal; return reachRecordAction(sessionID, g) },
        onSignDossier: () => { const g = entries()[sessionID]?.goal; return signRecordAction(sessionID, g) },
        onSealDossier: () => { const g = entries()[sessionID]?.goal; return sealRecordAction(sessionID, g) },
        onCopyDossierSection: (_label, raw) => copyToClipboard(raw, sessionID, "section"),
        onViewTranscript: (target) => { try { context.ui.router.navigate({ type: "session", sessionID: target }) } catch { /* the host detached — the click is chrome, not a command */ } },
        mono: reducedColor,
        view: () => dialogView(),
        onViewChange: (v) => setDialogView(v),
        expandedOthers: () => foreignMoreExpanded(),
        onToggleExpandedOthers: () => setForeignMoreExpanded((v) => !v),
        noticeStale: () => dialogNoticeStale(),
        noticeOthersStale: () => dialogOthersStale(),
        trail: () => noticeTrail()[sessionID] ?? [],
        others: others(),
        sessionLabel,
      }
      return <StatusDialogBody {...bodyProps} onFindOpenChange={setStatusFindOpen} />
    }
    /**
     * Closes the detail dialog the same way the Esc key does: `ui.dialog.clear()` tears down the
     * active dialog (host modal mode off, backdrop gone, the dialog's onClose runs — which also
     * resets the plugin's dialog-open flag and scroll ref). The mouse click on the header's
     * `esc` label calls this directly; the flag resets here too so the keymap layer disarms even
     * if the host never fires onClose for a programmatically cleared dialog.
     */
    const closeStatusDialog = () => {
      try {
        context.ui.dialog.clear()
      } catch {
        // Best-effort; the flags reset regardless so the keymap layer disarms.
      }
      setStatusDialogOpen(false)
      setStatusDialogSession(undefined)
      setStatusFindOpen(false)
      setScrollRef(undefined)
    }
    const showStatusDialog = (sessionID: string, fallback: string) => {
      try {
        showStatusDialogInner(sessionID, fallback)
      } catch (error) {
        logUiError("status dialog failed", error)
        try {
          context.ui.toast.show({ title: "goal plugin error (dialog)", message: userFacingError(error), variant: "error", duration: TOAST_DIALOG_ERROR_MS })
        } catch {
          // Even the error toast must not take the plugin down.
        }
      }
    }
    const showStatusDialogInner = (sessionID: string, fallback: string) => {
      setScrollRef(undefined)
      setStatusEscHovered(false)
      // The dialog is the deeper zoom level: the card is redundant chrome behind it (and its
      // priority-100 Esc layer must not compete with the modal's own), so opening the dialog
      // takes the card down here at the one point every caller passes through — openDashboard,
      // and the /goal / palette `status` notice path, which bypasses openDashboard entirely.
      hud.setContextOpen(false)
      hud.setHudSession(undefined)
      setDialogNoticeStale(false)
      setDialogOthersStale(false)
      // Pull a fresh snapshot (with spend) so the dialog renders current data; the notice text stays the fallback.
      // If the RPC rejects or the payload cannot be parsed, say so in the dialog — never let stale chrome pass as fresh.
      void refresh(sessionID).then((fresh) => setDialogNoticeStale(!fresh)).catch(() => setDialogNoticeStale(true))
      void refreshOthers()
      // Set the flag after show() so the onClose of a dialog replaced by this call cannot flip it back off.
      context.ui.dialog.show(
        () => (
          // A render-frame exception in the dialog must land as an in-dialog fallback, never as the
          // host's "plugin crashed in dialog" banner — the session stays alive either way.
          <ErrorBoundary
            fallback={(error) => {
              logUiError("dialog render failed", error)
              return (
                <ClampedColumn>
                  <text attributes={TextAttributes.BOLD} fg={context.theme.text.feedback.warning.base}>
                    goal detail failed to render
                  </text>
                  <text fg={context.theme.text.muted} wrapMode="word">
                    {userFacingError(error)}
                  </text>
                  <text fg={context.theme.text.faint}>esc to close · your session is unaffected</text>
                </ClampedColumn>
              )
            }}
          >
          <ClampedColumn>
            <box flexDirection="row" justifyContent="space-between" gap={2}>
              <text attributes={TextAttributes.BOLD} fg={context.theme.text.base}>
                {goalGlyph(motionDisabled(process.env))} /goal
              </text>
              <box
                flexShrink={0}
                paddingLeft={1}
                paddingRight={1}
                onMouseUp={(event) => {
                  // Left button only: a stray right/middle press must not dismiss the dialog.
                  if (event.button !== 0) return
                  event.stopPropagation()
                  closeStatusDialog()
                }}
                onMouseOver={() => setStatusEscHovered(true)}
                onMouseOut={() => setStatusEscHovered(false)}
              >
                <text fg={statusEscHovered() ? context.theme.text.base : context.theme.text.muted} attributes={statusEscHovered() ? TextAttributes.BOLD : undefined}>esc</text>
              </box>
            </box>
            <scrollbox ref={(el) => setScrollRef(el)} scrollX={false} flexGrow={1} stickyScroll={false} contentOptions={{ minHeight: 0 }}
              verticalScrollbarOptions={{ trackOptions: scrollbarTrackOptions(context.theme as unknown as HostScrollbarTheme<ColorInput>, reducedColor), showArrows: false }}>
              {statusBody(sessionID, fallback)}
            </scrollbox>
            <DialogFooter
              theme={context.theme as unknown as HudCardTheme}
              mono={reducedColor}
              pinned={() => hud.isPinned(sessionID)}
              copied={statusCopied}
              onCopy={() => {
                if (copyToClipboard(entries()[sessionID]?.goal?.condition ?? fallback, sessionID)) flashStatusCopied()
              }}
              onTogglePin={() => hud.togglePin(sessionID)}
              onClear={() => requestClearGoal(sessionID)}
            />
          </ClampedColumn>
          </ErrorBoundary>
        ),
        () => {
          setStatusDialogOpen(false)
          setStatusDialogSession(undefined)
          setStatusFindOpen(false)
          setScrollRef(undefined)
        },
      )
      context.ui.dialog.set({ size: "xlarge", centered: true })
      setStatusDialogOpen(true)
      setStatusDialogSession(sessionID)
    }

    /** RPC calls are routed to the plugin instance of the session's location. */
    const at = (sessionID: string) => {
      try {
        const location = context.data.session.get(sessionID)?.location ?? context.location
        return location ? { location } : undefined
      } catch {
        // The host's session lookup is the one unguarded call on the refresh path. A throw here must not
        // escape `refresh` at call time: the stale-chrome guard in the tick re-pulls through `refresh`
        // and a synchronous throw would break the for-loop before `.catch` is ever reached, stranding the
        // "goal checking" pill forever. Fall back to the plugin's own location, then to none (the RPC
        // routes to the default location).
        try {
          return context.location ? { location: context.location } : undefined
        } catch {
          return undefined
        }
      }
    }

    /**
     * The completion moment: when a goal goes live→terminal the ambient pill used to blink out
     * with no residual signal where the user was watching. The ack keeps one terminal snapshot
     * per session for `TERMINAL_ACK_MS` so the jump row can acknowledge the outcome
     * (achieved/impossible/failed; `cleared` is a deliberate reset and stays silent). Holds its
     * own copy of the snapshot — the entries cache may evict the goal before the ack expires.
     * Setup-scope and TUI-local like the pin registry: a transient view acknowledgment, not state.
     */
    const [terminalAcks, setTerminalAcks] = createSignal<Readonly<Record<string, { goal: GoalSnapshot; at: number }>>>({})
    // The check-flash window after a goal lands `achieved`: per session, self-terminating, setup-scope
    // like the ack registry. A view acknowledgment riding the breath's crest — never state, never stored.
    const [flashing, setFlashing] = createSignal<ReadonlySet<string>>(new Set())
    const releaseCompletion = (sessionID: string) => {
      try {
        if (hud.getHudSession() === sessionID) hud.setHudSession(undefined)
        hud.setContextOpen(false)
        hud.setContextIndex(0)
        hud.dropPin(sessionID)
      } catch {}
    }
    const noteTerminal = (sessionID: string, goal: GoalSnapshot) => {
      const ack = { goal, at: Date.now() }
      setTerminalAcks((previous) => ({ ...previous, [sessionID]: ack }))
      if (goal.status === "achieved") {
        setFlashing((previous) => new Set(previous).add(sessionID))
        timers.noteTerminal(ACK_FLASH_MS, () => setFlashing((previous) => {
          if (!previous.has(sessionID)) return previous
          const next = new Set(previous)
          next.delete(sessionID)
          return next
        }))
      }
      timers.noteTerminal(TERMINAL_ACK_MS, () => setTerminalAcks((previous) => {
        if (previous[sessionID]?.at !== ack.at) return previous
        const next = { ...previous }
        delete next[sessionID]
        return next
      }))
    }
    const dropTerminal = (sessionID: string) => {
      setTerminalAcks((previous) => {
        if (!previous[sessionID]) return previous
        const next = { ...previous }
        delete next[sessionID]
        return next
      })
      setFlashing((previous) => {
        if (!previous.has(sessionID)) return previous
        const next = new Set(previous)
        next.delete(sessionID)
        return next
      })
    }

    /**
     * Pull a fresh snapshot from the server and cache it. Never throws synchronously: every failure mode —
     * the host lookup in `at()` (guarded above), the RPC rejection, an unparseable payload — folds into the
     * promise, so a caller's `.catch(() => {})` — the stale-chrome guard in the tick — is the real boundary.
     * A synchronous escape used to break the guard's re-pull for-loop at the first affected session and
     * silently strand the ambient pill on "goal checking" forever (the 2026-11-16 23:35 live session).
     * Resolves false when the payload is malformed — the caller treats it exactly like a rejection (stale
     * chrome must never pass as fresh), and the next tick retries.
     */
    const refresh = makeGoalRefresh({
      get: (sessionID) => rpc.get({ sessionID }, at(sessionID)),
      put: (sessionID, goal) => put(sessionID, goal, true),
    })

    // `OPENCODE_GOAL_MIRROR=0` disables the mirror on BOTH sides. The server plugin already stops writing when the
    // flag is set (index.ts); without this guard the TUI would still read a mirror left behind by an earlier run
    // and paint that stale snapshot over a wedged RPC — so the "off" state only half-worked. Honor the same flag
    // here, where the read lives, so no mirror bytes (the user's condition text) are consumed when disabled.
    const goalMirror = process.env.OPENCODE_GOAL_MIRROR === "0" ? undefined : createGoalMirror()

    /**
     * Convergence fallback for a dead RPC + dropped `changed`: read the mirror file the server plugin writes on
     * every `changed` emission (same snapshot, same atomic write discipline), instead of the wedged RPC bridge.
     * Used only where a re-pull is already due (the 15s stale-chrome tick, a pump reconnect, a first view whose
     * pull failed); any failure keeps the cached entry, the same posture as a rejected re-pull. Directory-scoped
     * exactly like the `changed` intake, so a foreign project's record never paints here. Disabled with the flag
     * above: `refreshFromStorage` then behaves exactly like a missing mirror (false), never reading a stale file.
     */
    const refreshFromStorage = async (sessionID: string): Promise<boolean> => {
      try {
        const goal = goalMirror?.read(sessionID, context.location?.directory)
        if (goal === undefined) return false
        put(sessionID, goal, true)
        return true
      } catch {
        return false
      }
    }

    // When a planning placeholder was last seen per session. A re-pull's answer can be composed while
    // the planner still had no record and delivered after the arm event; this grace window keeps that
    // stale answer from being read as the freshly armed goal's completion. TUI-local, like the pin.
    const planningSeenAt = new Map<string, number>()

    const put = (sessionID: string, goal: GoalSnapshot | null, fromPull = false) => {
      // Completion-moment detection runs before the entries update: a live→terminal transition
      // arms the acknowledgment pill, a fresh live goal disarms any stale one. Best-effort.
      let planningInFlight = false
      try {
        const previous = entries()[sessionID]?.goal
        if (isPlanningSnapshot(goal, sessionID)) {
          planningSeenAt.set(sessionID, Date.now())
          if (planningSeenAt.size > 64) planningSeenAt.clear()
        }
        // The arm-time planner's bar is a live placeholder with no server record. A re-pull while the
        // planner runs (or a late one after the arm event) resolves null or a stale terminal record;
        // reading that as the placeholder's completion is what flashed a stale completion, closed the
        // HUD and dropped the indicator. Keep the placeholder until the real arm snapshot lands.
        planningInFlight = shouldKeepPlanningPlaceholder(previous, goal, sessionID, fromPull)
        // Same stale answer, delivered after arm: the cache now holds the real record, so identify it
        // by the planning window instead. Only pull-sourced answers are suppressed — a `changed`
        // event (including a user's `cleared`) is always authoritative.
        if (!planningInFlight && fromPull && isStalePlanningPull(planningSeenAt.get(sessionID), goal, Date.now())) planningInFlight = true
        // An identical snapshot changes nothing — skip re-arming so the ack window stays 45s from the transition.
        const unchanged = previous && goal ? goalsEqual(previous, goal) : false
        const wasLive = previous != null && isLive(previous.status)
        const nowTerminal = goal !== null && goal !== undefined && !isLive(goal.status)
        const gone = goal === null || goal === undefined || nowTerminal
        if (!planningInFlight && !unchanged && wasLive && gone) {
          // Every live→terminal (or cleared) intake releases the HUD arm, the context menu and the pin —
          // whether or not an acknowledgment pill arms. Nothing from the finished goal sticks around to
          // swallow Esc, re-open the card or re-pin its condition onto the next arm in this session.
          releaseCompletion(sessionID)
          if (goal && goal.status !== "cleared") noteTerminal(sessionID, goal)
        } else if (goal && isLive(goal.status)) {
          dropTerminal(sessionID)
        }
      } catch {
        // The acknowledgment is chrome; a failed probe must not break snapshot intake.
      }
      // Keep the live bar painted: a null/stale re-pull must not replace the placeholder in the cache
      // or the pill unmounts. The real arm snapshot has a different id and flows through normally.
      if (planningInFlight) return
      // The `get` RPC pull carries the context estimate and spend; `changed` events usually do not — carry both forward.
      const mergedGoal = preserveCarriedFields(entries()[sessionID]?.goal, goal)
      const mergedNow = Date.now()
      return setEntries((previous) => applySnapshot(previous, sessionID, mergedGoal, mergedNow, statusDialogSession()))
    }

    /** Lazily fetches a session's goal the first time a view asks for it; events keep it fresh afterwards. */
    const ensure = (sessionID: string) => {
      if (requested.has(sessionID)) return
      if (requested.size >= REQUESTED_CAP) requested.clear()
      requested.add(sessionID)
      // makeGoalRefresh resolves false on a malformed payload — release the marker on either failure
      // so the next render retries instead of black-holing this session's pill forever.
      refresh(sessionID)
        .then((ok) => {
          if (!ok) {
            requested.delete(sessionID)
            // RPC lost, but the persisted record may still answer: storage is not proxied through the RPC bridge.
            void refreshFromStorage(sessionID).catch(() => {})
          }
        })
        .catch(() => requested.delete(sessionID))
    }

    const live = (sessionID: string | undefined) => {
      try {
        if (!sessionID) return undefined
        ensure(sessionID)
        const goal = entries()[sessionID]?.goal
        return goal && isLive(goal.status) ? goal : undefined
      } catch {
        return undefined
      }
    }

    const currentSession = () => {
      try {
        const route = context.ui.router.current()
        return route.type === "session" ? route.sessionID : undefined
      } catch {
        return undefined
      }
    }

    const safeToast = (options: { title: string; message: string; variant?: "info" | "success" | "warning" | "error"; sessionID?: string; duration?: number }) => {
      try {
        context.ui.toast.show({ ...options, variant: options.variant ?? "info" })
      } catch {
        // Never let a toast failure take the plugin down with it.
      }
    }
    /**
     * One home for a failed-action toast: the full error goes to the host log (stack included), the
     * toast body carries only plain-language text with the operation in its title. `detail` adds the
     * target (a directory or file name) without dumping the thrown raw system message.
     */
    const toastError = (title: string, error: unknown, sessionID?: string, detail?: string) => {
      logUiError(title, error)
      safeToast({
        title,
        message: detail ? `${detail}: ${userFacingError(error)}` : userFacingError(error),
        variant: "error",
        duration: TOAST_ERROR_MS,
        sessionID,
      })
    }
    const onNotice = (notice: Notice) => {
      try {
        onNoticeInner(notice)
      } catch {
        safeToast({ title: "goal plugin notice handler failed", message: "see logs", variant: "error", duration: TOAST_WARNING_MS })
      }
    }
    const onNoticeInner = (notice: Notice) => {
      noteNotice(notice)
      const here = currentSession() === notice.sessionID
      if (notice.kind === "status") {
        // formatStatus() repeats the title in its first line ("Goal active: ..."); the dialog renders from the live snapshot itself.
        // Always open the detail view for the session the notice carries: the notice is the response to an explicit
        // /goal (or palette) action, so the sessionID identifies where to point it; the previous current-tab gate could
        // swallow the response entirely when the TUI route did not match.
        showStatusDialog(notice.sessionID, notice.message)
        return
      }
      const important = ATTENTION_KINDS.has(notice.kind)
      if (!here && !important) return
      // Passing sessionID lets the host offer an "Open" action when the notice belongs to a session family
      // that is not currently open (see the plugin toast adapter in the host sources, plugin/api.tsx).
      safeToast({
        title: `${goalGlyph(motionDisabled(process.env))} ${notice.title}`,
        message: notice.message,
        variant: notice.level,
        sessionID: notice.sessionID,
        duration: notice.level === "error" || notice.level === "warning" ? TOAST_WARNING_MS : TOAST_NOTICE_MS,
      })
      if (important)
        try {
          // Best-effort like the toast: a host-side notify failure (renderer gone, OS notification
          // refused, attention subsystem detached) must never surface as an unhandled rejection.
          void context.attention.notify({
            title: `OpenCode \u00B7 ${notice.title}`,
            message: notice.message,
            notification: { when: "blurred" },
            sound: { name: notice.kind === "achieved" ? "done" : "error", when: "blurred" },
          }).catch(() => {})
        } catch {
          // Attention is best-effort; the toast already landed.
        }
    }

    /**
     * Reconnecting pumps for the RPC event streams. The one-shot `events.on` subscriptions they replace
     * die permanently the moment the harness's shared event connection drops (a service handoff or a
     * dropped stream): the `@opencode/client` wrapper iterates the shared stream once and never re-opens
     * it, so a goal left mid-"checking" never receives the verdict's `changed` event again and the pill
     * strands until the whole TUI restarts (observed live: 77 consecutive HTTP 500s on /api/rpc/goal/get
     * in the background service, and zero `rpc.goal.changed` deliveries, over 26 minutes on 2026-11-17).
     * The pumps re-open the stream with a small backoff and run a catch-up re-pull after every reconnect,
     * so the pill converges to the server's truth within ~a second of the bus reviving instead of never.
     * A globalThis generation guard aborts a previous TUI plugin generation's pumps on re-setup, so the
     * pumps never multiply across hot reloads.
     */
    const pumpController = new AbortController()
    const PUMP_GENERATION_KEY = "__opencodeGoalTuiRpcPump__"
    const pumpGeneration = (globalThis as Record<string, unknown>)[PUMP_GENERATION_KEY]
    if (pumpGeneration instanceof AbortController) pumpGeneration.abort()
    ;(globalThis as Record<string, unknown>)[PUMP_GENERATION_KEY] = pumpController
    const handleChangedEvent = (event: unknown) => {
      try {
        const parsed = parseChangedEvent((event as { data?: unknown } | null | undefined)?.data)
        // Defense-in-depth: a bus that ever crosses processes/directories must not paint another
        // project's record onto this one (the RPC read paths enforce the same directory scope).
        // Fail open when this instance has no directory to compare against; null-goal clears carry
        // no directory and pass through.
        const local = context.location?.directory
        if (parsed && parsed.goal && local && !sameDirectory(parsed.goal.directory, local)) return
        if (parsed) put(parsed.sessionID, parsed.goal)
        if (statusDialogOpen()) void refreshOthers()
      } catch {
        // A malformed event must not take the plugin's render tree down.
      }
    }
    const handleNoticeEvent = (event: unknown) => {
      try {
        const notice = parseNotice((event as { data?: unknown } | null | undefined)?.data)
        if (notice) onNotice(notice)
      } catch {
        // Same.
      }
    }
    const reconnectCatchUp = () => {
      // A reconnect may have swallowed events; re-read the server's truth for every cached live/null entry.
      // Bounded by the entries cache (ENTRY_CAP) and runs at most once per reconnect.
      for (const sessionID of staleUnprovenSessionIDs(entries(), Date.now(), 0)) {
        void refreshThenStorage(() => refresh(sessionID), () => refreshFromStorage(sessionID))
      }
      if (statusDialogOpen()) void refreshOthers()
    }
    const pumpSleep = (ms: number, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) return resolve()
        const timer = setTimeout(() => {
          signal.removeEventListener("abort", onAbort)
          resolve()
        }, ms)
        const onAbort = () => {
          clearTimeout(timer)
          resolve()
        }
        signal.addEventListener("abort", onAbort, { once: true })
      })
    void pumpRpcEvent({
      name: "changed",
      signal: pumpController.signal,
      subscribe: () => rpc.events.subscribe("changed", { signal: pumpController.signal }),
      handle: handleChangedEvent,
      catchUp: reconnectCatchUp,
      sleep: pumpSleep,
    })
    void pumpRpcEvent({
      name: "notice",
      signal: pumpController.signal,
      subscribe: () => rpc.events.subscribe("notice", { signal: pumpController.signal }),
      handle: handleNoticeEvent,
      sleep: pumpSleep,
    })

    // One re-pull per session at a time. The 15s stale-chrome tick must not stack a second pull on a
    // hung first one: a late answer from the older pull can last-write-win through put() and roll a
    // live pill back to stale chrome, hiding the current agent activity. The guard is local to this
    // mount and cleared in finally so a rejected pull never black-holes a session forever.
    const repulling = new Set<string>()
    const repullStale = (sessionID: string): void => {
      if (repulling.has(sessionID)) return
      repulling.add(sessionID)
      void refreshThenStorage(() => refresh(sessionID), () => refreshFromStorage(sessionID))
        .finally(() => repulling.delete(sessionID))
    }

    // Minute-resolution clock, ticking only while some goal is active.
    timers.startClock(() => {
      if (Object.values(entries()).some((entry) => entry.goal?.status === "active")) setNow(Date.now())
      // Stale-chrome guard: the pill paints from the entries cache and never re-pulls otherwise, so one
      // dropped `changed` event strands "goal checking · Nm" on the jump row forever. Re-pull entries older
      // than STALE_LIVE_ENTRY_MS whose goal is live OR null (goal armed in another process on the same
      // directory, or the `changed` event was dropped); a terminal/null response flows through the normal
      // intake, arms the acknowledgment pill, and the stale chrome converges. Recently-terminal entries
      // get the same treatment inside RECENT_TERMINAL_WINDOW_MS: a record cleared in another process
      // right after the goal went terminal re-arms the intake instead of painting phantom chrome forever.
      const staleNow = Date.now()
      for (const sessionID of staleUnprovenSessionIDs(entries(), staleNow)) repullStale(sessionID)
      for (const sessionID of staleRecentlyTerminalSessionIDs(entries(), staleNow)) repullStale(sessionID)
      // Expiry: a terminal record whose re-pull window has lapsed leaves the cache outright — palette
      // predicates, pill memos and every `entries()[sid]?.goal` consumer stop seeing the finished record
      // instead of staying enabled (or armed) on it forever. The session an open dialog renders is kept.
      setEntries((previous) => dropSessions(previous, expiredTerminalSessionIDs(previous, staleNow, statusDialogSession()), statusDialogSession()))
      // A kept-open dialog's foreign-goals block comes solely from the `others()` signal; the tick used to
      // refresh cached session entries but not this list, so a dropped `changed` event left it stale forever.
      if (statusDialogOpen()) void refreshOthers()
    }, TICK_MS)

    // Reduced color: NO_COLOR / TERM=dumb also drop the plugin's chromatic accents (weight and glyphs carry meaning). Same env predicate as the motion guard.
    const reducedColor = motionDisabled(process.env)
    // In-modal copy acknowledgment: host toasts do not render above the modal, so the footer's copy button (and the `c` chord) flip its label to ✓ copied for a beat instead.
    const [statusCopied, setStatusCopied] = createSignal(false)
    // The dialog header's esc affordance hovers like every other clickable row: brightened + boldened. Setup-scope because the dialog closure is not a component.
    const [statusEscHovered, setStatusEscHovered] = createSignal(false)
    const flashStatusCopied = () => {
      setStatusCopied(true)
      timers.noteStatusCopy(COPY_ACK_MS, () => setStatusCopied(false))
    }
    type CopyWhat = "condition" | "reason" | "summary" | "verify" | "dossier" | "section"
    const copyLabel: Readonly<Record<CopyWhat, { title: string; message: string }>> = {
      condition: { title: "condition copied", message: "goal condition is on the clipboard" },
      reason: { title: "reason copied", message: "the evaluator's reason is on the clipboard" },
      summary: { title: "summary copied", message: "the summary is on the clipboard" },
      verify: { title: "verify tail copied", message: "the verifier output tail is on the clipboard" },
      dossier: { title: "dossier copied", message: "the goal dossier markdown is on the clipboard" },
      section: { title: "section copied", message: "the quoted dossier section is on the clipboard" },
    }
    const copyToClipboard = (text: string, sessionID: string | undefined, what: CopyWhat = "condition"): boolean => {
      try {
        const ok = context.renderer.copyToClipboardOSC52(text)
        const label = copyLabel[what]
        safeToast({
          title: ok ? label.title : "copy unavailable",
          message: ok ? label.message : "the terminal refused OSC52 clipboard access",
          variant: ok ? "success" : "warning",
          duration: TOAST_COPY_MS,
          sessionID,
        })
        return ok
      } catch (error) {
        toastError("copy failed", error, sessionID)
        return false
      }
    }
    const { exportDossier, verifyRecordAction, reachRecordAction, signRecordAction, attestSealedDossierAction, reviewRecordAction, sealRecordAction, dossierIndexAction } = createDossierActions({
      copyToClipboard: (report) => {
        try {
          return context.renderer.copyToClipboardOSC52(report)
        } catch {
          return false
        }
      },
      safeToast,
      toastError,
      directory: context.location?.directory,
    })
    // The HUD's clear affordances are one stray hover-click away from erasing an armed goal and its
    // history (the dialog's [clear goal], the card footer button, the danger row in the context menu,
    // and the palette command). Every clear path funnels through the host's native confirm dialog;
    // it fails closed — when the host dialog is unavailable or dismissed, nothing is cleared. The
    // message names what is actually lost so the decision is informed, not reflexive.
    const requestClearGoal = (sessionID: string | undefined) => {
      if (!sessionID) return
      try {
        const message = "Clear the armed goal and its history? This cannot be undone."
        void context.ui.dialog
          .confirm({ title: "Clear goal", message, label: { confirm: "clear goal", cancel: "keep" } })
          .then((ok) => {
            if (ok !== true) return
            // A confirmed wipe must never fail silently: report the rejection with the same
            // grammar as a failed copy, so the user learns the goal is still armed.
            const clearFailed = (error: unknown) =>
              toastError("clear failed", error, sessionID)
            try {
              void rpc.clear({ sessionID }, at(sessionID)).catch(clearFailed)
            } catch (error) {
              clearFailed(error)
            }
          })
          .catch(() => {
            // Fail closed: no confirmation, no clear.
          })
      } catch {
        // Fail closed: no confirmation, no clear.
      }
    }
    const openDashboard = (sessionID: string | undefined) => {
      if (!sessionID) return
      try {
        const g = entries()[sessionID]?.goal
        // showStatusDialog disarms the card at the choke point; nothing to reset here.
        showStatusDialog(sessionID, g?.condition ?? "goal")
      } catch {
        // Dialog reporting handles its own errors.
      }
    }
    // The ambient mount: the persistent pill stripe and its expanding HUD card, with their TUI-local
    // view state (pin registry, armed card session, context menu, breath). It renders through
    // `context.ui.slot` and owns the two HUD keymap layers; the dialog and completion intake read its
    // shared accessors below.
    const hud = createHudView({
      context,
      entries,
      now,
      live,
      terminalAcks,
      flashing,
      activity,
      statusDialogOpen,
      reducedColor,
      openDashboard,
      copyToClipboard,
      requestClearGoal,
      exportDossier,
    })
    context.ui.slot({ append: "session.composer.top", render: hud.render })
    hud.registerLayers(context.keymap)

    // Scrolling keys and the pin toggle for the status dialog. Plain arrow keys are safe here: the
    // commands are only enabled while the dialog is open, so they never intercept prompt editing.
    // Closing the dialog is
    // the host's job — `ui.dialog.show` puts the host in modal mode, whose built-in layer binds
    // escape and ctrl+c to dismiss the top dialog and run its onClose. The commands themselves are
    // the pure factory in core/dialog-keys.ts, so the advertised keymap is unit-tested without the
    // host.
    context.keymap.layer(() => ({
      mode: "global",
      priority: 100,
      enabled: () => statusDialogOpen(),
      commands: dialogStatusCommands({
        open: statusDialogOpen,
        findOpen: statusFindOpen,
        session: statusDialogSession,
        togglePin: hud.togglePin,
        // No iteration rail remains; the chord is a no-op until core/dialog-keys.ts drops it.
        toggleExpanded: () => {},
        condition: () => {
          const sessionID = statusDialogSession()
          return sessionID ? entries()[sessionID]?.goal?.condition : undefined
        },
        reason: () => {
          const sessionID = statusDialogSession()
          return sessionID ? entries()[sessionID]?.goal?.reason : undefined
        },
        transcriptFor: (row) => foreignLiveRows(others(), statusDialogSession())[row - 1]?.sessionID,
        openTranscript: (sessionID) => {
          try {
            context.ui.router.navigate({ type: "session", sessionID })
          } catch {
            // The host detached — the chord is chrome, not a command.
          }
        },
        foreignMoreVisible: () => foreignLiveRows(others(), statusDialogSession()).length > FOREIGN_ROWS_VISIBLE,
        toggleForeignMore: () => setForeignMoreExpanded((v) => !v),
        toggleView: () => setDialogView((v) => (v === "overview" ? "ledger" : v === "ledger" ? "dossier" : "overview")),
        copy: (text, sessionID, what) => copyToClipboard(text, sessionID, what),
        flashCopied: flashStatusCopied,
        scrollBy: (cells) => {
          scrollRef()?.scrollBy(cells)
        },
        scrollTo: (cell) => {
          scrollRef()?.scrollTo(cell)
        },
      }),
    }))

    const requestStatus = (): void => {
      const sessionID = currentSession()
      if (sessionID) void rpc.status({ sessionID }, at(sessionID)).catch((error) => logUiError("status request failed", error))
    }

    // The dossier palette commands all resolve the same live/queued goal and swallow every failure;
    // only the terminal action differs. Keep that lookup-and-ignore posture in one place.
    const runDossierAction = (action: (sessionID: string | undefined, goal: GoalSnapshot | null | undefined) => unknown): void => {
      try {
        const sessionID = currentSession()
        const goal = live(sessionID) ?? entries()[sessionID ?? ""]?.goal
        action(sessionID, goal)
      } catch {}
    }

    registerGlobalKeymap({
      addLayer: (factory) => context.keymap.layer(factory),
      live,
      currentSession,
      entries,
      statusDialogOpen,
      setContextOpen: (value) => hud.setContextOpen(value),
      setHudSession: (value) => hud.setHudSession(value),
      togglePin: hud.togglePin,
      copyToClipboard,
      requestStatus,
      requestClearGoal,
      runDossierAction,
      exportDossier,
      verifyRecordAction,
      reachRecordAction,
      signRecordAction,
      sealRecordAction,
      attestSealedDossierAction: (sessionID) => attestSealedDossierAction(sessionID, sessionID ? entries()[sessionID]?.goal : undefined),
      reviewRecordAction,
      dossierIndexAction,
    })

    return () => {
      timers.dispose()
      pumpController.abort()
      setTerminalAcks({})
      setFlashing(new Set<string>())
      setStatusDialogOpen(false)
      setStatusDialogSession(undefined)
      setStatusFindOpen(false)
      setScrollRef(undefined)
    }
  },
})
