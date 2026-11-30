/** Tool, message-wake, standby and event-stream wiring for the server plugin. */
import type { Plugin } from "@opencode/plugin"
import type { GoalController } from "../runtime/controller.ts"
import type { EmitterPort, Logger, SessionPort } from "../runtime/ports.ts"
import type { HeadlessToolEvent } from "../runtime/background.ts"
import type { BackgroundTracker } from "../runtime/background.ts"
import type { AutoCompactor } from "../runtime/compactor.ts"
import type { ServerEvent } from "../runtime/events.ts"
import type { MergeObligationRecord, StandbyRecord } from "../core/coordinator/coordinator-wait.ts"
import type { createHarness } from "../harness.ts"
import { AgentMessaging, MESSAGE_PREFIX } from "../runtime/messaging.ts"
import { systemClock } from "../runtime/ports.ts"
import { headlessToolSignal } from "../runtime/background.ts"
import { abortableSleep } from "../core/foundation/abort-sleep.ts"
import { createRouter } from "../runtime/events.ts"
import {
  extractSessionReportText,
  loadSessionReports,
  renderSessionReports,
  saveSessionReport,
  SESSION_REPORT_DIGEST_CHARS,
  SESSION_REPORT_MAX_CHARS,
} from "../runtime/session-reports.ts"
import { registerSessionOnLease } from "../core/coordinator/coordinator-identity.ts"
import {
  claimedSlugFromClaimOutput,
  fifoHead,
  isMergeObligation,
  isMergeTurn,
  isStandbyRecord,
  mergeObligationKey,
  mergeObligationSessionFromKey,
  mergeObligationSlugFromKey,
  MERGE_OBLIGATION_PREFIX,
  MERGE_WAKE_REINTERVAL_MS,
  mergeWakeAddress,
  obligationNotifiedAt,
  readCoordinatorState,
  STANDBY_PREFIX,
  standbyKey,
  standbySessionFromKey,
  standbySlugFromKey,
  standbySlugFromSubmitOutput,
} from "../core/coordinator/coordinator-wait.ts"
import { judgeMessageRequest, MESSAGE_WAKE_TEXT, mergeTurnWakeText } from "../core/prompts.ts"
import { classifyJudgeText } from "../core/judging/judge-dispatch.ts"
import { evaluatorChildBySession } from "../harness.ts"

type Harness = ReturnType<typeof createHarness>
type ParkResult = "parked" | "ready" | "unavailable"

/**
 * One host can run several goal-loop plugin instances at once (one per working directory), and each instance
 * subscribes to the same global event stream. An unguarded wake is therefore delivered once per instance: a
 * single subagent report in a three-session host produced three identical wake prompts. Claim wake identities
 * in process scope before prompting so only the first instance steers the wake; the others have already saved
 * the same report or read the same mailbox. Bounded FIFO: after very long uptimes an evicted claim can at worst
 * cause one duplicate, never a lost wake.
 */
const WAKE_CLAIM_LIMIT = 5_000
const deliveredWakeClaims = new Set<string>()
const claimWake = (key: string): boolean => {
  if (deliveredWakeClaims.has(key)) return false
  deliveredWakeClaims.add(key)
  if (deliveredWakeClaims.size > WAKE_CLAIM_LIMIT) {
    const oldest = deliveredWakeClaims.values().next().value
    if (oldest !== undefined) deliveredWakeClaims.delete(oldest)
  }
  return true
}

interface MessagingDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly coordinatorStatePath: string | undefined
  readonly lifetime: AbortController
  readonly emit: EmitterPort
  readonly sessionModel: Harness["sessionModel"]
  readonly spawnEvaluator: Harness["spawnEvaluator"]
}

/** Agent messaging, standby counters and the message/judge wake helpers shared by tools and the watcher. */
export function setupMessaging(deps: MessagingDeps) {
  const { ctx, log, probe, coordinatorStatePath, lifetime, emit, sessionModel, spawnEvaluator } = deps
  // Agent-to-agent messaging lives here, inside the plugin's setup(): the tools and the unread hint below exist
  // only while the goal-plugin is enabled, and disappear with it. A worker's messages are tagged with the id of
  // its parent session (the "parent agent"), so each parent is both sender and receiver across parallel tasks.
  const messaging = new AgentMessaging(ctx.storage, systemClock, { readOnly: probe })
  // Sessions parked on a submitted lease. They have no running turn or delegated child, but they are NOT stale:
  // the goal is live and the agent is waiting for its merge turn. The controller's activity check sees one
  // virtual worker per parked session, so the evaluator abstains instead of judging the wait.
  const standbySessions = new Map<string, number>()
  // One counted record per storage key. The restore scan and a park can both see the same newly written
  // record; keying the count by the record's key makes the double increment a no-op.
  const countedStandbyKeys = new Set<string>()
  const addStandby = (key: string, sessionID: string): void => {
    if (countedStandbyKeys.has(key)) return
    countedStandbyKeys.add(key)
    standbySessions.set(sessionID, (standbySessions.get(sessionID) ?? 0) + 1)
  }
  const releaseStandby = (key: string, sessionID: string): void => {
    if (!countedStandbyKeys.delete(key)) return
    const count = standbySessions.get(sessionID) ?? 0
    if (count <= 1) standbySessions.delete(sessionID)
    else standbySessions.set(sessionID, count - 1)
  }
  // Both record kinds count as live work: an obligation is a wake already delivered for a lease that has
  // not landed yet, so a plugin restart must not let the evaluator judge that session as stale.
  for (const prefix of [STANDBY_PREFIX, MERGE_OBLIGATION_PREFIX]) {
    void ctx.storage
      .scan({ prefix })
      .then(({ entries }) => {
        for (const entry of entries) {
          if (!isStandbyRecord(entry.value)) continue
          const sessionID = prefix === STANDBY_PREFIX ? standbySessionFromKey(entry.key) : mergeObligationSessionFromKey(entry.key)
          if (!sessionID) continue
          addStandby(entry.key, sessionID)
        }
      })
      .catch((error) => log.warn("goal standby restore failed", { error: String(error) }))
  }
  const agentIdFor = async (sessionID: string): Promise<string> => {
    const info = await ctx.session.get({ sessionID }).catch(() => undefined) as { parentID?: unknown } | undefined
    const parent = info?.parentID
    return typeof parent === "string" && parent !== "" && parent !== sessionID ? parent : sessionID
  }
  /**
   * Wake delivery. A wake a host refused (the addressed session already ended) is retried on the next message
   * to the same owner, keyed by the address `goal_msg_read` drains. The attempt cap stops a vanished session
   * being retried forever. Every real message is steered into the recipient's running turn: `queue` parked the
   * nudge invisibly until that turn ended (often minutes later, or never), which is exactly the delay users
   * saw. The durable inbox still holds the body and `goal_msg_read` drains it, so an immediate steer cannot
   * lose or double-deliver the message. There is no need to probe whether the recipient is active first.
   */
  const MAX_MESSAGE_WAKE_ATTEMPTS = 3
  const pendingMessageWakes = new Map<string, { sessionID: string; attempts: number }>()
  const deliverMessageWake = async (sessionID: string, address: string): Promise<"steer" | undefined> => {
    const delivery = "steer" as const
    try {
      await ctx.session.prompt({ sessionID, text: MESSAGE_WAKE_TEXT, delivery } as Parameters<typeof ctx.session.prompt>[0])
      pendingMessageWakes.delete(address)
      return delivery
    } catch (error) {
      const attempts = (pendingMessageWakes.get(address)?.attempts ?? 0) + 1
      if (attempts < MAX_MESSAGE_WAKE_ATTEMPTS) pendingMessageWakes.set(address, { sessionID, attempts })
      else pendingMessageWakes.delete(address)
      log.warn("goal message wake failed", { sessionID, address, delivery, attempts, error: String(error) })
      return undefined
    }
  }
  // A wake is a prompt, not durable state: a host restart can drop it after the message itself was stored.
  // Re-wake every address that still holds a real message at setup, so a mailbox can never be stranded by a
  // lost wake. Ack-only mail is deliberately inert even here (acks must not ping-pong across sessions).
  const replayMessageWakes = async (): Promise<void> => {
    if (probe) return
    const { entries } = await ctx.storage.scan({ prefix: MESSAGE_PREFIX })
    for (const entry of entries) {
      if (!entry.key.startsWith(MESSAGE_PREFIX)) continue
      const address = entry.key.slice(MESSAGE_PREFIX.length)
      if (!address || !Array.isArray(entry.value)) continue
      const wakeable = entry.value.some((message) =>
        message !== null && typeof message === "object" && (message as { ack?: unknown }).ack !== true,
      )
      if (!wakeable) continue
      // Every plugin instance replays the same durable mailbox at setup. One wake per address per process.
      if (!claimWake(`replay:${address}`)) continue
      await deliverMessageWake(address, address)
    }
  }
  /**
   * A failed judge reply belongs to the sender, not just the judge's owner: the caller that asked the question
   * is the one that must stop waiting. Address the toast to the sender and queue the same words in its inbox,
   * so the failure survives a turn boundary even if the toast is missed. No reply is claimed.
   */
  const notifyJudgeFailure = async (workerSessionID: string, sender: string, reason: string): Promise<void> => {
    const message = `Judge could not produce a reply: ${reason}. No reply was delivered.`
    emit.notice({ sessionID: sender, kind: "error", level: "warning", title: "Judge reply failed", message })
    try {
      await messaging.send(workerSessionID, sender, message)
    } catch (error) {
      log.warn("judge failure notice to sender failed", { sender, error: String(error) })
    }
  }
  /**
   * Judge message reply — the second half of the one judge flow (docs/judge-flow.md). A message addressed to
   * the judge child is delivered by prompting that child directly with a wrapped plain-text request; the
   * child's text is classified by the single dispatch point and a `reply` is delivered back to the sender.
   * No tool-calling wake is injected and the judge never uses goal_msg_read/goal_msg_send.
   */
  const replyViaJudge = async (workerSessionID: string, sender: string, body: string): Promise<boolean> => {
    if (probe) return false
    const model = await sessionModel(workerSessionID, lifetime.signal)
    if (!model) {
      log.warn("judge message reply: no model", { workerSessionID })
      await notifyJudgeFailure(workerSessionID, sender, "judge child model unavailable")
      return false
    }
    try {
      const { text } = await spawnEvaluator(workerSessionID, model, judgeMessageRequest(sender, body), lifetime.signal)
      const dispatched = classifyJudgeText({ kind: "message", to: sender }, text)
      if (dispatched.kind !== "reply") {
        await notifyJudgeFailure(workerSessionID, sender, dispatched.reason)
        return false
      }
      await messaging.send(workerSessionID, dispatched.to, dispatched.text)
      return true
    } catch (error) {
      log.warn("judge message reply failed", { workerSessionID, error: String(error) })
      await notifyJudgeFailure(workerSessionID, sender, String(error))
      return false
    }
  }
  /**
   * One parking path for the explicit tool and the submit hook: idempotent re-parks just refresh the record.
   * "ready" means the lease is already the merge head, so the live submitter lands it in this turn and no
   * standby record (and therefore no generic wake message) is created. "unavailable" means standby is off.
   */
  const parkStandby = async (sessionID: string, slug: string, address: string): Promise<ParkResult> => {
    if (probe || !coordinatorStatePath) return "unavailable"
    const state = await readCoordinatorState(coordinatorStatePath)
    // A lease that is already the merge head needs no standby: its live submitter lands it this turn.
    // An unreadable state fails closed to parking.
    if (state && isMergeTurn(state, slug)) return "ready"
    const key = standbyKey(sessionID, slug)
    const record: StandbyRecord = { slug, address, at: systemClock.now() }
    await ctx.storage.set(key, record as unknown as Parameters<typeof ctx.storage.set>[1])
    addStandby(key, sessionID)
    return "parked"
  }
  return {
    messaging,
    standbySessions,
    addStandby,
    releaseStandby,
    agentIdFor,
    pendingMessageWakes,
    deliverMessageWake,
    replayMessageWakes,
    replyViaJudge,
    parkStandby,
  }
}

interface ToolDeps {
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
}

export async function registerTools(deps: ToolDeps): Promise<void> {
  const { ctx, probe, coordinatorStatePath, session, messaging, agentIdFor, replyViaJudge, deliverMessageWake, pendingMessageWakes, parkStandby, resetPending, recapMaxLines, recapMaxChars } = deps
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
        // The message is durable and goal_msg_read drains the whole inbox at once, so an extra prompt is
        // harmless; only acks stay inert, otherwise two sessions would ack each other forever.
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
  })
}

interface ToolHookDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly background: BackgroundTracker
  readonly agentIdFor: (sessionID: string) => Promise<string>
  readonly parkStandby: (sessionID: string, slug: string, address: string) => Promise<ParkResult>
  readonly coordinatorBin: string | undefined
}

export async function registerToolHooks(deps: ToolHookDeps): Promise<void> {
  const { ctx, log, background, agentIdFor, parkStandby, coordinatorBin } = deps
  // Delegation-flow integration: a worker that submits through the coordinator is parked automatically, even
  // if it never calls goal_standby — unless its lease is already the merge head, in which case the live worker
  // lands it in the current turn. The submit output is the same durable signal the CLI prints on success;
  // a failed call or a mere transcript mention cannot park a session.
  await ctx.tool.hook("execute.after", (event) => {
    // A headless child runs in another OpenCode process, so its sessions and shells never reach this host's
    // event stream. The tool hook is the only in-process signal that the owner delegated work: a background
    // dispatch returns `{ status: "running" }` immediately, and its name stays pending until the headless
    // plugin injects the settled report. Counting it as a worker keeps the verdict gate from judging a turn
    // whose agents are still running — the failure in screenshot 123706, where the evaluator nudged a parent
    // that was still waiting on five dispatched agents.
    const signal = headlessToolSignal(event as unknown as HeadlessToolEvent)
    if (signal !== undefined) {
      if (signal.started) background.noteHeadless(signal.sessionID, signal.name)
      else background.settleHeadless(signal.sessionID, signal.name)
    }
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

interface StandbyWatcherDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly coordinatorStatePath: string | undefined
  readonly coordinatorBin: string | undefined
  readonly controller: GoalController
  readonly messaging: AgentMessaging
  readonly addStandby: (key: string, sessionID: string) => void
  readonly releaseStandby: (key: string, sessionID: string) => void
}

export function startStandbyWatcher(deps: StandbyWatcherDeps): ReturnType<typeof setInterval> {
  const { ctx, log, probe, coordinatorStatePath, coordinatorBin, controller, messaging, addStandby, releaseStandby } = deps
  // ---- coordinator standby watcher
  // Background tick only: an agent parked after `coordinator submit` never polls the queue inside its turn.
  // When its submitted lease reaches the FIFO head and no merge holds the lock, send a message through the
  // existing functional message/session path and steer the session back into its merge turn. Delivery does NOT
  // finish the wait: the wait becomes a durable merge obligation that re-wakes until the lease is done, so a
  // wake that was missed, ignored or consumed by a dead turn cannot stall the lease forever.
  // One tick at a time. A slow storage or coordinator read must not let the next 2s tick scan the same
  // entries and wake the same session twice. The flag is cleared in finally on every path, including returns.
  let standbyTickRunning = false
  const standbyWatcher = setInterval(() => {
    if (standbyTickRunning) return
    standbyTickRunning = true
    void (async () => {
      if (probe || !coordinatorStatePath) return
      const [standbyScan, obligationScan] = await Promise.all([
        ctx.storage.scan({ prefix: STANDBY_PREFIX }),
        ctx.storage.scan({ prefix: MERGE_OBLIGATION_PREFIX }),
      ])
      const state = await readCoordinatorState(coordinatorStatePath)
      if (!state) return
      const now = systemClock.now()
      const bin = coordinatorBin ?? "coordinator"
      const wakes: Array<{
        key: string
        record: StandbyRecord | MergeObligationRecord
        address: string
        sessionID: string
        text: string
        /** A wait record promoted on delivery, so the old key can be retired after the wake lands. */
        standby?: { key: string; record: StandbyRecord }
      }> = []
      // Slugs with any live record. The recovery sweep must not re-queue a lease that is already tracked.
      const trackedSlugs = new Set<string>()

      // First delivery for a parked wait. The record stays in place until the message and steer succeed;
      // the tick mutex already prevents a concurrent tick from re-reading it while delivery is in flight.
      for (const entry of standbyScan.entries) {
        if (!isStandbyRecord(entry.value)) continue
        const address = entry.value.address
        const sessionID = standbySessionFromKey(entry.key)
        if (!sessionID) continue
        // The key is authoritative for the target lease: a stale record body must not wake the wrong slug.
        const slug = standbySlugFromKey(entry.key) ?? entry.value.slug
        trackedSlugs.add(slug)
        const lease = state.leases?.[slug]
        // Another agent can land or release the lease while we wait. Retire the wait so the session is not
        // marked active forever on a lease that can never reach its turn.
        if (!lease || lease.status === "done") {
          await ctx.storage.remove(entry.key)
          releaseStandby(entry.key, sessionID)
          continue
        }
        if (!isMergeTurn(state, slug)) continue
        // A still-executing turn does not need a steer; keep the record for the next tick instead of
        // interrupting work with a queue-plumbing message.
        if (controller.isExecuting(sessionID)) continue
        wakes.push({
          key: mergeObligationKey(sessionID, slug),
          record: { slug, address, at: entry.value.at, notifiedAt: now },
          address,
          sessionID,
          text: mergeTurnWakeText(slug, bin),
          standby: { key: entry.key, record: entry.value },
        })
      }

      // Re-wake an obligation while its lease is still at the merge turn. Only landing retires it.
      for (const entry of obligationScan.entries) {
        const record = entry.value
        if (!isMergeObligation(record)) continue
        const sessionID = mergeObligationSessionFromKey(entry.key)
        if (!sessionID) continue
        const slug = mergeObligationSlugFromKey(entry.key) ?? record.slug
        trackedSlugs.add(slug)
        const lease = state.leases?.[slug]
        if (!lease || lease.status !== "submitted") {
          await ctx.storage.remove(entry.key)
          releaseStandby(entry.key, sessionID)
          continue
        }
        if (!isMergeTurn(state, slug)) continue
        if (controller.isExecuting(sessionID)) continue
        if (now - obligationNotifiedAt(record) < MERGE_WAKE_REINTERVAL_MS) continue
        wakes.push({
          key: entry.key,
          record: { slug, address: record.address, at: record.at, notifiedAt: now },
          address: record.address,
          sessionID,
          text: mergeTurnWakeText(slug, bin),
        })
      }

      // Recovery sweep: a submitted head lease with no wait or obligation record has no wake scheduled —
      // its wake may have been lost, its session never parked, or the plugin may have restarted. Re-queue it
      // from the session id registered on the lease by `coordinator identify` (automatic on claim).
      const head = fifoHead(state)
      if (head && isMergeTurn(state, head) && !trackedSlugs.has(head)) {
        const address = mergeWakeAddress(state.leases?.[head])
        // Do not interrupt a turn that is already running (typically the submit turn): the next tick re-queues
        // it once the session is idle, so a recovery wake cannot land in the middle of the work it owes.
        if (address && !controller.isExecuting(address)) {
          const record: MergeObligationRecord = { slug: head, address, at: now, notifiedAt: now }
          wakes.push({ key: mergeObligationKey(address, head), record, address, sessionID: address, text: mergeTurnWakeText(head, bin) })
        }
      }

      for (const wake of wakes) {
        let ok = false
        try {
          await messaging.send("goal-loop-coordinator", wake.address, wake.text)
          ok = true
        } catch (error) {
          // Without the durable message the agent has no wake at all; leave the record untouched so the
          // next tick retries it.
          log.warn("goal standby message failed", { sessionID: wake.sessionID, error: String(error) })
        }
        if (ok) {
          // A merge-turn wake must steer the parked turn immediately, even when another lease of the same
          // session is still parked (the generic wake helper would queue that as "active"). If the host
          // refuses to resume the parked session, fall back to its parent address — the owner of the inbox
          // this message was just written to — so the wake cannot be lost to a finished worker session.
          const steer = (id: string) => ctx.session
            .prompt({ sessionID: id, text: wake.text, delivery: "steer" } as Parameters<typeof ctx.session.prompt>[0])
          let delivered = await steer(wake.sessionID)
            .then(() => true)
            .catch((error) => { log.warn("goal standby wake failed", { sessionID: wake.sessionID, error: String(error) }); return false })
          if (!delivered && wake.sessionID !== wake.address) {
            delivered = await steer(wake.address)
              .then(() => true)
              .catch((error) => { log.warn("goal standby owner wake failed", { sessionID: wake.address, error: String(error) }); return false })
          }
          if (!delivered) {
            log.warn("goal standby wake undelivered; retrying next tick", { sessionID: wake.sessionID })
            ok = false
          }
        }
        if (!ok) continue
        // Delivered: retire the wait key and keep the durable obligation. The session stays counted as
        // active work until the lease lands, and a later tick re-wakes if it still has not.
        if (wake.standby) {
          await ctx.storage.remove(wake.standby.key)
          releaseStandby(wake.standby.key, wake.sessionID)
        }
        await ctx.storage.set(wake.key, wake.record as unknown as Parameters<typeof ctx.storage.set>[1])
        addStandby(wake.key, wake.sessionID)
      }
    })().catch((error) => log.warn("goal standby watcher failed", { error: String(error) }))
      .finally(() => { standbyTickRunning = false })
  }, 2_000)
  return standbyWatcher
}

interface EventPumpDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly lifetime: AbortController
  readonly controller: GoalController
  readonly background: BackgroundTracker
  readonly compactor: AutoCompactor
}

export function startEventPump(deps: EventPumpDeps): void {
  const { ctx, log, probe, lifetime, controller, background, compactor } = deps
  // ---- event pump with reconnect
  const route = createRouter({ controller, background, log, compactor })
  const terminalTypes = new Set(["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"])
  // sessionID -> identity of the last terminal event whose report was *persisted*. Keying on the turn's
  // event identity (not wall time) lets a new turn capture even seconds after the previous one, while a
  // replayed terminal event for the same turn is still ignored. The mark is written only after the save
  // succeeds, so a transient storage failure leaves the turn capturable on a replay instead of losing it
  // forever to a dedup hit on a report that was never stored.
  const lastSessionReport = new Map<string, string>()
  const captureSessionReport = async (event: ServerEvent): Promise<void> => {
    if (probe || !terminalTypes.has(event.type)) return
    const data = event.data as { sessionID?: unknown } | undefined
    const sessionID = typeof data?.sessionID === "string" ? data.sessionID : ""
    if (!sessionID) return
    const turnKey = event.id ?? (typeof event.durable?.seq === "number" ? `seq:${event.durable.seq}` : undefined)
    if (turnKey !== undefined && lastSessionReport.get(sessionID) === turnKey) return
    let messages: unknown
    try {
      messages = await ctx.session.context({ sessionID } as Parameters<typeof ctx.session.context>[0])
    } catch (error) {
      log.warn("session report context read failed", { sessionID, error: String(error) })
      return
    }
    const text = extractSessionReportText(messages as readonly unknown[])
    if (!text) return
    try {
      await saveSessionReport(ctx.storage, { sessionID, at: systemClock.now(), text })
    } catch (error) {
      log.warn("session report capture failed", { sessionID, error: String(error) })
      return
    }
    if (turnKey !== undefined) lastSessionReport.set(sessionID, turnKey)
    // Capture is storage-only. The host already folds a finished child's <background-result> into the
    // parent's next request, so steering a MESSAGE_WAKE_TEXT here duplicated that notification (once per
    // plugin instance). The report stays pullable through goal_msg_read / goal_session_reports.
  }
  void (async () => {
    let backoff = 500
    while (!lifetime.signal.aborted) {
      try {
        for await (const event of ctx.event.subscribe({ signal: lifetime.signal })) {
          backoff = 500
          route(event as ServerEvent)
          await captureSessionReport(event as ServerEvent)
        }
      } catch (error) {
        if (lifetime.signal.aborted) break
        log.warn("event stream dropped; reconnecting", { error: String(error) })
      }
      await abortableSleep(backoff, lifetime.signal)
      backoff = Math.min(backoff * 2, 15_000)
    }
  })()
}
