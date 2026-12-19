/**
 * Minimal agent-to-agent messaging for parallel goal-loop sessions.
 *
 * The address of an agent is the session id of its parent agent: a top-level session uses its own id, and a
 * worker subagent uses the id of the session that spawned it (`parentID`). That makes each distinct parent
 * agent both a sender and a receiver — a worker can send as its parent, and a reply addressed to that parent
 * lands in the same inbox. Messages live in plugin storage, one inbox per parent session id, so they survive
 * a turn boundary and are visible from every session in the host.
 *
 * This module is instantiated inside the goal-loop plugin's `setup()`, so the whole system exists only while
 * goal-loop is enabled. No standalone service, no routing table, no delivery guarantees beyond a
 * durable per-inbox queue: send appends, read drains.
 */
import { randomUUID } from "node:crypto"
import type { Clock, StoragePort } from "./ports.ts"
import { errorSignature } from "../core/errors/index.ts"
import { isArray, isRecord } from "../core/foundation/record.ts"
import { enqueueSerialized } from "../core/foundation/serial-queue.ts"

/** Storage prefix, deliberately separate from `goal/v1/` goal records. */
export const MESSAGE_PREFIX = "goal/msg/v1/"

/** Bound an inbox so a forgotten address cannot grow storage without limit. Oldest messages drop first. */
export const MAX_MESSAGES_PER_INBOX = 100

// Every plugin copy in the process must chain the same durable inbox, even when the host loads duplicate modules.
const INBOX_CHAINS_KEY = Symbol.for("goal-loop.message-inbox-chains")
const inboxChains = ((globalThis as Record<symbol, Map<string, Promise<unknown>> | undefined>)[INBOX_CHAINS_KEY] ??= new Map())

export interface AgentMessage {
  /** Sender's parent agent session id. */
  readonly from: string
  /** Recipient's parent agent session id (the inbox key). */
  readonly to: string
  readonly text: string
  readonly at: number
  readonly id: string
  /**
   * Acknowledgement-only reply: stored and readable, but it never wakes the recipient. Ack-only
   * traffic would otherwise ping-pong forever — each ack wakes the other session, which acks back.
   */
  readonly ack?: true
}

function isMessage(value: unknown): value is AgentMessage {
  if (!isRecord(value)) return false
  const m = value as Partial<AgentMessage>
  return (
    typeof m.id === "string" &&
    typeof m.from === "string" &&
    typeof m.to === "string" &&
    typeof m.text === "string" &&
    typeof m.at === "number" && Number.isFinite(m.at) &&
    (m.ack === undefined || m.ack === true)
  )
}

/**
 * Durable, per-recipient message queues on plugin storage.
 *
 * Writes to one inbox are chained process-wide so two senders finishing in either order cannot lose each other's message.
 * Probe mode (`readOnly`) drops writes and drains and reports counts as zero, matching `GoalStore`: a probe
 * instance must not mutate live session data.
 */
export class AgentMessaging {
  /** Signature of the last shape-invalid report per inbox: reads run on tick/tool cadence, so one corrupt entry must not spam onError. A clean read clears it. */
  private readonly malformedByInbox = new Map<string, string>()

  constructor(
    private readonly storage: StoragePort,
    private readonly clock: Clock,
    private readonly options: { readonly readOnly?: boolean; readonly onError?: (error: unknown) => void } = {},
  ) {}

  keyFor(agentID: string): string {
    return `${MESSAGE_PREFIX}${agentID}`
  }

  /** Append a message to `to`'s inbox, tagged with `from`. Returns the stored message. */
  send(from: string, to: string, text: string, ack = false): Promise<AgentMessage> {
    if (this.options.readOnly) {
      return Promise.resolve(this.compose(from, to, text, ack))
    }
    return this.enqueue(to, async () => {
      const inbox = await this.load(to)
      const message = this.compose(from, to, text, ack)
      const next = [...inbox, message].slice(-MAX_MESSAGES_PER_INBOX)
      await this.storage.set(this.keyFor(to), next)
      return message
    })
  }

  /** Number of messages waiting for `agentID`. Used for the unread hint in the context hook. */
  async count(agentID: string): Promise<number> {
    if (this.options.readOnly) return 0
    return (await this.load(agentID)).length
  }

  /** Return all messages for `agentID` and clear its inbox in one chained write. */
  drain(agentID: string): Promise<readonly AgentMessage[]> {
    if (this.options.readOnly) return Promise.resolve([])
    return this.enqueue(agentID, async () => {
      const inbox = await this.load(agentID)
      if (inbox.length > 0) await this.storage.set(this.keyFor(agentID), [])
      return inbox
    })
  }

  /** Read the inbox without draining it: a wake needs the bodies before the host accepts its steer. */
  peek(agentID: string): Promise<readonly AgentMessage[]> {
    if (this.options.readOnly) return Promise.resolve([])
    return this.load(agentID)
  }

  /**
   * Remove exactly the ids whose bodies were delivered by a wake. Mail that arrived after the peek keeps its
   * own wake, and a refused steer leaves the inbox intact for the retry or a manual goal_msg_read.
   */
  drainDelivered(agentID: string, ids: readonly string[]): Promise<void> {
    if (this.options.readOnly || ids.length === 0) return Promise.resolve()
    const delivered = new Set(ids)
    return this.enqueue(agentID, async () => {
      const inbox = await this.load(agentID)
      const next = inbox.filter((message) => !delivered.has(message.id))
      if (next.length !== inbox.length) await this.storage.set(this.keyFor(agentID), next)
    })
  }

  private compose(from: string, to: string, text: string, ack: boolean): AgentMessage {
    const at = this.clock.now()
    return { id: `${at.toString(36)}-${randomUUID()}`, from, to, text, at, ...(ack ? { ack: true as const } : {}) }
  }

  /** Report shape-invalid entries once per inbox (a clean read re-arms it): the valid entries still deliver, but a corrupt entry must leave a trace instead of vanishing on the next write-back. */
  private reportMalformedOnce(agentID: string): void {
    const error = new Error(`message inbox for ${agentID} contains shape-invalid entries`)
    const signature = errorSignature(error)
    if (this.malformedByInbox.get(agentID) === signature) return
    this.malformedByInbox.set(agentID, signature)
    try {
      this.options.onError?.(error)
    } catch {
      // A throwing error hook must never break inbox reads or writes.
    }
  }

  private async load(agentID: string): Promise<AgentMessage[]> {
    // A failed read must surface. Swallowing it as an empty array made `send` overwrite the inbox
    // with only the new message (dropping every queued one) and made `count` report a fake zero,
    // which also defeated the context hook's fail-closed unread check. A present-but-non-array
    // inbox is the same failure in stored form, so it throws too; only shape-invalid entries
    // inside an array are salvaged (filtered, traced once above) so valid mail still delivers.
    const value = await this.storage.get(this.keyFor(agentID))
    if (value === undefined) {
      this.malformedByInbox.delete(agentID)
      return []
    }
    if (!isArray(value)) throw new Error(`message inbox for ${agentID} has invalid shape: expected an array`)
    const inbox = value.filter(isMessage)
    if (inbox.length !== value.length) this.reportMalformedOnce(agentID)
    else this.malformedByInbox.delete(agentID)
    return inbox
  }

  /** Serialize writes per inbox across instances; a failure is logged by the caller's storage adapter and never wedges the chain. */
  private enqueue<T>(agentID: string, write: () => Promise<T>): Promise<T> {
    return enqueueSerialized(inboxChains, this.keyFor(agentID), write)
  }
}
