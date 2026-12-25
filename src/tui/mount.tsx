/**
 * The ambient composer mount: the work-loop idle timer and the live agent-activity icon on the host's
 * jump-to-latest row (the 1-row strip directly above the input prompt), claimed through the
 * `session.composer.top` slot. Work snapshots are polled once a second at setup scope so the countdown
 * survives slot disposal, hiding and remounting; the row itself is purely presentational and renders
 * through the host's own UI primitives and theme tokens.
 */
import { Plugin } from "@opencode/plugin/tui"
import type { ColorInput } from "@opentui/core"
import type { JSX } from "@opentui/solid"
import { createSignal, Show, ErrorBoundary } from "solid-js"
import type { WorkLoopSnapshot } from "../core/foundation/types.ts"
import type { SandboxChip } from "../core/foundation/sandbox.ts"
import { GoalRpc } from "../runtime/rpc.ts"
import { motionDisabled, workIdleText } from "../core/ui/hud.ts"
import { intentAccent, intentForActivity, intentGlyph, intentWord, type AgentIntent, type ActivityMap } from "./intent.ts"
import { createWorkLoopPoller } from "./app-helpers.ts"

/** The plugin setup context, derived from the host definition so no subpath import is needed. */
type SetupContext = Parameters<Parameters<typeof Plugin.define>[0]["setup"]>[0]

export interface HudViewDeps {
  /** The live plugin context: theme tokens and the host UI surface. */
  readonly context: SetupContext
  /** Live per-session tool activity keyed by session id. */
  readonly activity: () => ActivityMap
  /** The session's sandbox chip, or undefined when no restriction is active and none is due. */
  readonly sandboxFor?: (sessionID: string) => SandboxChip | undefined
}

/**
 * Owner of the ambient mount's render tree: registers its render function on the composer-top slot and
 * polls the surviving `work` RPC method for every mounted session.
 */
export const createHudView = (deps: HudViewDeps) => {
  const { context, activity } = deps
  // Reduced motion/color: evaluated once — a user toggling NO_COLOR mid-session gets it on next launch.
  const reducedColor = motionDisabled(process.env)

  // Work-loop snapshots, keyed by session, at setup scope: they outlive any one slot mount. The poll
  // used to live in a per-render effect, so a host session switch that disposed or hid the slot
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
    // The poller advances the clock only after a successful read (its markTick): a failed poll
    // must freeze the last paint, not tick a countdown the server no longer confirms.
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
      // An idle stripe must never keep a host (or a test) process alive on its own.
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

  /** One row on the composer stripe: activity icon + word, then the work idle timer when armed. */
  const render = (props: { readonly sessionID: string }): JSX.Element => {
    // The setup-scope poll owns the interval and the snapshots; this mount only registers its
    // session and reads its own record, so the paint survives this slot's disposal, hiding and
    // remounting alike.
    registerWorkSession(props, () => props.sessionID)
    const intent = (): AgentIntent | undefined => intentForActivity(activity()[props.sessionID])
    const workText = (): string => {
      const work = workBySession()[props.sessionID] ?? null
      if (!work) return ""
      // Local execution is the moment the session went active: the polled snapshot can still carry
      // the idle clock for a beat, so an in-flight tool call — or the execution-started `thinking`
      // / approval `waiting` notice — paints the active text at once, ahead of the next poll.
      // Outcome notices (`done`/`error`) are not live execution (the turn ended), so the
      // snapshot's own idle paint stands for them.
      const live = activity()[props.sessionID]
      const executing = live !== undefined && (Object.keys(live.calls).length > 0 || live.notice === "thinking" || live.notice === "waiting")
      return workIdleText(executing ? { ...work, idleSinceMs: undefined } : work, workNow())
    }
    const sandbox = (): SandboxChip | undefined => deps.sandboxFor?.(props.sessionID)
    const sandboxColor = (chip: SandboxChip): ColorInput =>
      chip.warning && !reducedColor ? context.theme.text.feedback.warning.base : context.theme.text.muted
    const accent = (value: AgentIntent): ColorInput => {
      if (reducedColor) return context.theme.text.muted
      switch (intentAccent(value)) {
        case "info": return context.theme.text.feedback.info.base
        case "warning": return context.theme.text.feedback.warning.base
        case "success": return context.theme.text.feedback.success?.base ?? context.theme.text.feedback.info.base
        case "error": return context.theme.text.feedback.error?.base ?? context.theme.text.feedback.warning.base
        default: return context.theme.text.muted
      }
    }
    return (
      // A render-frame exception on the composer row must never take the host UI down.
      <ErrorBoundary fallback={() => <box />}>
        <Show when={intent() !== undefined || workText() !== "" || sandbox() !== undefined}>
          <box position="absolute" top={-1} left={0} height={1} flexDirection="row">
            <Show when={intent()}>
              {(value) => (
                <text fg={accent(value())} wrapMode="none" flexShrink={0}>
                  {intentGlyph(value(), reducedColor)}{" "}{intentWord(value())}
                </text>
              )}
            </Show>
            <Show when={workText()}>
              {(text) => (
                <text fg={intent() ? context.theme.text.faint : context.theme.text.muted} wrapMode="none" flexShrink={0}>
                  {intent() ? " · " : ""}{text()}
                </text>
              )}
            </Show>
            <Show when={sandbox()}>
              {(chip) => (
                <text fg={sandboxColor(chip())} wrapMode="none" flexShrink={0}>
                  {intent() !== undefined || workText() !== "" ? " · " : ""}{chip().text}
                </text>
              )}
            </Show>
          </box>
        </Show>
      </ErrorBoundary>
    )
  }

  // Claim the composer-top slot for the activity/work stripe.
  context.ui.slot({ append: "session.composer.top", render })

  return {
    render,
    dispose: disposeWorkPoll,
  }
}
