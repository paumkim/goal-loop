/**
 * The plugin's adapters from OpenCode's host context to the runtime's narrow ports:
 * the session calls the controller drives, and the RPC/emitter surface clients read.
 * Kept out of setup() so the composition root stays a wiring list.
 */
import { errorSignature } from "../core/errors/index.ts"
import type { Plugin } from "@opencode/plugin"
import type { UsageSnapshot, WorkLoopSnapshot } from "../core/foundation/types.ts"
import { parseBool } from "../core/parse.ts"
import { createGoalMirror, mirrorEnabledForEnv } from "../core/judging/mirror.ts"
import type { GoalController } from "../runtime/controller.ts"
import { createRpcHandlers } from "../runtime/rpc-handlers.ts"
import { GoalRpc } from "../runtime/rpc.ts"
import type { EmitterPort, Logger, SessionPort } from "../runtime/ports.ts"

/** Host usage info -> the runtime snapshot. Missing fields read as zero, never as NaN. */
function toUsage(info: { cost?: number; tokens?: Partial<{ input: number; output: number; reasoning: number; cache: { read: number; write: number } }> }): UsageSnapshot {
  const tokens = info.tokens ?? {}
  return {
    cost: info.cost ?? 0,
    input: tokens.input ?? 0,
    output: tokens.output ?? 0,
    reasoning: tokens.reasoning ?? 0,
    cacheRead: tokens.cache?.read ?? 0,
    cacheWrite: tokens.cache?.write ?? 0,
  }
}

/**
 * `resetPending` is shared with the compaction hook: a cold compact marks the session so the
 * hook installs COLD_REPLAY instead of a generated summary. On failure the mark is dropped so a
 * later ordinary compaction keeps its normal summary; ordinary auto-compaction never passes `cold`.
 */
export function createSessionPorts(ctx: Plugin.Context, resetPending: Map<string, string>): SessionPort {
  return {
    prompt: async ({ sessionID, text, delivery, files, agents, skills }) => {
      await ctx.session.prompt({ sessionID, text, delivery, files, agents, skills } as Parameters<typeof ctx.session.prompt>[0])
    },
    synthetic: async (input) => {
      await ctx.session.synthetic(input as Parameters<typeof ctx.session.synthetic>[0])
    },
    usage: async (sessionID) => toUsage(await ctx.session.get({ sessionID })),
    compact: async (sessionID, opts) => {
      if (opts?.cold) resetPending.set(sessionID, "")
      try {
        await ctx.session.compact({ sessionID } as Parameters<typeof ctx.session.compact>[0])
      } catch (error) {
        if (opts?.cold) resetPending.delete(sessionID)
        throw error
      }
    },
  }
}

export interface RpcWiringDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  /** Probe mode is read-only storage, so the backstop mirror is disabled there. */
  readonly probe: boolean
}

export interface RpcWiring {
  /**
   * Stable forwarder: the controller, messaging and the commands hold it from setup start, while
   * the real emitter is installed only by `register()`. Before that, emitted events are dropped.
   */
  readonly emitter: EmitterPort
  /** Fire a `tab` event (new-session tabs); a no-op until `register()`. */
  emitTab(sessionID: string): void
  /** Register the RPC surface and install the real emitter. Call once the controller exists. */
  register(controller: GoalController): Promise<void>
  /** Late-bound work-loop snapshot for the status RPC: the watcher is built after registration. */
  setWorkStatus(read: (sessionID: string) => WorkLoopSnapshot | undefined): void
}

export function createRpcWiring({ ctx, log, probe }: RpcWiringDeps): RpcWiring {
  let workStatus: (sessionID: string) => WorkLoopSnapshot | undefined = () => undefined
  let emitTab: (sessionID: string) => void = () => {}
  let real: EmitterPort = { changed: () => {}, notice: () => {} }
  const emitter: EmitterPort = {
    changed: (sessionID, goal) => real.changed(sessionID, goal),
    notice: (notice) => real.notice(notice),
  }
  return {
    emitter,
    emitTab: (sessionID) => emitTab(sessionID),
    async register(controller) {
      const rpc = await ctx.rpc.register(GoalRpc, createRpcHandlers({ controller, log, workStatus: (sessionID) => workStatus(sessionID) }))
      const quiet = (error: unknown) => log.warn("goal event emit failed", { error: errorSignature(error) })
      emitTab = (sessionID) => void rpc.events.emit("tab", { sessionID }).catch(quiet)
      // Backstop mirror of the latest snapshot: the TUI reads it when both RPC paths are wedged (see core/mirror.ts).
      // Disabled in probe mode (read-only storage) and by a canonical false spelling (0/false/no/off, any
      // case, trimmed) in GOAL_LOOP_MIRROR; garbage/empty/unset keep it enabled (warned below).
      // Best-effort, never throws.
      const mirrorEnv = process.env.GOAL_LOOP_MIRROR
      const mirrorEnabled = !probe && mirrorEnabledForEnv(mirrorEnv)
      if (!probe && mirrorEnv !== undefined && mirrorEnv.trim() !== "" && parseBool(mirrorEnv) === undefined) {
        try {
          log.warn("GOAL_LOOP_MIRROR has unrecognized value; mirror remains enabled", { value: mirrorEnv })
        } catch {
          // The never-throws contract outranks the log line.
        }
      }
      const mirror = mirrorEnabled ? createGoalMirror() : undefined
      real = {
        changed: (sessionID, goal) => {
          if (mirror) {
            try {
              if (goal) mirror.write(goal)
              else mirror.remove(sessionID)
            } catch (error) {
              log.warn("goal mirror write failed", { error: errorSignature(error) })
            }
          }
          return void rpc.events.emit("changed", { sessionID, goal }).catch(quiet)
        },
        notice: (notice) => void rpc.events.emit("notice", { ...notice }).catch(quiet),
      }
    },
    setWorkStatus(read) {
      workStatus = read
    },
  }
}
