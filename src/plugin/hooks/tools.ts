/** Tool registration and tool-execution hooks for the server plugin. */
import type { Plugin } from "@opencode/plugin"
import type { Logger, SessionPort } from "../../runtime/ports.ts"
import type { AgentMessaging } from "../../runtime/messaging.ts"
import {
  loadSessionReports,
  renderSessionReports,
  SESSION_REPORT_DIGEST_CHARS,
  SESSION_REPORT_MAX_CHARS,
} from "../../runtime/session-reports.ts"
import { registerSessionOnLease } from "../../core/coordinator/coordinator-identity.ts"
import { claimedSlugFromClaimOutput } from "../../core/coordinator/coordinator-wait.ts"
import { errorSignature } from "../../core/errors/index.ts"
import { evaluatorChildBySession } from "../../harness.ts"
import { handoffPathForSession } from "../goal-loop/work-directive.ts"
import { registerWorkspaceTool } from "./workspace-tool.ts"

export interface ToolDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly coordinatorStatePath: string | undefined
  readonly session: SessionPort
  readonly messaging: AgentMessaging
  readonly agentIdFor: (sessionID: string) => Promise<string>
  readonly replyViaJudge: (workerSessionID: string, sender: string, body: string) => Promise<boolean>
  readonly deliverMessageWake: (sessionID: string, address: string) => Promise<"steer" | undefined>
  readonly pendingMessageWakes: Map<string, { sessionID: string; attempts: number }>
  readonly resetPending: Map<string, string>
  readonly recapMaxLines: number
  readonly recapMaxChars: number
  readonly emitTab: (sessionID: string) => void
}

export async function registerTools(deps: ToolDeps): Promise<void> {
  const { ctx, log, probe, session, messaging, agentIdFor, replyViaJudge, deliverMessageWake, pendingMessageWakes, resetPending, recapMaxLines, recapMaxChars, emitTab } = deps
  // A failed report scan is not "no reports": log it and hand the caller the failure, or both report
  // tools would invent an empty digest (and `goal_msg_read` would drop the digest with no trace).
  const loadReports = async (): Promise<{ reports: Awaited<ReturnType<typeof loadSessionReports>>; failure: string | undefined }> => {
    try {
      return { reports: await loadSessionReports(ctx.storage, (error) => log.warn("session report has invalid shape", { error: errorSignature(error) })), failure: undefined }
    } catch (error) {
      log.warn("session reports load failed", { error: errorSignature(error) })
      return { reports: [], failure: errorSignature(error) }
    }
  }
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "goal_msg_send",
      description: "Send a message to another session (two-way parallel-work messaging). `to` is the recipient's session id (a `ses_...` id, worker or parent); it resolves to the address its owner reads. `text` is the body. Your message is tagged with your own parent session id so the recipient can reply with goal_msg_send. Set `ack: true` for a bare acknowledgment: it is still stored and readable, but it does not wake the recipient, so acknowledgments cannot ping-pong.",
      // Pinned: an unpinned tool is hidden from the budget-limited Code Mode catalog until
      // searched, and a reply is often the last step of a turn. Always listing it keeps one call.
      options: { codemode: true, pinned: true },
      input: {
        type: "object",
        properties: {
          to: { type: "string", description: "Recipient session id (worker or parent)" },
          text: { type: "string", description: "Message body" },
          ack: { type: "boolean", description: "Ack-only reply: deliver without waking the recipient" },
        },
        required: ["to", "text"],
      } as const,
      async execute(input, toolContext) {
        const to = typeof (input as { to?: unknown }).to === "string" ? (input as { to: string }).to.trim() : ""
        const text = typeof (input as { text?: unknown }).text === "string" ? (input as { text: string }).text : ""
        const rawAck = (input as { ack?: unknown }).ack
        const ack = rawAck === true
        if (!to || !text.trim()) return { content: "goal_msg_send needs a non-empty `to` session id and `text`." }
        // A present-but-non-boolean ack (ack:"true", ack:1) folded to false below: the message was sent
        // AND woke the recipient — the ping-pong an ack exists to prevent. Refuse before any lookup/send.
        if (rawAck !== undefined && typeof rawAck !== "boolean")
          return { content: "goal_msg_send `ack` must be a boolean when given; message not sent." }
        // One address function on both sides: goal_msg_read and the unread hint drain `agentIdFor(sessionID)`.
        // Start the sender lookup, then batch the recipient lookup only on the normal path — a judge message
        // never uses the recipient address and should not pay for a second host read.
        const fromLookup = agentIdFor(toolContext.sessionID)
        // Judge child: deliver the message through the one judge flow — wrapped plain text in, classified
        // reply out. No tool-calling wake, no goal_msg_read drain. `evaluatorChildBySession` maps worker -> child.
        const judgeOwner = [...evaluatorChildBySession.entries()].find(([, child]) => child === to)?.[0]
        if (judgeOwner) {
          let from: string
          try {
            from = await fromLookup
          } catch (error) {
            return { content: `goal_msg_send could not resolve the sender address (${errorSignature(error)}); message not sent.` }
          }
          const replied = await replyViaJudge(judgeOwner, from, text)
          // `replyViaJudge` already reports success by returning true. Counting the *sender's*
          // inbox said nothing about delivery to the recipient and depended on unrelated mail.
          return { content: replied
            ? `Judge replied to ${from}.`
            : `Judge could not produce a reply; no reply was delivered to ${from}.` }
        }
        let from: string
        let address: string
        try {
          ;[from, address] = await Promise.all([fromLookup, agentIdFor(to)])
        } catch (error) {
          return { content: `goal_msg_send could not resolve the session address (${errorSignature(error)}); message not sent.` }
        }
        // Wake on every real message. The old empty -> non-empty guard stranded a mailbox forever when one
        // wake was lost (host restart) or refused: later messages saw unread mail and skipped their wake.
        // The steer now carries the bodies and drains them on success, so goal_msg_read stays the manual
        // fallback; only acks stay inert, otherwise two sessions would ack each other forever.
        const retry = pendingMessageWakes.get(address)
        const message = await messaging.send(from, address, text, ack)
        let wake = ack ? "; ack (no wake)" : ""
        if (!probe && !ack) {
          const target = retry?.sessionID ?? to
          let delivered = await deliverMessageWake(target, address)
          // The addressed session can be gone (a worker that already finished). Fall back to the owner's own
          // session so a live parent still wakes and can drain the message addressed to it.
          if (delivered === undefined && target !== address) delivered = await deliverMessageWake(address, address)
          wake = delivered === undefined ? "; wake failed" : ""
        }
        return { content: `Sent to ${address} from ${from} (id ${message.id})${wake}.` }
      },
    })
    editor.add({
      name: "goal_reset_context",
      description: "Drop this session's older context in place and carry forward only a short recap you write yourself. `recap` is required and capped at 10 lines / 900 chars; before resetting, if the next turn needs facts the recap cannot carry, write your session-specific `.goal-loop/handoff-<sessionID>.md` in the project directory (call `goal_handoff_path` for exact path; overwrite, ≤15 lines; top `After: <short HEAD>·<date>`; bullets Done/Watch out/Noted for later) — the next context reads and deletes it, never appended or carried forward.",
      input: {
        type: "object",
        properties: {
          recap: { type: "string", description: "Compact latest-state handoff; a fresh session must be able to continue from it alone" },
        },
        required: ["recap"],
      } as const,
      async execute(input, toolContext) {
        const recap = typeof (input as { recap?: unknown }).recap === "string" ? (input as { recap: string }).recap : ""
        if (!recap.trim()) return { content: "goal_reset_context needs a non-empty `recap`." }
        // The recap is authored by the agent, never generated here. Enforce the cap before marking so an
        // oversized handoff cannot become the only thing carried into the next turn.
        const lines = recap.split("\n").length
        const chars = [...recap].length
        if (lines > recapMaxLines || chars > recapMaxChars) {
          return { content: `goal_reset_context recap is too long: ${lines} lines / ${chars} chars; limit is ${recapMaxLines} lines / ${recapMaxChars} chars. Shorten it and call again.` }
        }
        // Same one-shot path as /reset-context: the compaction hook consumes this mark once and installs a
        // per-session checkpoint carrying only the recap. No arm() or prompt here — normal evaluator and
        // no-progress rules govern what happens after the reset turn.
        resetPending.set(toolContext.sessionID, recap)
        try {
          await session.compact(toolContext.sessionID)
        } catch (error) {
          resetPending.delete(toolContext.sessionID)
          throw error
        }
        return { content: "Context reset. Same session ID; the next turn keeps only your recap as conversation history." }
      },
    })
    editor.add({
      name: "goal_handoff_path", description: "Return this session's private one-shot handoff-note path, relative to the project directory.",
      input: { type: "object", properties: {}, required: [] } as const,
      execute: async (_input, toolContext) => ({ content: handoffPathForSession(toolContext.sessionID) }),
    })
    editor.add({
      name: "goal_msg_read",
      description: "Read and clear messages addressed to your parent agent's session id. Reply to a sender by passing its `from` id as `to` in goal_msg_send.",
      // Pinned with goal_msg_send: reading the inbox is a mid-turn step, not a discovery task.
      options: { codemode: true, pinned: true },
      input: {
        type: "object",
        properties: {},
        required: [],
      } as const,
      async execute(_input, toolContext) {
        // The address lookup and the session-report load do not depend on each other; batch them so one
        // goal_msg_read call costs one round-trip instead of two.
        let agent: string
        let loadedReports: Awaited<ReturnType<typeof loadReports>>
        try {
          ;[agent, loadedReports] = await Promise.all([agentIdFor(toolContext.sessionID), loadReports()])
        } catch (error) {
          return { content: `goal_msg_read could not resolve your session address (${errorSignature(error)}); inbox not checked.` }
        }
        const messages = await messaging.drain(agent)
        const content = messages.length === 0
          ? `No messages for ${agent}.`
          : `${messages.length} message(s) for ${agent}:\n${messages.map((m) => `[${m.from}]${m.ack ? " (ack)" : ""} ${m.text}`).join("\n")}`
        if (loadedReports.failure !== undefined)
          return { content: `${content}\n\n[session reports unavailable: storage scan failed (${loadedReports.failure})]` }
        const digest = renderSessionReports(loadedReports.reports, 6, 200)
        return { content: digest ? `${content}\n\n[session reports]\n${digest}` : content }
      },
    })
    editor.add({
      name: "goal_session_reports",
      description:
        "Read the newest text report captured automatically from each session when its turn ends. " +
        "Without arguments you get one bounded digest line per session. Pass `sessionID` to read one " +
        "session's full stored report; the digest is never the whole captured text.",
      input: {
        type: "object",
        properties: {
          limit: { type: "number", description: "Maximum number of reports to show in the digest" },
          sessionID: { type: "string", description: "Read one session's full stored report instead of the digest" },
        },
        required: [],
      } as const,
      async execute(input) {
        const loadedReports = await loadReports()
        if (loadedReports.failure !== undefined)
          return { content: `Session reports unavailable: storage scan failed (${loadedReports.failure}).` }
        const reports = loadedReports.reports
        const requested = (input as { sessionID?: unknown }).sessionID
        // A present-but-non-string sessionID folded to "" and served the digest, as if no session was
        // asked for. Name the stored sessions instead, like the unknown-string path below.
        if (requested !== undefined && typeof requested !== "string") {
          const known = reports.map((r) => r.sessionID).join(", ")
          return { content: `goal_session_reports \`sessionID\` must be a string when given. Known sessions: ${known || "none"}.` }
        }
        const sessionID = typeof requested === "string" ? requested.trim() : ""
        if (sessionID) {
          const report = reports.find((r) => r.sessionID === sessionID)
          if (!report) {
            const known = reports.map((r) => r.sessionID).join(", ")
            return { content: `No stored session report for ${sessionID}. Known sessions: ${known || "none"}.` }
          }
          // The stored text is already capped at capture time; hand it over verbatim so an agent never
          // needs to go hunting through .goal-loop storage for a "full" text that was never retained.
          const capped = report.text.includes("chars cut]")
          return {
            content:
              `[${report.sessionID}] ${report.text}` +
              (capped ? "\n\nThe cut above happened at capture; the full turn text was not stored." : ""),
          }
        }
        const value = (input as { limit?: unknown }).limit
        // A present-but-invalid limit ("3", NaN, Infinity, null) folded to the default 8: a digest the
        // caller believed bounded to their number was served at a size they never chose. Absent stays 8.
        if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value)))
          return { content: "goal_session_reports `limit` must be a finite number when given." }
        const limit = typeof value === "number" ? Math.max(1, Math.floor(value)) : 8
        const digest = renderSessionReports(reports, limit)
        if (!digest) return { content: "No session reports yet." }
        const header =
          `Session report digests (${SESSION_REPORT_DIGEST_CHARS} chars each; stored text is capped at ` +
          `${SESSION_REPORT_MAX_CHARS} chars when captured). Pass sessionID=<id> for one session's full stored text.`
        return { content: `${header}\n${digest}` }
      },
    })
    editor.add({
      name: "tab_new",
      description:
        "Start a new top-level session tab instantly, in-process: one host call, no CLI spawn and no process " +
        "startup. `title` names the tab; `prompt` optionally queues its first turn. The created tab is top-level " +
        "(never a subagent child) and opens in a connected TUI without stealing focus; attach from a separate " +
        "terminal with the printed `opencode --session <id>` command.",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "Tab title" },
          prompt: { type: "string", description: "Optional first prompt to queue in the new tab" },
        },
        required: ["title"],
      } as const,
      async execute(input, toolContext) {
        const title = typeof (input as { title?: unknown }).title === "string" ? (input as { title: string }).title.trim() : ""
        if (!title) return { content: "tab_new needs a non-empty `title`." }
        // Probe mode is read-only; refuse before creating anything so a probing agent cannot mutate host state.
        if (probe) return { content: "tab_new is unavailable in probe (read-only) mode; no tab was created." }
        // A present-but-non-string prompt folded to "" AFTER session.create: the tab existed and the
        // prompt was silently dropped. Validate before creating anything.
        const rawPrompt = (input as { prompt?: unknown }).prompt
        if (rawPrompt !== undefined && typeof rawPrompt !== "string")
          return { content: "tab_new `prompt` must be a string when given; no tab was created." }
        const prompt = rawPrompt ?? ""
        // Root cause of a new tab landing on a fixed default model: session.create was called without `model`,
        // so the host applied its global default instead of the calling session's current model. Inherit it.
        const model = await inheritedSessionModel(ctx, toolContext?.sessionID, log)
        // The new tab opens where the calling session runs, not where this instance loaded:
        // an instance serving a moved session must not strand the tab in its own project.
        const directory = (await callerDirectory(ctx, toolContext?.sessionID, log, "tab_new caller directory read failed; using instance directory")) ?? ctx.location.directory
        // In-process host call: `parentID: null` forces a top-level tab rather than a subagent child.
        const info = await ctx.session.create({ title, location: { directory }, parentID: null, ...(model ? { model } : {}) })
        if (prompt.trim()) await ctx.session.prompt({ sessionID: info.id, text: prompt, delivery: "queue" })
        // Surface the new session as a real tab in the TUI strip. Best-effort: a failed emit must not fail the tool.
        try {
          emitTab(info.id)
        } catch (error) {
          // The RPC bus may be unavailable (headless, tabs disabled); the session still exists.
          // Warn first, fenced (mirroring inheritedSessionModel below): async emit rejections
          // already warn through setup's `quiet` sink, but a synchronous throw reaches only
          // this catch — silently, the tab never opens in the TUI while the result below
          // still claims it does. One emit per tool call, so no dedupe is needed.
          try {
            log.warn("tab_new tab emit failed; session created but not announced in the TUI", { sessionID: info.id, error: errorSignature(error) })
          } catch {
            // The fallback below is the contract; logging is best-effort.
          }
        }
        return { content: `Created tab "${title}" (${info.id}). It opens in the TUI; attach from another terminal with: opencode --session ${info.id}` }
      },
    })
  })
  await registerWorkspaceTool({
    ctx,
    log,
    probe,
    directoryFor: (sessionID) => callerDirectory(ctx, sessionID, log, "workspace caller directory read failed; using instance directory"),
  })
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
async function inheritedSessionModel(ctx: Plugin.Context, sessionID: string | undefined, log: Logger) {
  const current = (await readCallerSession(ctx, sessionID, log, "tab_new inherited model read failed; using host default"))?.model
  if (!current) return undefined
  return { id: current.id, providerID: current.providerID, ...(current.variant ? { variant: current.variant } : {}) }
}

/** The directory the calling session currently runs in, or undefined when it has none / can't be read. */
async function callerDirectory(ctx: Plugin.Context, sessionID: string | undefined, log: Logger, failureMessage: string): Promise<string | undefined> {
  const directory = (await readCallerSession(ctx, sessionID, log, failureMessage))?.location?.directory
  return typeof directory === "string" && directory ? directory : undefined
}

export interface ToolHookDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly agentIdFor: (sessionID: string) => Promise<string>
  /** The coordinator binary for a directory: that repo's own seeded bin wins, plugin copy fallback. */
  readonly coordinatorBinFor: (directory: string) => string | undefined
}

export async function registerToolHooks(deps: ToolHookDeps): Promise<void> {
  const { ctx, log, coordinatorBinFor } = deps
  await ctx.tool.hook("execute.after", (event) => {
    if (event.status !== "completed" || !/\b(shell|bash)\b/.test(event.tool)) return
    // Automatic room registration: a successful claim publishes this session on the lease through the
    // coordinator's own locked write path, so `peers` can message the agent without it remembering to run
    // `coordinator identify`. A transcript mention or a failed claim cannot trigger it.
    const claimed = claimedSlugFromClaimOutput(event.result)
    if (!claimed) return
    void (async () => {
      try {
        // Identify in the claiming session's directory with that repo's own bin: pinning this
        // instance's registered the session on the loading repo's leases instead of its own.
        const directory = (await callerDirectory(ctx, event.sessionID, log, "coordinator auto-identify directory read failed; using instance directory")) ?? ctx.location.directory
        const bin = coordinatorBinFor(directory)
        if (!bin) {
          log.warn("coordinator auto-identify skipped: no coordinator binary for the claiming directory", { sessionID: event.sessionID, slug: claimed, directory })
          return
        }
        const code = await registerSessionOnLease(bin, directory, event.sessionID, claimed)
        if (code !== 0) log.warn("coordinator auto-identify failed", { sessionID: event.sessionID, slug: claimed, code })
      } catch (error) {
        log.warn("coordinator auto-identify failed", { sessionID: event.sessionID, slug: claimed, error: errorSignature(error) })
      }
    })()
  })
}
