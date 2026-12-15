/**
 * Reconnecting pumps for the TUI's RPC event streams. The one-shot `events.on` subscriptions they
 * replace die permanently the moment the harness's shared event connection drops (a service handoff
 * or a dropped stream): the `@opencode/client` wrapper iterates the shared stream once and never
 * re-opens it, so notices stop arriving until the whole TUI restarts.
 *
 * The pumps re-open the stream with a small backoff, so the TUI converges back to the server's truth
 * within ~a second of the bus reviving instead of never. A globalThis generation guard aborts a
 * previous TUI plugin generation's pumps on re-setup, so the pumps never multiply across hot reloads.
 */
import { pumpRpcEvent } from "../core/ui/rpc-pump.ts"
import { abortableSleep } from "../core/foundation/abort-sleep.ts"
import { parseNotice } from "../core/coordinator/wire.ts"
import type { Notice } from "../core/foundation/types.ts"
import { logUiError } from "./app-helpers.ts"

export interface RpcPumpDeps {
  /** Open a fresh subscription on the shared bus (routed through the caller's RPC bridge). */
  readonly subscribe: (name: "notice" | "tab", signal: AbortSignal) => AsyncIterable<unknown>
  /** Handle a parsed notice. */
  readonly onNotice: (notice: Notice) => void
  /** Open a `tab` event's session as a real tab in the strip (never focuses the user's current tab). */
  readonly onTab: (sessionID: string) => void
}

/** Starts both pumps. Returns an abort handle for plugin teardown. */
export const createRpcPump = (deps: RpcPumpDeps): { abort: () => void } => {
  const controller = new AbortController()
  const PUMP_GENERATION_KEY = "__opencodeGoalTuiRpcPump__"
  const generation = (globalThis as Record<string, unknown>)[PUMP_GENERATION_KEY]
  if (generation instanceof AbortController) generation.abort()
  ;(globalThis as Record<string, unknown>)[PUMP_GENERATION_KEY] = controller

  // A malformed event repeats at stream cadence and logUiError has no dedup: name each stream's
  // drop once per pump (the work-loop poll's one-slot posture) so a flapping bus cannot flood.
  const dropLogged = new Set<string>()
  const parsedOrDropped = <T>(name: string, parsed: T | undefined, event: unknown): T | undefined => {
    if (parsed === undefined && !dropLogged.has(name)) { dropLogged.add(name); logUiError(`${name} event dropped (unparsable)`, event) }
    return parsed
  }

  const handleNoticeEvent = (event: unknown) => {
    try {
      const notice = parsedOrDropped("notice", parseNotice((event as { data?: unknown } | null | undefined)?.data), event)
      if (notice) deps.onNotice(notice)
    } catch (error) {
      logUiError("notice event handler failed", error)
      // A malformed event must not take the plugin's render tree down.
    }
  }
  const handleTabEvent = (event: unknown) => {
    try {
      const sessionID = (event as { data?: { sessionID?: unknown } } | null | undefined)?.data?.sessionID
      if (typeof sessionID === "string" && sessionID) deps.onTab(sessionID)
      else parsedOrDropped("tab", undefined, event)
    } catch (error) {
      logUiError("tab event handler failed", error)
      // Same.
    }
  }
  // The core pump's diagnostics sink: a dropped or ended stream would otherwise only show up as
  // quietly missing notices while the pumps re-subscribe.
  const pumpLog = (event: string, detail?: Record<string, unknown>) => logUiError(event, detail)
  void pumpRpcEvent({
    name: "notice",
    signal: controller.signal,
    subscribe: () => deps.subscribe("notice", controller.signal),
    handle: handleNoticeEvent,
    sleep: abortableSleep,
    log: pumpLog,
  })
  void pumpRpcEvent({
    name: "tab",
    signal: controller.signal,
    subscribe: () => deps.subscribe("tab", controller.signal),
    handle: handleTabEvent,
    sleep: abortableSleep,
    log: pumpLog,
  })
  return { abort: () => controller.abort() }
}
