/**
 * One shared way to start a live tab: a top-level session (never a subagent
 * child) that inherits the calling session's model and directory, takes an
 * optional first prompt queued on delivery, and is announced over RPC so a
 * connected TUI opens it as a real tab without stealing focus. The `tab_new`
 * tool, the manual `@tab` prompt directive and the `newTab` RPC all start
 * tabs through here so the inheritance and the failure warnings cannot drift
 * between entry points.
 */
import type { Plugin } from "@opencode/plugin"
import { errorSignature } from "../../core/errors/index.ts"
import type { Logger } from "../../runtime/ports.ts"

export interface LiveTabDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  /** Announce the new session as a real tab in a connected TUI (fire-and-forget). */
  readonly emitTab: (sessionID: string) => void
  /** Warning-label prefix naming the entry point, e.g. `tab_new` or `@tab directive`. */
  readonly source: string
}

export interface LiveTabInput {
  /** Session the tab is started from; its model and directory are inherited. */
  readonly callerSessionID?: string
  readonly title: string
  readonly prompt?: string
}

export interface LiveTabResult {
  readonly id: string
  readonly title: string
}

/** Create the top-level tab, queue its first prompt, and announce it. Title is trimmed here. */
export async function createLiveTab(deps: LiveTabDeps, input: LiveTabInput): Promise<LiveTabResult> {
  const { ctx, log, emitTab, source } = deps
  const title = input.title.trim()
  const prompt = input.prompt ?? ""
  // Root cause of a new tab landing on a fixed default model: session.create was called without `model`,
  // so the host applied its global default instead of the calling session's current model. Inherit it.
  const model = await inheritedSessionModel(ctx, input.callerSessionID, log, source)
  // The new tab opens where the calling session runs, not where this instance loaded:
  // an instance serving a moved session must not strand the tab in its own project.
  const directory = (await callerDirectory(ctx, input.callerSessionID, log, `${source} caller directory read failed; using instance directory`)) ?? ctx.location.directory
  // In-process host call: `parentID: null` forces a top-level tab rather than a subagent child.
  const created = await ctx.session.create({ title, location: { directory }, parentID: null, ...(model ? { model } : {}) })
  if (prompt.trim()) await ctx.session.prompt({ sessionID: created.id, text: prompt, delivery: "queue" })
  // Surface the new session as a real tab in the TUI strip. Best-effort: a failed emit must not fail creation.
  try {
    emitTab(created.id)
  } catch (error) {
    // The RPC bus may be unavailable (headless, tabs disabled); the session still exists.
    // Warn first, fenced: async emit rejections already warn through setup's `quiet` sink, but a
    // synchronous throw reaches only this catch — silently, the tab never opens in the TUI while
    // the caller still claims it does. One emit per creation, so no dedupe is needed.
    try {
      log.warn(`${source} tab emit failed; session created but not announced in the TUI`, { sessionID: created.id, error: errorSignature(error) })
    } catch {
      // The creation itself is the contract; logging is best-effort.
    }
  }
  return { id: created.id, title }
}

/** The calling session's host record, or undefined when it has none / can't be read. A missing
 *  caller or host read failure must not block the caller; warn first, fenced: silently
 *  recreates the wrong-model / wrong-directory bugs this inheritance exists to fix, and a
 *  throwing logger must not turn the fallback into a tab-creation failure. */
async function readCallerSession(ctx: Plugin.Context, sessionID: string | undefined, log: Logger, failureMessage: string) {
  if (!sessionID) return undefined
  try {
    return await ctx.session.get({ sessionID })
  } catch (error) {
    try {
      log.warn(failureMessage, { sessionID, error: errorSignature(error) })
    } catch {
      // The fallback below is the contract; logging is best-effort.
    }
    return undefined
  }
}

/** The calling session's current model in `session.create` shape, or undefined when it has none / can't be read. */
async function inheritedSessionModel(ctx: Plugin.Context, sessionID: string | undefined, log: Logger, source: string) {
  const current = (await readCallerSession(ctx, sessionID, log, `${source} inherited model read failed; using host default`))?.model
  if (!current) return undefined
  return { id: current.id, providerID: current.providerID, ...(current.variant ? { variant: current.variant } : {}) }
}

/** The directory the calling session currently runs in, or undefined when it has none / can't be read. */
export async function callerDirectory(ctx: Plugin.Context, sessionID: string | undefined, log: Logger, failureMessage: string): Promise<string | undefined> {
  const directory = (await readCallerSession(ctx, sessionID, log, failureMessage))?.location?.directory
  return typeof directory === "string" && directory ? directory : undefined
}
