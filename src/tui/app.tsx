/**
 * Terminal UI for goal-loop: the work-loop idle timer and live agent-activity icon painted on the
 * host's jump-to-latest row (claimed through the `session.composer.top` slot), notice toasts,
 * opening a `tab` event's session, and the bare `stop` control word plus the `@tab <task>`
 * trigger intercepted before submit. All loop state lives in the server plugin and arrives over RPC.
 */
import { Plugin } from "@opencode/plugin/tui"
import { createSignal } from "solid-js"
import { applyIntentSignal, INTENT_TTL_MS, fadeNotice, NOTICE_SIGNALS, type IntentSignal, type ActivityMap } from "./intent.ts"
import { createTimerBookkeeping, createToaster, logUiError } from "./app-helpers.ts"
import { createHudView } from "./mount.tsx"
import { createNotices } from "./notices.ts"
import { createRpcPump } from "./rpc-pump-setup.ts"
import { createWorkStopCommand, PROMPT_CLEAR_COMMAND_ID } from "./work-stop.ts"
import { GoalRpc } from "../runtime/rpc.ts"
import { readRunState } from "../runtime/run-state.ts"
import { resolveProjectRoot } from "../core/coordinator/git.ts"
import { effectiveSandbox, isUntrustedModel, resolveSandboxPolicy, sandboxChip, type SandboxChip } from "../core/foundation/sandbox.ts"

export default Plugin.define({
  id: "goal-loop.tui",
  setup(context) {
    // The server plugin registers nothing while goal-loop is stopped; mounting the stripe anyway would
    // leave a composer row talking to an RPC that does not exist.
    if (readRunState(process.env, resolveProjectRoot(context.location?.directory ?? process.cwd())).stopped) return
    const timers = createTimerBookkeeping()
    // The surviving contract: the `work` RPC method and the `notice` / `tab` events.
    const rpc = context.client.rpc(GoalRpc)
    // Live tool activity, keyed by session — the icon that rides the composer stripe. View-local:
    // the host's typed event stream is the only source of truth (`session.tool.called` has no tool
    // name; `session.tool.input.started` does), and every signal is folded through the pure reducer.
    // In-flight calls retire on the host's tool-result events; only outcome notices get a fade
    // timer, and an interrupted turn cancels its session's pending fade.
    const [activity, setActivity] = createSignal<ActivityMap>({})
    // The sandbox chip is computed from local session data (model, metadata, location), so it
    // needs no RPC: a revision signal bumped by the host's own events re-reads `session.get` and
    // repaints. Without it a `/sandbox` change or a model switch would show stale chip text.
    const sandboxPolicy = resolveSandboxPolicy(context.options?.sandbox, () => {})
    const [sandboxRevision, setSandboxRevision] = createSignal(0)
    const bumpSandbox = () => setSandboxRevision((revision) => revision + 1)
    const sandboxFor = (sessionID: string): SandboxChip | undefined => {
      sandboxRevision()
      const info = context.data.session.get(sessionID)
      const root = resolveProjectRoot(info?.location?.directory ?? context.location?.directory ?? process.cwd())
      const state = effectiveSandbox(sandboxPolicy, { root, model: info?.model, metadata: info?.metadata })
      return sandboxChip(state, isUntrustedModel(sandboxPolicy, info?.model))
    }
    const noteSignal = (signal: IntentSignal): void => {
      const sid = signal.sessionID
      if (!sid) return
      setActivity((previous) => applyIntentSignal(previous, signal))
      if (signal.type === "execution-interrupted") timers.clearIntent(sid)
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
      // Sandbox chip inputs: a `/sandbox` override and a provider/model switch both change it.
      context.data.on("session.metadata.updated", bumpSandbox),
      context.data.on("session.model.selected", bumpSandbox),
    )
    const currentSession = (): string | undefined => {
      try {
        const route = context.ui.router.current()
        return route.type === "session" ? route.sessionID : undefined
      } catch {
        return undefined
      }
    }
    const { safeToast, toastError } = createToaster({ showToast: (options) => context.ui.toast.show(options) })
    // The bare `stop` control word joins the host's input.submit chain ahead of the edit-buffer
    // submit: exactly `stop` in the main composer clears the draft and disarms the loop over RPC,
    // so no stop prompt ever reaches the model. `@tab <task>` rides the same command: it starts a
    // live tab over RPC and consumes the submit, so the task never reaches this session's model
    // and the user stays put. Any other text returns false and submits normally.
    const rpcAt = (sessionID: string): { location: { directory: string } } | undefined => {
      try {
        const location = context.data?.session?.get?.(sessionID)?.location ?? context.location
        return location ? { location } : undefined
      } catch {
        // No directory routing: the connected server still owns the session.
        return undefined
      }
    }
    context.keymap.layer(() => ({
      priority: 1,
      commands: [
        createWorkStopCommand({
          sessionID: currentSession,
          focusedEditor: () => context.renderer.currentFocusedEditor,
          clearPrompt: () => context.keymap.dispatch(PROMPT_CLEAR_COMMAND_ID),
          stopWork: async (sessionID) => {
            // The method's output schema is the contract: the host validates `stopped` as a boolean.
            return (await rpc.stop({ sessionID }, rpcAt(sessionID))) as { stopped: boolean }
          },
          startTab: async (sessionID, prompt) =>
            (await rpc.newTab({ sessionID, prompt }, rpcAt(sessionID))) as { tabID: string | null; title: string },
          toast: safeToast,
          toastError,
        }),
      ],
    }))
    // Notice delivery: the toast/attention fan-out for notices arriving over RPC.
    const notices = createNotices({
      currentSession,
      safeToast,
      notify: (input) => context.attention.notify(input),
    })
    const hud = createHudView({ context, activity, sandboxFor })
    // Reconnecting pumps for the `notice` and `tab` streams: they survive a dropped shared connection.
    const rpcPump = createRpcPump({
      subscribe: (name, signal) => rpc.events.subscribe(name, { signal }),
      onNotice: notices.onNotice,
      onTab: (sessionID) => {
        try {
          context.ui.tabs.open(sessionID)
        } catch (error) {
          logUiError("open tab failed", error)
        }
      },
    })
    return () => {
      timers.dispose()
      hud.dispose()
      rpcPump.abort()
    }
  },
})
