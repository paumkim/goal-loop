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
import { claimedSlugFromClaimOutput, standbySlugFromSubmitOutput } from "../../core/coordinator/coordinator-wait.ts"
import { evaluatorChildBySession } from "../../harness.ts"
import type { ParkResult } from "./shared.ts"

export interface ToolDeps {
  readonly ctx: Plugin.Context
  readonly probe: boolean
  readonly coordinatorStatePath: string | undefined
  readonly session: SessionPort
  readonly messaging: AgentMessaging
  readonly agentIdFor: (sessionID: string) => Promise<string>
  readonly replyViaJudge: (workerSessionID: string, sender: string, body: string) => Promise<boolean>
  readonly deliverMessageWake: (sessionID: string, address: string) => Promise<"steer" | undefined>
  readonly pendingMessageWakes: Map<string, { sessionID: string; attempts: number }>
  readonly parkStandby: (sessionID: string, slug: string, address: string) => Promise<ParkResult>
  readonly resetPending: Map<string, string>
  readonly recapMaxLines: number
  readonly recapMaxChars: number
  readonly emitTab: (sessionID: string) => void
}

export async function registerTools(deps: ToolDeps): Promise<void> {
  const { ctx, probe, coordinatorStatePath, session, messaging, agentIdFor, replyViaJudge, deliverMessageWake, pendingMessageWakes, parkStandby, resetPending, recapMaxLines, recapMaxChars, emitTab } = deps
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "goal_msg_send",
      description: "Send a message to another session (two-way parallel-work messaging). `to` is the recipient's session id (a `ses_...` id, worker or parent); it resolves to the address its owner reads. `text` is the body. Your message is tagged with your own parent session id so the recipient can reply with goal_msg_send. Set `ack: true` for a bare acknowledgment: it is still stored and readable, but it does not wake the recipient, so acknowledgments cannot ping-pong.",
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
        const ack = (input as { ack?: unknown }).ack === true
        if (!to || !text.trim()) return { content: "goal_msg_send needs a non-empty `to` session id and `text`." }
        // One address function on both sides: goal_msg_read and the unread hint drain `agentIdFor(sessionID)`.
        // Start the sender lookup, then batch the recipient lookup only on the normal path — a judge message
        // never uses the recipient address and should not pay for a second host read.
        const fromLookup = agentIdFor(toolContext.sessionID)
        // Judge child: deliver the message through the one judge flow — wrapped plain text in, classified
        // reply out. No tool-calling wake, no goal_msg_read drain. `evaluatorChildBySession` maps worker -> child.
        const judgeOwner = [...evaluatorChildBySession.entries()].find(([, child]) => child === to)?.[0]
        if (judgeOwner) {
          const from = await fromLookup
          const replied = await replyViaJudge(judgeOwner, from, text)
          // `replyViaJudge` already reports success by returning true. Counting the *sender's*
          // inbox said nothing about delivery to the recipient and depended on unrelated mail.
          return { content: replied
            ? `Judge replied to ${from}.`
            : `Judge could not produce a reply; no reply was delivered to ${from}.` }
        }
        const [from, address] = await Promise.all([fromLookup, agentIdFor(to)])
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
      description: "Drop this session's older context in place and carry forward only a short recap you write yourself. `recap` is required and capped at 10 lines / 600 chars.",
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
      name: "goal_msg_read",
      description: "Read and clear messages addressed to your parent agent's session id. Reply to a sender by passing its `from` id as `to` in goal_msg_send.",
      input: {
        type: "object",
        properties: {},
        required: [],
      } as const,
      async execute(_input, toolContext) {
        // The address lookup and the session-report load do not depend on each other; batch them so one
        // goal_msg_read call costs one round-trip instead of two.
        const [agent, reports] = await Promise.all([agentIdFor(toolContext.sessionID), loadSessionReports(ctx.storage).catch(() => [])])
        const messages = await messaging.drain(agent)
        const content = messages.length === 0
          ? `No messages for ${agent}.`
          : `${messages.length} message(s) for ${agent}:\n${messages.map((m) => `[${m.from}]${m.ack ? " (ack)" : ""} ${m.text}`).join("\n")}`
        const digest = renderSessionReports(reports, 6, 200)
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
        const reports = await loadSessionReports(ctx.storage).catch(() => [])
        const requested = (input as { sessionID?: unknown }).sessionID
        const sessionID = typeof requested === "string" ? requested.trim() : ""
        if (sessionID) {
          const report = reports.find((r) => r.sessionID === sessionID)
          if (!report) {
            const known = reports.map((r) => r.sessionID).join(", ")
            return { content: `No stored session report for ${sessionID}. Known sessions: ${known || "none"}.` }
          }
          // The stored text is already capped at capture time; hand it over verbatim so an agent never
          // needs to go hunting through .term storage for a "full" text that was never retained.
          const capped = report.text.includes("chars cut]")
          return {
            content:
              `[${report.sessionID}] ${report.text}` +
              (capped ? "\n\nThe cut above happened at capture; the full turn text was not stored." : ""),
          }
        }
        const value = (input as { limit?: unknown }).limit
        const limit = typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : 8
        const digest = renderSessionReports(reports, limit)
        if (!digest) return { content: "No session reports yet." }
        const header =
          `Session report digests (${SESSION_REPORT_DIGEST_CHARS} chars each; stored text is capped at ` +
          `${SESSION_REPORT_MAX_CHARS} chars when captured). Pass sessionID=<id> for one session's full stored text.`
        return { content: `${header}\n${digest}` }
      },
    })
    editor.add({
      name: "goal_standby",
      description:
        "Park a submitted coordinator lease and end your turn: the system sends you a message and resumes you when your lease reaches the front of the merge queue. If the lease is already the merge head, nothing is parked and the reply directs you to land it in this turn. Call after `coordinator submit` with the claimed slug.",
      input: {
        type: "object",
        properties: {
          slug: { type: "string", description: "The wt/<slug> lease you submitted" },
        },
        required: ["slug"],
      } as const,
      async execute(input, toolContext) {
        const slug = typeof (input as { slug?: unknown }).slug === "string" ? (input as { slug: string }).slug.trim() : ""
        if (!slug) return { content: "goal_standby needs a non-empty `slug` (the lease you submitted)." }
        if (!coordinatorStatePath) return { content: "goal_standby: no coordinator repository detected; nothing to wait for." }
        const parked = await parkStandby(toolContext.sessionID, slug, await agentIdFor(toolContext.sessionID))
        if (parked === "ready") {
          return {
            content: `Lease ${slug} is already the merge head — no other lease is ahead. Land it in this turn: run \`coordinator merge-next --wait --target ${slug}\` from the main repo, then confirm it is done with \`coordinator status --json --all\`. No standby or wake message is needed.`,
          }
        }
        if (parked === "unavailable") {
          return {
            content: `Standby unavailable for ${slug}: no wake will be scheduled, so do not end your turn waiting for one. Check \`coordinator queue/status --json\` and land the lease from the main repo with \`coordinator merge-next --wait --target ${slug}\` when it is ready.`,
          }
        }
        return {
          content: `Standby registered for ${slug}. End your turn — the system will message you when your merge turn arrives, then run coordinator merge-next --wait --target ${slug} from the main repo.`,
        }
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
      async execute(input) {
        const title = typeof (input as { title?: unknown }).title === "string" ? (input as { title: string }).title.trim() : ""
        if (!title) return { content: "tab_new needs a non-empty `title`." }
        // Probe mode is read-only; refuse before creating anything so a probing agent cannot mutate host state.
        if (probe) return { content: "tab_new is unavailable in probe (read-only) mode; no tab was created." }
        // In-process host call: `parentID: null` forces a top-level tab rather than a subagent child.
        const info = await ctx.session.create({ title, location: { directory: ctx.location.directory }, parentID: null })
        const prompt = typeof (input as { prompt?: unknown }).prompt === "string" ? (input as { prompt: string }).prompt : ""
        if (prompt.trim()) await ctx.session.prompt({ sessionID: info.id, text: prompt, delivery: "queue" })
        // Surface the new session as a real tab in the TUI strip. Best-effort: a failed emit must not fail the tool.
        try {
          emitTab(info.id)
        } catch {
          // The RPC bus may be unavailable (headless, tabs disabled); the session still exists.
        }
        return { content: `Created tab "${title}" (${info.id}). It opens in the TUI; attach from another terminal with: opencode --session ${info.id}` }
      },
    })
  })
}

export interface ToolHookDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly agentIdFor: (sessionID: string) => Promise<string>
  readonly parkStandby: (sessionID: string, slug: string, address: string) => Promise<ParkResult>
  readonly coordinatorBin: string | undefined
}

export async function registerToolHooks(deps: ToolHookDeps): Promise<void> {
  const { ctx, log, agentIdFor, parkStandby, coordinatorBin } = deps
  // Delegation-flow integration: a worker that submits through the coordinator is parked automatically, even
  // if it never calls goal_standby — unless its lease is already the merge head, in which case the live worker
  // lands it in the current turn. The submit output is the same durable signal the CLI prints on success;
  // a failed call or a mere transcript mention cannot park a session.
  await ctx.tool.hook("execute.after", (event) => {
    if (event.status !== "completed" || !/\b(shell|bash)\b/.test(event.tool)) return
    const submitted = standbySlugFromSubmitOutput(event.result)
    if (submitted) {
      void agentIdFor(event.sessionID)
        .then((address) => parkStandby(event.sessionID, submitted, address))
        .catch((error) => log.warn("goal submit standby failed", { sessionID: event.sessionID, error: String(error) }))
    }
    // Automatic room registration: a successful claim publishes this session on the lease through the
    // coordinator's own locked write path, so `peers` can message the agent without it remembering to run
    // `coordinator identify`. A transcript mention or a failed claim cannot trigger it.
    const claimed = claimedSlugFromClaimOutput(event.result)
    if (claimed && coordinatorBin) {
      const bin = coordinatorBin
      void (async () => {
        try {
          const code = await registerSessionOnLease(bin, ctx.location.directory, event.sessionID, claimed)
          if (code !== 0) log.warn("coordinator auto-identify failed", { sessionID: event.sessionID, slug: claimed, code })
        } catch (error) {
          log.warn("coordinator auto-identify failed", { sessionID: event.sessionID, slug: claimed, error: String(error) })
        }
      })()
    }
  })
}
