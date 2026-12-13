/** Bare `/loop` handler: deferred update check / status. Owned by the loop command, never imported by `/goal`. */
import type { Plugin } from "@opencode/plugin"
import type { GoalConfig } from "../../core/foundation/config.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { EmitterPort } from "../../runtime/ports.ts"
import { userFacingError } from "../../core/errors/user-facing.ts"
import { update as cliUpdate } from "../../../bin/goal-loop.mjs"

export interface BareLoopDeps {
  readonly ctx: Plugin.Context
  readonly config: GoalConfig
  readonly probe: boolean
  /** Nested headless workers share the owner's storage but do not own the install: bare `/loop` is status-only there, never an update check. */
  readonly nestedHeadless: boolean
  readonly lifetime: AbortController
  readonly emit: EmitterPort
  readonly controller: GoalController
  /** Queue counts for bare `/loop` status, independent of the update check; the same notice serves both admission paths. */
  readonly queueStatus?: (sessionID: string) => { readonly ok: boolean; readonly reason: string }
  /** Update check; defaults to the CLI `update`. Tests inject a stub to drive the notice behaviorally. */
  readonly runUpdate?: typeof cliUpdate
}

/** Bare `/loop` = deferred update check; the timer set is returned so setup teardown can clear it. */
export function createBareLoopHandler(deps: BareLoopDeps) {
  const { ctx, config, probe, nestedHeadless, lifetime, emit, controller } = deps
  const runUpdate = deps.runUpdate ?? cliUpdate
  // `plugins[].options.update` is the one source of truth, already parsed into `config.update` alongside
  // every other option. The check never blocks prompt admission: it is deferred to the next macrotask,
  // so a fast plugin disposal aborts it before any network request leaves the machine. An immediate
  // toast tells the user the check started; a second toast carries the result. `mode: off`, probe mode
  // and nested headless workers keep the old status-only behavior: an auto-update can rewrite the
  // owner's installed plugin config, and a nested worker does not own the install.
  const updateTimers = new Set<ReturnType<typeof setTimeout>>()
  // Only called from handleBareLoop after the status-only guards, so no guard repeats here.
  const scheduleUpdateCheck = (sessionID: string) => {
    if (probe || config.update.mode !== "auto") return
    emit.notice({
      sessionID,
      kind: "set",
      level: "info",
      title: "goal-loop update",
      message: `Checking GitHub for the ${config.update.channel} channel…`,
    })
    const timer = setTimeout(() => {
      updateTimers.delete(timer)
      if (lifetime.signal.aborted) return
      void (async () => {
        try {
          // The update scope is the session's own project config, which may differ from this
          // instance's project when the session moved: resolve per session, instance dir fallback.
          let cwd: string = ctx.location.directory
          try {
            const directory = (await ctx.session.get({ sessionID })).location.directory
            if (typeof directory === "string" && directory) cwd = directory
          } catch {
            // Fall back to the instance directory below.
          }
          const result = await runUpdate([], { env: process.env, cwd })
          const text = (result.stdout || result.stderr).trim() || "Update check produced no output."
          if (!lifetime.signal.aborted) emit.notice({
            sessionID,
            kind: "set",
            level: result.code === 0 ? "info" : "warning",
            title: "goal-loop update",
            message: text,
          })
        } catch (error) {
          if (!lifetime.signal.aborted) emit.notice({
            sessionID,
            kind: "set",
            level: "warning",
            title: "goal-loop update",
            message: `Could not check for updates. ${userFacingError(error)}`,
          })
        }
      })()
    }, 0)
    updateTimers.add(timer)
  }
  const handleBareLoop = async (sessionID: string): Promise<"update" | "status"> => {
    // Report the queue when a loop is running, so "is my loop alive?" has one answer path on both
    // admission entries (the registered command and the raw `/loop[-N|=N]` prompt hook).
    const queue = deps.queueStatus?.(sessionID)
    if (queue?.ok) emit.notice({ sessionID, kind: "loop", level: "info", title: "goal-loop", message: `Queue loop: ${queue.reason}` })
    if (probe || nestedHeadless || config.update.mode !== "auto") {
      await controller.status(sessionID)
      return "status"
    }
    scheduleUpdateCheck(sessionID)
    return "update"
  }
  return { handleBareLoop, updateTimers }
}
