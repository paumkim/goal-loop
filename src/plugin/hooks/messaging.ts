/** Agent messaging, standby counters and the message wake helpers shared by tools and the watcher. */
import { errorSignature } from "../../core/errors/index.ts"
import type { Plugin } from "@opencode/plugin"
import { advanceScanCursor, type Logger } from "../../runtime/ports.ts"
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
import { formatMessageWake } from "../../core/prompts/messaging.ts"
import { isArray, isRecord } from "../../core/foundation/record.ts"
import { processClaims } from "../../runtime/process-claims.ts"

/**
 * One host can run several goal-loop plugin instances at once (one per working directory), and each instance
 * subscribes to the same global event stream. An unguarded wake is therefore delivered once per instance: a
 * single subagent report in a three-session host produced three identical wake prompts. Claim wake identities
 * in process scope before prompting so only the first instance steers the wake; the others have already saved
 * the same report or read the same mailbox. processClaims puts the set on globalThis under a Symbol.for key, so
 * it also spans duplicate module copies of this plugin in one process (the same hazard the model-switch note
 * claims already handle): a plain module-local Set deduped only within one copy. Bounded FIFO: after very long
 * uptimes an evicted claim can at worst cause one duplicate, never a lost wake.
 */
const WAKE_CLAIMS = processClaims(Symbol.for("goal-loop.message-wake-claims"), 5_000)
const claimWake = (key: string): boolean => WAKE_CLAIMS.claim(key)

export interface MessagingDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
}

interface SessionProjectMetadata {
  readonly projectID?: string
  readonly directory?: string
}

function sessionProjectMetadata(value: unknown): SessionProjectMetadata | undefined {
  if (!isRecord(value)) return undefined
  const projectID = typeof value.projectID === "string" && value.projectID !== "" ? value.projectID : undefined
  const location = isRecord(value.location) ? value.location : undefined
  const directory = location && typeof location.directory === "string" && location.directory !== "" ? location.directory : undefined
  if (projectID === undefined && directory === undefined) return undefined
  return { projectID, directory }
}

/** ProjectID must be present on both records or absent on both; directories are the only fallback. */
export function sessionsShareProject(left: unknown, right: unknown): boolean {
  const leftMetadata = sessionProjectMetadata(left)
  const rightMetadata = sessionProjectMetadata(right)
  if (!leftMetadata || !rightMetadata) return false
  if (leftMetadata.projectID !== undefined && rightMetadata.projectID !== undefined) {
    return leftMetadata.projectID === rightMetadata.projectID
  }
  if (leftMetadata.projectID !== undefined || rightMetadata.projectID !== undefined) return false
  return leftMetadata.directory !== undefined && rightMetadata.directory !== undefined && leftMetadata.directory === rightMetadata.directory
}

export function hasSessionProjectIdentity(value: unknown): boolean {
  return sessionProjectMetadata(value) !== undefined
}

/** Derive the inbox address without discarding the session record used for authorization. */
export function agentIdFromSession(sessionID: string, info: unknown): string {
  const parent = isRecord(info) ? info.parentID : undefined
  return typeof parent === "string" && parent !== "" && parent !== sessionID ? parent : sessionID
}

/** Resolve endpoints and their owners without a second, unchecked address lookup. */
export async function resolveMessageEndpoints(
  ctx: Plugin.Context,
  callerSessionID: string,
  recipientSessionID: string,
): Promise<{ from: string; address: string } | undefined> {
  const records = new Map<string, unknown>()
  const endpointIDs = [...new Set([callerSessionID, recipientSessionID])]
  const endpointRecords = await Promise.all(endpointIDs.map(async (sessionID) => {
    const record = await ctx.session.get({ sessionID })
    return [sessionID, record] as const
  }))
  for (const [sessionID, record] of endpointRecords) records.set(sessionID, record)
  const callerSession = records.get(callerSessionID)
  const recipientSession = records.get(recipientSessionID)
  if (!sessionsShareProject(callerSession, recipientSession)) return undefined

  const from = agentIdFromSession(callerSessionID, callerSession)
  const address = agentIdFromSession(recipientSessionID, recipientSession)
  const ownerIDs = [...new Set([from, address])].filter((sessionID) => !records.has(sessionID))
  const ownerRecords = await Promise.all(ownerIDs.map(async (sessionID) => {
    const record = await ctx.session.get({ sessionID })
    return [sessionID, record] as const
  }))
  for (const [sessionID, record] of ownerRecords) records.set(sessionID, record)
  const callerOwnerSession = records.get(from)
  const recipientOwnerSession = records.get(address)
  if (
    !sessionsShareProject(callerSession, callerOwnerSession) ||
    !sessionsShareProject(callerSession, recipientOwnerSession)
  ) return undefined
  return { from, address }
}

const isCoordinatorMergeWake = (message: unknown): boolean => {
  if (!isRecord(message)) return false
  return message.from === "goal-loop-coordinator" && typeof message.text === "string" && isMergeTurnWakeText(message.text)
}

/** Agent messaging, standby counters and the message wake helpers shared by tools and the watcher. */
export function setupMessaging(deps: MessagingDeps) {
  const { ctx, log, probe } = deps
  // Agent-to-agent messaging lives here, inside the plugin's setup(): the tools and the unread hint below exist
  // only while goal-loop is enabled, and disappear with it. A worker's messages are tagged with the id of
  // its parent session (the "parent agent"), so each parent is both sender and receiver across parallel tasks.
  const messaging = new AgentMessaging(ctx.storage, systemClock, {
    readOnly: probe,
    onError: (error) => log.warn("goal message inbox has invalid shape", { error: errorSignature(error) }),
  })
  // Sessions parked on a submitted lease. They have no running turn or delegated child, but they are NOT stale:
  // the agent is waiting for its merge turn, so a busy check must defer instead of treating the wait as idle.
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
  // not landed yet, so a plugin restart must not treat that session as stale.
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
    // Use the same endpoint and owner authorization as send. A failed or unauthorized resolution must
    // not fall back to the child's inbox or allow a drain/count through a foreign parent alias.
    try {
      const resolved = await resolveMessageEndpoints(ctx, sessionID, sessionID)
      if (!resolved) throw new Error("session owner project identity is unavailable or mismatched")
      return resolved.address
    } catch (error) {
      log.warn("goal agent session lookup failed", { sessionID, error: errorSignature(error) })
      throw error
    }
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
    // Only the coordinator's own merge directive stays raw. A peer lookalike is always wrapped as mail,
    // so stored spoof text cannot become an instruction in the recipient's turn.
    const text = messages
      .map((message) => (isCoordinatorMergeWake(message) ? message.text : formatMessageWake(message)))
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
        isRecord(message) && message.ack !== true && !isCoordinatorMergeWake(message),
      )
      if (!wakeable) continue
      // Every plugin instance replays the same durable mailbox at setup. One wake per address per process.
      if (!claimWake(`replay:${address}`)) continue
      await deliverMessageWake(address, address)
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
  }
}
