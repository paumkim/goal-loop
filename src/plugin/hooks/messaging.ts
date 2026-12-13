/** Agent messaging, standby counters and the message/judge wake helpers shared by tools and the watcher. */
import { errorSignature } from "../../core/errors/index.ts"
import type { Plugin } from "@opencode/plugin"
import { advanceScanCursor, type EmitterPort, type Logger } from "../../runtime/ports.ts"
import type { createHarness } from "../../harness.ts"
import { AgentMessaging, MESSAGE_PREFIX } from "../../runtime/messaging.ts"
import { systemClock } from "../../runtime/ports.ts"
import {
  isMergeTurnWakeText,
  isSessionId,
  isStandbyRecord,
  mergeObligationSessionFromKey,
  MERGE_OBLIGATION_PREFIX,
  standbySessionFromKey,
  STANDBY_PREFIX,
} from "../../core/coordinator/coordinator-wait.ts"
import { formatMessageWake, judgeMessageRequest } from "../../core/prompts.ts"
import { classifyJudgeText } from "../../core/judging/judge-dispatch.ts"
import { isArray } from "../../core/foundation/record.ts"

type Harness = ReturnType<typeof createHarness>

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

export interface MessagingDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  readonly lifetime: AbortController
  readonly emit: EmitterPort
  readonly sessionModel: Harness["sessionModel"]
  readonly spawnEvaluator: Harness["spawnEvaluator"]
}

/** Agent messaging, standby counters and the message/judge wake helpers shared by tools and the watcher. */
export function setupMessaging(deps: MessagingDeps) {
  const { ctx, log, probe, lifetime, emit, sessionModel, spawnEvaluator } = deps
  // Agent-to-agent messaging lives here, inside the plugin's setup(): the tools and the unread hint below exist
  // only while goal-loop is enabled, and disappear with it. A worker's messages are tagged with the id of
  // its parent session (the "parent agent"), so each parent is both sender and receiver across parallel tasks.
  const messaging = new AgentMessaging(ctx.storage, systemClock, {
    readOnly: probe,
    onError: (error) => log.warn("goal message inbox has invalid shape", { error: errorSignature(error) }),
  })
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
  // Prefixes whose parked set is not yet proved: every prefix starts unproved, a completed restore
  // scan (or a standby tick's complete scan, via proveStandbyScan) proves one, and a failed restore
  // scan leaves its prefix unproved. While any prefix is unproved, an uncounted session reads
  // unknown rather than not-parked below.
  const unprovedStandbyPrefixes = new Set<string>([STANDBY_PREFIX, MERGE_OBLIGATION_PREFIX])
  const proveStandbyScan = (prefix: string): void => {
    unprovedStandbyPrefixes.delete(prefix)
  }
  const isStandby = (sessionID: string): boolean | undefined => {
    // A counted record proves the session parked whatever the restore state; only the negative
    // answer needs a proved-complete set behind it.
    if (standbySessions.has(sessionID)) return true
    return unprovedStandbyPrefixes.size === 0 ? false : undefined
  }
  const releaseStandby = (key: string, sessionID: string): void => {
    if (!countedStandbyKeys.delete(key)) return
    const count = standbySessions.get(sessionID) ?? 0
    if (count <= 1) standbySessions.delete(sessionID)
    else standbySessions.set(sessionID, count - 1)
  }
  // The host paginates scan, so one page is never the complete set: follow `next` to the last
  // page before acting, so a restore or replay cannot count or re-wake from a prefix it only
  // half saw. A repeating cursor throws through advanceScanCursor into the caller's failure path.
  const scanAllEntries = async (prefix: string) => {
    const entries: Array<{ key: string; value: unknown }> = []
    let after: string | undefined
    const seenCursors = new Set<string>()
    do {
      const page = await ctx.storage.scan({ prefix, limit: 200, ...(after ? { after } : {}) })
      entries.push(...page.entries)
      after = advanceScanCursor(after, page.next, seenCursors)
    } while (after)
    return entries
  }
  // Both record kinds count as live work: an obligation is a wake already delivered for a lease that has
  // not landed yet, so a plugin restart must not let the evaluator judge that session as stale.
  for (const prefix of [STANDBY_PREFIX, MERGE_OBLIGATION_PREFIX]) {
    void scanAllEntries(prefix)
      .then((entries) => {
        for (const entry of entries) {
          const sessionID = prefix === STANDBY_PREFIX ? standbySessionFromKey(entry.key) : mergeObligationSessionFromKey(entry.key)
          if (!isStandbyRecord(entry.value)) {
            // A shape-invalid record under a real session key is corruption, not intake scoping:
            // the session reads as not-parked with no trace. A non-`ses` key stays silent (below).
            if (isSessionId(sessionID)) log.warn("goal standby restore skipped shape-invalid record", { key: entry.key })
            continue
          }
          if (!isSessionId(sessionID)) continue
          addStandby(entry.key, sessionID)
        }
        // Only a scan that ran to the last page proves this prefix's set; the catch below leaves
        // it unproved, so uncounted sessions keep reading unknown instead of not-parked.
        proveStandbyScan(prefix)
      })
      .catch((error) => log.warn("goal standby restore failed", { error: errorSignature(error) }))
  }
  const agentIdFor = async (sessionID: string): Promise<string> => {
    // A failed lookup is unknown, not the session's own address: falling back to the child's id filed
    // mail under the child, where its parent (the only reader) would never drain it, while the sender
    // was told it landed. Reject instead so every caller fails loud and writes nothing.
    const info = await ctx.session.get({ sessionID }).catch((error) => {
      log.warn("goal agent session lookup failed", { sessionID, error: errorSignature(error) })
      throw error
    }) as { parentID?: unknown } | undefined
    const parent = info?.parentID
    return typeof parent === "string" && parent !== "" && parent !== sessionID ? parent : sessionID
  }
  /**
   * Wake delivery. A wake a host refused (the addressed session already ended) is retried on the next message
   * to the same owner, keyed by the address `goal_msg_read` drains. The attempt cap stops a vanished session
   * being retried forever. Every real message is steered into the recipient's running turn: `queue` parked the
   * nudge invisibly until that turn ended (often minutes later, or never), which is exactly the delay users
   * saw. The steer carries the message bodies as email-like letters, so the recipient reads them on the next
   * turn without a `goal_msg_read` discovery call, and the delivered ids are drained only after the host
   * accepts the steer. A refused steer leaves the inbox intact for the retry or a manual `goal_msg_read`.
   * Ack-only mail is never formatted into a wake, so acks cannot ping-pong across sessions.
   */
  const MAX_MESSAGE_WAKE_ATTEMPTS = 3
  const pendingMessageWakes = new Map<string, { sessionID: string; attempts: number }>()
  const deliverMessageWake = async (sessionID: string, address: string): Promise<"steer" | undefined> => {
    const delivery = "steer" as const
    const inbox = await messaging.peek(address).catch((error) => {
      log.warn("goal message wake read failed", { address, error: errorSignature(error) })
      return []
    })
    const messages = inbox.filter((message) => message.ack !== true)
    if (messages.length === 0) return undefined
    // A coordinator merge wake is a one-shot directive, not peer mail. Never wrap it in the letter format
    // with a `goal_msg_send` reply line — that would nudge the reader back into a re-orientation turn.
    const text = messages
      .map((message) => (isMergeTurnWakeText(message.text) ? message.text : formatMessageWake(message)))
      .join("\n\n")
    try {
      await ctx.session.prompt({ sessionID, text, delivery } as Parameters<typeof ctx.session.prompt>[0])
    } catch (error) {
      const attempts = (pendingMessageWakes.get(address)?.attempts ?? 0) + 1
      if (attempts < MAX_MESSAGE_WAKE_ATTEMPTS) pendingMessageWakes.set(address, { sessionID, attempts })
      else pendingMessageWakes.delete(address)
      log.warn("goal message wake failed", { sessionID, address, delivery, attempts, error: errorSignature(error) })
      return undefined
    }
    // The prompt landed, so the wake delivered: a failed mailbox drain must not flip this to a
    // failed wake — the caller would fall back and steer the same body a second time, and a later
    // retry would re-prompt it again. Undrained copies stay in the peek inbox as the manual
    // goal_msg_read fallback, matching the standby wake path's drain handling.
    try {
      await messaging.drainDelivered(address, messages.map((message) => message.id))
    } catch (error) {
      log.warn("goal message wake mailbox drain failed", { sessionID, address, error: errorSignature(error) })
    }
    pendingMessageWakes.delete(address)
    return delivery
  }
  // A wake is a prompt, not durable state: a host restart can drop it after the message itself was stored.
  // Re-wake every address that still holds a real message at setup, so a mailbox can never be stranded by a
  // lost wake. Ack-only mail is deliberately inert even here (acks must not ping-pong across sessions).
  const replayMessageWakes = async (): Promise<void> => {
    if (probe) return
    const entries = await scanAllEntries(MESSAGE_PREFIX)
    for (const entry of entries) {
      if (!entry.key.startsWith(MESSAGE_PREFIX)) continue
      const address = entry.key.slice(MESSAGE_PREFIX.length)
      if (!address) continue
      if (!isArray(entry.value)) {
        log.warn("goal message replay skipped shape-invalid inbox", { address })
        continue
      }
      const wakeable = entry.value.some((message) =>
        message !== null &&
        typeof message === "object" &&
        (message as { ack?: unknown }).ack !== true &&
        !isMergeTurnWakeText(typeof (message as { text?: unknown }).text === "string" ? (message as { text: string }).text : ""),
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
      log.warn("judge failure notice to sender failed", { sender, error: errorSignature(error) })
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
      log.warn("judge message reply failed", { workerSessionID, error: errorSignature(error) })
      await notifyJudgeFailure(workerSessionID, sender, errorSignature(error))
      return false
    }
  }
  return {
    messaging,
    standbySessions,
    addStandby,
    releaseStandby,
    isStandby,
    proveStandbyScan,
    agentIdFor,
    pendingMessageWakes,
    deliverMessageWake,
    replayMessageWakes,
    replyViaJudge,
  }
}
