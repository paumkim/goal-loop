/** Standby watcher: wakes parked sessions when their submitted lease reaches the merge turn. */
import type { Plugin } from "@opencode/plugin"
import type { Logger } from "../../runtime/ports.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { AgentMessaging } from "../../runtime/messaging.ts"
import type { MergeObligationRecord, StandbyRecord } from "../../core/coordinator/coordinator-wait.ts"
import { systemClock } from "../../runtime/ports.ts"
import { mergeTurnWakeText } from "../../core/prompts.ts"
import {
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
  standbySessionFromKey,
  standbySlugFromKey,
} from "../../core/coordinator/coordinator-wait.ts"

export interface StandbyWatcherDeps {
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
