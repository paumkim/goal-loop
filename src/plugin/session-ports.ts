/**
 * The plugin's SessionPort adapter: the one place that maps OpenCode's context session
 * methods onto the runtime's narrow port shape.
 *
 * Kept out of setup() so the composition root stays a wiring list; the cold-compact
 * bookkeeping in `compact` is the only state this adapter touches.
 */
import type { Plugin } from "@opencode/plugin"
import type { UsageSnapshot } from "../core/foundation/types.ts"
import type { SessionPort } from "../runtime/ports.ts"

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
