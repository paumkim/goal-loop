/**
 * The plugin's adapters from OpenCode's host context to the runtime's narrow ports:
 * the session calls the commands and tools drive, and the RPC/emitter surface clients read.
 * Kept out of setup() so the composition root stays a wiring list.
 */
import { errorSignature } from "../core/errors/index.ts"
import type { Plugin } from "@opencode/plugin"
import type { UsageSnapshot, WorkLoopSnapshot } from "../core/foundation/types.ts"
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

/** Session calls forwarded to the host. Context-reset marking stays with the callers that own a recap. */
export function createSessionPorts(ctx: Plugin.Context): SessionPort {
  return {
    prompt: async ({ sessionID, text, delivery, files, agents, skills }) => {
      await ctx.session.prompt({ sessionID, text, delivery, files, agents, skills } as Parameters<typeof ctx.session.prompt>[0])
    },
    synthetic: async (input) => {
      await ctx.session.synthetic(input as Parameters<typeof ctx.session.synthetic>[0])
    },
    usage: async (sessionID) => toUsage(await ctx.session.get({ sessionID })),
    compact: async (sessionID) => {
      await ctx.session.compact({ sessionID } as Parameters<typeof ctx.session.compact>[0])
    },
  }
}

export interface RpcWiringDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
}

export interface RpcWiring {
  /**
   * Stable forwarder: messaging and the commands hold it from setup start, while the real
   * emitter is installed only by `register()`. Before that, emitted events are dropped.
   */
  readonly emitter: EmitterPort
  /** Fire a `tab` event (new-session tabs); a no-op until `register()`. */
  emitTab(sessionID: string): void
  /** Register the RPC surface and install the real emitter. */
  register(): Promise<void>
  /** Late-bound work-loop snapshot for the status RPC: the watcher is built after registration. */
  setWorkStatus(read: (sessionID: string) => WorkLoopSnapshot | undefined): void
  /** Late-bound `stop` RPC: the watcher it disarms is built after registration. */
  setWorkStop(stop: (sessionID: string) => Promise<{ stopped: boolean }>): void
  /** Late-bound `newTab` RPC: the manual `@tab` trigger's tab starter, wired after registration. */
  setNewTab(newTab: (sessionID: string, prompt: string) => Promise<{ tabID: string | null; title: string }>): void
}

export function createRpcWiring({ ctx, log }: RpcWiringDeps): RpcWiring {
  let workStatus: (sessionID: string) => WorkLoopSnapshot | undefined = () => undefined
  // No handler yet is a wiring error, not a stopped loop: reject instead of answering a false success.
  let workStop: (sessionID: string) => Promise<{ stopped: boolean }> = async () => {
    throw new Error("work stop is not wired yet")
  }
  let newTab: (sessionID: string, prompt: string) => Promise<{ tabID: string | null; title: string }> = async () => {
    throw new Error("new tab is not wired yet")
  }
  let emitTab: (sessionID: string) => void = () => {}
  let real: EmitterPort = { notice: () => {} }
  const emitter: EmitterPort = {
    notice: (notice) => real.notice(notice),
  }
  return {
    emitter,
    emitTab: (sessionID) => emitTab(sessionID),
    async register() {
      const rpc = await ctx.rpc.register(GoalRpc, createRpcHandlers({ log, workStatus: (sessionID) => workStatus(sessionID), workStop: (sessionID) => workStop(sessionID), newTab: (sessionID, prompt) => newTab(sessionID, prompt) }))
      const quiet = (error: unknown) => log.warn("goal event emit failed", { error: errorSignature(error) })
      emitTab = (sessionID) => void rpc.events.emit("tab", { sessionID }).catch(quiet)
      real = {
        notice: (notice) => void rpc.events.emit("notice", { ...notice }).catch(quiet),
      }
    },
    setWorkStatus(read) {
      workStatus = read
    },
    setWorkStop(stop) {
      workStop = stop
    },
    setNewTab(handler) {
      newTab = handler
    },
  }
}
