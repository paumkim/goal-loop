/** Standby watcher: wakes parked sessions when their submitted lease reaches the merge turn. */
import { dirname, join } from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { Logger } from "../../runtime/ports.ts"
import type { AgentMessaging } from "../../runtime/messaging.ts"
import type { MergeObligationRecord, StandbyRecord } from "../../core/coordinator/coordinator-wait.ts"
import { latestAdvancementFailure, readAdvancementLedger, type AdvancementLedgerRead } from "../../core/coordinator/advancement-ledger.ts"
import { mergeTurnWakeTextWithFailedChecks, mergeTurnWakeTextWithUnverifiedChecks } from "../../core/coordinator/merge-wake-failed-checks.ts"
import { advanceScanCursor, systemClock } from "../../runtime/ports.ts"
import {
  coordinatorMainRepoFromStatePath,
  fifoHead,
  isMergeObligation,
  isMergeTurn,
  isSessionId,
  isStandbyRecord,
  isSupersededMergeWake,
  mergeObligationKey,
  mergeObligationSessionFromKey,
  mergeObligationSlugFromKey,
  mergeOwnerAddress,
  MERGE_OBLIGATION_PREFIX,
  MERGE_WAKE_PREFIX,
  MERGE_WAKE_REINTERVAL_MS,
  mergeTurnWakeText,
  mergeWakeAddress,
  obligationNotifiedAt,
  readCoordinatorState,
  STANDBY_PREFIX,
  standbySessionFromKey,
  standbySlugFromKey,
} from "../../core/coordinator/coordinator-wait.ts"
import { coordinatorRoot, findRepository } from "../../core/coordinator/git.ts"
import { presentOrUnknown } from "../../core/foundation/presence.ts"
import { errorSignature } from "../../core/errors/index.ts"

/**
 * Bound on one host/storage await in a standby tick. The tick holds its re-entrancy guard across
 * those awaits, so a single call that never resolves would otherwise suppress every later tick —
 * and every merge wake — until the plugin reloads. Mirrors the work watcher's probe bound.
 */
export const STANDBY_AWAIT_TIMEOUT_MS = 10_000

export interface StandbyWatcherDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  /**
   * Plugin teardown signal. Dispose clears the interval but cannot cancel a tick already in flight, so
   * an aborted tick must stop before it scans, prompts or retires records — the next plugin instance
   * re-derives the same wake from the durable records left untouched. Optional so test constructions
   * that never dispose keep behaving exactly as before.
   */
  readonly lifetime?: AbortSignal
  readonly coordinatorStatePath: string | undefined
  /** State reader override; the durable coordinator file is used by default. */
  readonly readState?: typeof readCoordinatorState
  readonly coordinatorBin: string | undefined
  readonly messaging: AgentMessaging
  /**
   * True while the session still holds live background work of its own (a running shell or a descendant
   * subagent). The merge wake is a wake, not work: an actively merging session — typically blocked in its
   * `merge-next --wait` shell — must not be steered another copy of the directive.
   */
  readonly isBusy: (sessionID: string) => Promise<boolean>
  /** Per-await bound in one tick; defaults to `STANDBY_AWAIT_TIMEOUT_MS`. Tests pass a small value. */
  readonly probeTimeoutMs?: number
  readonly addStandby: (key: string, sessionID: string) => void
  readonly releaseStandby: (key: string, sessionID: string) => void
  /**
   * Mark one standby prefix proved after this tick scanned it completely and counted its live
   * records. This heals a setup restore scan that failed: the tick re-scans every 2s, so the
   * unknown reads only until the first complete tick. Optional so constructions without a
   * messaging restore keep their previous behaviour.
   */
  readonly proveStandbyScan?: (prefix: string) => void
}

/**
 * Coerce a host timestamp to epoch ms. Accepts the host's wire number, an ISO string, a `Date`, or a
 * `DateTime.Utc`-style object (`epochMilliseconds`/`epochMillis`); anything else is "no stamp".
 */
function stamp(value: unknown): number | undefined {
  if (value == null) return undefined
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (value instanceof Date) { const timeMs = value.getTime(); return Number.isFinite(timeMs) ? timeMs : undefined }
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  const wrapped = value as { epochMilliseconds?: unknown; epochMillis?: unknown }
  if (typeof wrapped.epochMilliseconds === "number" && Number.isFinite(wrapped.epochMilliseconds)) return wrapped.epochMilliseconds
  if (typeof wrapped.epochMillis === "number" && Number.isFinite(wrapped.epochMillis)) return wrapped.epochMillis
  return undefined
}

/**
 * Host-authoritative busy check shared with the work-loop watcher: `Session.Info.time` stamps
 * the start of the most recent execution (`busy`) and the end of the last completed one
 * (`idle`); `busy` later than `idle` (or no `idle`) means an execution is still in flight.
 * An absent `session.get` or a missing `busy` stamp falls back to "not busy" so callers'
 * in-memory probes still decide on hosts without this record. A rejecting read propagates:
 * folding it to "not busy" here would bypass callers' fail-closed probe handling and could
 * wake a session the host actually has in flight, with no log line anywhere.
 *
 * Two opt-in discounts, neither of which the standby watcher passes (a session blocked in a long
 * `merge-next --wait` shell carries a legitimately old busy stamp that is the only signal it is
 * still executing):
 *   - `endedAfterMs`: the caller observed this execution's terminal event at/after the busy stamp
 *     (the background tracker's last-end stamp). The execution demonstrably ended here, so a
 *     still-`busy > idle` stamp is abort residue — an execution ended by a compaction abort never
 *     stamps `idle` — not a live turn. This is the discount the work watcher uses: it keys on an
 *     observed end, never on the stamp's age.
 *   - `staleAfterMs` + `nowMs`: discounts a busy stamp older than the bound. Retained for its
 *     pinned callers/tests; the work watcher no longer passes it, because age does not separate a
 *     dead stamp from a live long execution — between tool calls both in-memory probes read idle
 *     (the host drops its running marker 400ms after the last stream delta; the tracker only
 *     sees shells/subagents), so an age discount wakes live turns older than the bound.
 */
export async function hostSessionBusy(
  ctx: Plugin.Context,
  sessionID: string,
  opts?: {
    readonly nowMs?: number
    readonly staleAfterMs?: number
    readonly endedAfterMs?: number
    /** Caller-supplied session read, so one tick can share a single `session.get` across its checks. */
    readonly readInfo?: (sessionID: string) => Promise<unknown>
  },
): Promise<boolean> {
  const get = (ctx.session as { get?: unknown }).get
  const readInfo = opts?.readInfo
  if (readInfo === undefined && typeof get !== "function") return false
  const info = await (readInfo ?? ((sessionID: string) => (get as (arg: { sessionID: string }) => Promise<unknown>).call(ctx.session, { sessionID })))(
    sessionID,
  )
  const time = (info as { time?: { busy?: unknown; idle?: unknown } } | undefined)?.time
  const busy = stamp(time?.busy)
  if (busy === undefined) return false
  const idle = stamp(time?.idle)
  if (idle !== undefined && busy <= idle) return false
  if (opts?.endedAfterMs !== undefined && busy <= opts.endedAfterMs) return false
  if (opts?.staleAfterMs !== undefined && opts.nowMs !== undefined && opts.nowMs - busy > opts.staleAfterMs) return false
  return true
}

export function startStandbyWatcher(deps: StandbyWatcherDeps): ReturnType<typeof setInterval> {
  const { ctx, log, probe, lifetime, coordinatorStatePath, coordinatorBin, messaging, isBusy, addStandby, releaseStandby, proveStandbyScan } =
    deps
  const tornDown = (): boolean => lifetime?.aborted === true
  const readState = deps.readState ?? readCoordinatorState
  const awaitTimeoutMs = deps.probeTimeoutMs ?? STANDBY_AWAIT_TIMEOUT_MS
  /**
   * Race one host/storage await against the bound. Abandoning is safe here: reads are side-effect
   * free, and a timed-out send/write fails into the existing retry paths (records stay untouched,
   * so the next tick re-delivers — wakes are at-least-once by design). Without the bound, one hung
   * call wedges the tick guard below forever and no merge wake ever fires again in this instance.
   */
  const bounded = async <T>(pending: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(`timed out after ${awaitTimeoutMs}ms`)), Math.min(awaitTimeoutMs, 2_147_483_647)) // clamp: delays overflow above 2^31-1 (Bun fires at once instead)
        }),
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }
  // ---- coordinator standby watcher
  // Background tick only: an agent parked after `coordinator submit` never polls the queue inside its turn.
  // When its submitted lease reaches the FIFO head and no merge holds the lock, send a message through the
  // existing functional message/session path and steer the session back into its merge turn. Delivery does NOT
  // finish the wait: the wait becomes a durable merge obligation that re-wakes until the lease is done, so a
  // wake that was missed, ignored or consumed by a dead turn cannot stall the lease forever.
  // A wake must land only in an idle session. The host's busy stamp answers that directly: a session blocked on
  // a long `merge-next --wait` shell still carries a live `busy` stamp, so it is left alone — it resumes on its
  // own when the shell returns and needs no second steer.
  /**
   * Host-authoritative execution state: `Session.Info.time` stamps the start of the most recent
   * execution (`busy`) and the end of the last completed one (`idle`), and a run that is still in
   * flight — including a session blocked in a long `merge-next --wait` shell — has `busy` later
   * than `idle` (or no `idle` at all). The in-memory signals below are per plugin instance and go
   * blank whenever the host reloads the plugin mid-run (every reload logs `loading plugin`), so a
   * busy merging session looked idle to a fresh tracker and was steered another copy of the merge
   * directive. The host's own record survives every reload. An absent record (`session.get`
   * absent or no `busy` stamp) falls back to the in-memory probes below, so behavior never
   * regresses on hosts without this record; a rejecting read instead fails closed in `isIdle`
   * (no wake, one deduped warning) and retries next tick, rather than falling back as "not busy".
   */
  /**
   * Set for the duration of one tick only. The tick's foreign-repo check and its idle probe read the
   * same session record milliseconds apart; sharing one `session.get` halves the host calls without
   * caching across ticks, so every tick still sees a fresh host snapshot.
   */
  let tickReadInfo: ((sessionID: string) => Promise<unknown>) | undefined
  const hostBusy = (sessionID: string, freshSnapshot = false): Promise<boolean> =>
    hostSessionBusy(ctx, sessionID, !freshSnapshot && tickReadInfo !== undefined ? { readInfo: tickReadInfo } : undefined)
  /** String() of the last reported idle-probe failure per session; an identical repeat stays silent until a probe succeeds. */
  const lastIdleProbeError = new Map<string, string>()
  const reportIdleProbeError = (sessionID: string, error: unknown): void => {
    const fingerprint = errorSignature(error)
    if (lastIdleProbeError.get(sessionID) === fingerprint) return
    lastIdleProbeError.set(sessionID, fingerprint)
    try {
      log.warn("goal standby idle probe failed", { sessionID, error: fingerprint })
    } catch {
      // Reporting runs in the probe's catch; a throwing logger must not take the tick down.
    }
  }
  /**
   * Sessions whose last idle probe was blocked by the host busy stamp. Reported once per block run
   * (until a probe gets past the stamp): a session parked forever behind a stale stamp — an execution
   * that ended without stamping `idle` — otherwise suppresses every merge wake with no log line,
   * while a legitimately merging session is *expected* to sit here, so one line per run is the trace.
   */
  const hostBusyBlocked = new Set<string>()
  const noteHostBusyBlocked = (sessionID: string): void => {
    if (hostBusyBlocked.has(sessionID)) return
    hostBusyBlocked.add(sessionID)
    try {
      log.warn("goal standby idle blocked", { sessionID, blocker: "host-busy" })
    } catch {
      // Reporting runs in the probe's path; a throwing logger must not take the tick down.
    }
  }
  const isIdle = async (sessionID: string, freshSnapshot = false): Promise<boolean> => {
    try {
      if (await bounded(hostBusy(sessionID, freshSnapshot))) {
        lastIdleProbeError.delete(sessionID)
        noteHostBusyBlocked(sessionID)
        return false
      }
      hostBusyBlocked.delete(sessionID)
      const busy = await bounded(isBusy(sessionID))
      lastIdleProbeError.delete(sessionID)
      return !busy
    } catch (error) {
      // A failed activity check must never wake, so the tick retries — but the retry must leave a
      // trace: a persistently failing probe otherwise suppresses every merge wake with no log line.
      // Dedupe per unchanged failure because this runs on every 2s tick, possibly several times per tick.
      reportIdleProbeError(sessionID, error)
      return false
    }
  }
  // One tick at a time. A slow storage or coordinator read must not let the next 2s tick scan the same
  // entries and wake the same session twice. The flag is cleared in finally on every path, including returns —
  // and every await inside is bounded, so finally always gets to run instead of waiting on a hung host call.
  let standbyTickRunning = false
  const standbyWatcher = setInterval(() => {
    if (standbyTickRunning) return
    standbyTickRunning = true
    void (async () => {
      if (probe || !coordinatorStatePath || tornDown()) return
      // The host paginates scan, so collect every page of both prefixes before any removal
      // or wake: a scan torn mid-pagination throws into the tick's catch and discards the
      // tick, instead of building trackedSlugs (and the recovery sweep's double-wake) or
      // retiring records from a prefix it only half saw.
      const scanAllEntries = async (prefix: string) => {
        const entries: Array<{ key: string; value: unknown }> = []
        let after: string | undefined
        const seenCursors = new Set<string>()
        do {
          const page = await bounded(ctx.storage.scan({ prefix, limit: 200, ...(after ? { after } : {}) }))
          entries.push(...page.entries)
          after = advanceScanCursor(after, page.next, seenCursors)
        } while (after)
        return { entries }
      }
      const [standbyScan, obligationScan] = await Promise.all([
        scanAllEntries(STANDBY_PREFIX),
        scanAllEntries(MERGE_OBLIGATION_PREFIX),
      ])
      if (tornDown()) return
      const state = await bounded(
        readState(coordinatorStatePath, (error) =>
          log.warn("goal coordinator state read failed", { error: errorSignature(error) }),
        ),
      )
      if (!state) return
      const now = systemClock.now()
      const getSession = (ctx.session as { get?: unknown }).get
      const tickSessions = new Map<string, Promise<unknown>>()
      const readInfo = (sessionID: string): Promise<unknown> => {
        if (typeof getSession !== "function") return Promise.resolve(undefined)
        const cached = tickSessions.get(sessionID)
        if (cached !== undefined) return cached
        const pending = bounded((getSession as (arg: { sessionID: string }) => Promise<unknown>).call(ctx.session, { sessionID }))
        tickSessions.set(sessionID, pending)
        return pending
      }
      tickReadInfo = readInfo
      // The wake is built for the repo owning this state file: its main repo is named in the directive
      // and its own coordinator binary wins over the plugin copy every served repo would otherwise name.
      const mainRepo = coordinatorMainRepoFromStatePath(coordinatorStatePath)
      const projectBin = mainRepo ? join(mainRepo, "packages", "coordinator", "bin", "coordinator") : undefined
      const bin = projectBin && presentOrUnknown(projectBin) ? projectBin : (coordinatorBin ?? "coordinator")
      // True when the session provably runs in another repo. Standby storage is shared across plugin
      // instances, so a foreign record scanned here is left to its own watcher — never woken with this
      // repo's directive, never retired here. Unknown directory (no host location, failed read): false,
      // keeping the previous same-repo behavior for older hosts and direct test constructions.
      const isForeignSession = async (sessionID: string): Promise<boolean> => {
        if (!mainRepo) return false
        try {
          const info = (await readInfo(sessionID)) as { location?: { directory?: unknown } } | undefined
          const repository = typeof info?.location?.directory === "string" && info.location.directory ? findRepository(info.location.directory) : undefined
          return repository !== undefined && coordinatorRoot(repository) !== mainRepo
        } catch { return false }
      }
      // A recorded NO advancement verdict means "merge now" would just re-fail the same checks:
      // name what to fix first instead of sending a bare merge-turn wake.
      // Read lazily, once per tick that actually builds a wake: the ledger tail read and record parse
      // is the tick's heaviest storage work, and most ticks find nothing to wake.
      let advancementLoad: Promise<AdvancementLedgerRead> | undefined
      const wakeText = async (slug: string): Promise<string> => {
        advancementLoad ??= bounded(
          readAdvancementLedger(join(dirname(coordinatorStatePath), "advancement.jsonl"), (error) =>
            log.warn("goal advancement ledger read failed", { error: errorSignature(error) }),
          ),
        )
        const ledger = await advancementLoad
        const failedChecks = latestAdvancementFailure(ledger.records, slug)
        if (failedChecks.length > 0) return mergeTurnWakeTextWithFailedChecks(slug, bin, failedChecks, mainRepo)
        // A degraded read may hide the latest verdict: neither "merge now" nor a named fix is
        // proved, so the wake asks for the checklist to be re-run.
        if (ledger.completeness.kind === "degraded") return mergeTurnWakeTextWithUnverifiedChecks(slug, bin, mainRepo)
        return mergeTurnWakeText(slug, bin, mainRepo)
      }
      type Wake = {
        key: string
        record: StandbyRecord | MergeObligationRecord
        address: string
        sessionID: string
        text: string
        /** A wait record promoted on delivery, so the old key can be retired after the wake lands. */
        standby?: { key: string; record: StandbyRecord }
      }
      // Slugs with any live record. The recovery sweep must not re-queue a lease that is already tracked.
      const trackedSlugs = new Set<string>()

      const collectStandbyWakes = async (): Promise<Wake[]> => {
        const wakes: Wake[] = []
        // First delivery for a parked wait. The record stays in place until the message and steer succeed;
        // the tick mutex already prevents a concurrent tick from re-reading it while delivery is in flight.
        for (const entry of standbyScan.entries) {
          const sessionID = standbySessionFromKey(entry.key)
          // Drop poisoned shared kv: merge-turn wakes only target real `ses` session ids.
          // Warn first like the shape-invalid branch below: silently, the parked session never
          // wakes and nothing says why; the removal happens once per poisoned key.
          if (!isSessionId(sessionID)) {
            log.warn("goal standby record has invalid session id; dropping it", { key: entry.key })
            await bounded(ctx.storage.remove(entry.key))
            continue
          }
          if (!isStandbyRecord(entry.value)) {
            // Dropping the poisoned record is right (below), but silently: the parked session never
            // wakes and nothing says why. Warn first; the removal itself is unchanged.
            log.warn("goal standby record has invalid shape; dropping it", { key: entry.key })
            await bounded(ctx.storage.remove(entry.key))
            continue
          }
          // The key is authoritative for the target lease: a stale record body must not wake the wrong slug.
          const slug = standbySlugFromKey(entry.key) ?? entry.value.slug
          const lease = state.leases?.[slug]
          // Another agent can land or release the lease while we wait. Retire the wait so the session is not
          // marked active forever on a lease that can never reach its turn (a foreign session's record is
          // not ours to retire: its absence here says nothing about its own repo's state).
          if (!lease || lease.status === "done") {
            if (!(await isForeignSession(sessionID))) {
              await bounded(ctx.storage.remove(entry.key))
              releaseStandby(entry.key, sessionID)
            }
            continue
          }
          // An explicit merge-owner transfer supersedes this record: the old session must not be
          // nudged again. Retire it without tracking the slug, so the recovery sweep can re-route
          // the same turn to the owner. (A foreign record is left to its own repo's watcher.)
          if (isSupersededMergeWake(sessionID, lease)) {
            if (!(await isForeignSession(sessionID))) {
              await bounded(ctx.storage.remove(entry.key))
              releaseStandby(entry.key, sessionID)
            }
            continue
          }
          trackedSlugs.add(slug)
          // A live record counts its session parked from this tick on — the same set the setup
          // restore counts, refreshed every tick — so a restore scan that failed at setup heals
          // here instead of leaving the session readable as not-parked.
          addStandby(entry.key, sessionID)
          // A same-slug lease here must not wake a session running in another repo (see isForeignSession).
          if (!isMergeTurn(state, slug) || (await isForeignSession(sessionID))) continue
          // A still-executing or still-busy turn does not need a steer; keep the record for the next tick
          // instead of interrupting work with a queue-plumbing message.
          if (!(await isIdle(sessionID))) continue
          wakes.push({
            key: mergeObligationKey(sessionID, slug),
            record: { slug, address: sessionID, at: entry.value.at, notifiedAt: now },
            address: sessionID,
            sessionID,
            text: await wakeText(slug),
            standby: { key: entry.key, record: entry.value },
          })
        }
        return wakes
      }

      const collectObligationWakes = async (): Promise<Wake[]> => {
        const wakes: Wake[] = []
        // Re-wake an obligation while its lease is still at the merge turn. Only landing retires it.
        for (const entry of obligationScan.entries) {
          const record = entry.value
          const sessionID = mergeObligationSessionFromKey(entry.key)
          // Drop poisoned shared kv: a non-`ses` key can never be a valid merge-turn target.
          // Warn first, as in the standby loop above; the removal happens once per poisoned key.
          if (!isSessionId(sessionID)) {
            log.warn("goal merge obligation record has invalid session id; dropping it", { key: entry.key })
            await bounded(ctx.storage.remove(entry.key))
            continue
          }
          if (!isMergeObligation(record)) {
            log.warn("goal merge obligation record has invalid shape; dropping it", { key: entry.key })
            await bounded(ctx.storage.remove(entry.key))
            continue
          }
          const slug = mergeObligationSlugFromKey(entry.key) ?? record.slug
          const lease = state.leases?.[slug]
          if (!lease || lease.status !== "submitted") {
            if (!(await isForeignSession(sessionID))) {
              await bounded(ctx.storage.remove(entry.key))
              releaseStandby(entry.key, sessionID)
            }
            continue
          }
          // Superseded by an explicit transfer: retire the old owner's obligation and leave the
          // slug untracked so the recovery sweep re-targets it at the new owner.
          if (isSupersededMergeWake(sessionID, lease)) {
            if (!(await isForeignSession(sessionID))) {
              await bounded(ctx.storage.remove(entry.key))
              releaseStandby(entry.key, sessionID)
            }
            continue
          }
          trackedSlugs.add(slug)
          addStandby(entry.key, sessionID)
          if (!isMergeTurn(state, slug) || (await isForeignSession(sessionID))) continue
          if (!(await isIdle(sessionID))) continue
          if (now - obligationNotifiedAt(record) < MERGE_WAKE_REINTERVAL_MS) continue
          wakes.push({
            key: entry.key,
            record: { slug, address: sessionID, at: record.at, notifiedAt: now },
            address: sessionID,
            sessionID,
            text: await wakeText(slug),
          })
        }
        return wakes
      }

      const wakes = [...(await collectStandbyWakes()), ...(await collectObligationWakes())]

      // Recovery sweep: a submitted head lease with no wait or obligation record has no wake scheduled —
      // its wake may have been lost, its session never parked, or the plugin may have restarted. Re-queue it
      // from the session id registered on the lease by `coordinator identify` (automatic on claim).
      const head = fifoHead(state)
      if (head && isMergeTurn(state, head) && !trackedSlugs.has(head)) {
        const headLease = state.leases?.[head]
        // An explicit owner wins; without one, the identify-registered session/agent address does.
        const address = mergeOwnerAddress(headLease) ?? mergeWakeAddress(headLease)
        // Do not interrupt a turn that is already running (typically the submit turn or the merge itself):
        // the next tick re-queues it once the session is idle, so a recovery wake cannot land in the middle
        // of the work it owes.
        if (address && !(await isForeignSession(address)) && await isIdle(address)) {
          const record: MergeObligationRecord = { slug: head, address, at: now, notifiedAt: now }
          wakes.push({ key: mergeObligationKey(address, head), record, address, sessionID: address, text: await wakeText(head) })
        }
      }

      // Both prefixes were scanned to their last page above (a torn scan threw into the tick
      // catch and discarded the tick) and every live record was counted, so the uncounted
      // sessions are proved not-parked as of those scans: heal any failed setup restore.
      proveStandbyScan?.(STANDBY_PREFIX)
      proveStandbyScan?.(MERGE_OBLIGATION_PREFIX)

      const deliverWakes = async (wakes: Wake[]): Promise<void> => {
        const readDeliveryState = () => bounded(
          readState(coordinatorStatePath, (error) =>
            log.warn("goal coordinator state read failed", { error: errorSignature(error) }),
          ),
        )
        const seenWakeKeys = new Set<string>()
        for (const wake of wakes) {
          // Teardown landed while this tick was gathering wakes: stop before delivering any of them and
          // leave every record untouched for the next instance. A wake already sent is not rolled back —
          // it still retires its record below (at-least-once), so this guard sits before `send`, not after.
          if (tornDown()) break
          // One durable record can appear on both scans, and recovery can see the same head: deliver at most once.
          if (seenWakeKeys.has(wake.key)) continue
          seenWakeKeys.add(wake.key)
          // Never write a non-`ses` address into shared kv or call the host with it.
          if (!isSessionId(wake.sessionID)) continue
          // Wake collection and delivery are separate awaits. Re-read the coordinator state first,
          // then host activity so the idle probe is the last await before send. A slow state read
          // must not leave a stale idle answer that allows a newly busy session to receive a wake.
          if (tornDown()) break
          const freshState = await readDeliveryState()
          // The fresh-state read can also outlive disposal; do not deliver after it.
          if (tornDown()) break
          if (!freshState) continue
          if (!isMergeTurn(freshState, wake.record.slug)) continue
          if (isSupersededMergeWake(wake.sessionID, freshState.leases?.[wake.record.slug])) continue
          if (!(await isIdle(wake.sessionID, true))) continue
          if (tornDown()) break
          let ok = false
          let sentID: string | undefined
          try {
            const sent = await bounded(messaging.send("goal-loop-coordinator", wake.sessionID, wake.text))
            sentID = typeof sent?.id === "string" ? sent.id : undefined
            ok = true
          } catch (error) {
            // Without the durable message the agent has no wake at all; leave the record untouched so the
            // next tick retries it.
            log.warn("goal standby message failed", { sessionID: wake.sessionID, error: errorSignature(error) })
          }
          if (ok) {
            // The mailbox write is an await too. Revalidate state, activity and teardown before the
            // steer so a landing, transfer, busy turn or disposal during send cannot deliver a stale wake.
            if (tornDown()) break
            const stateAfterSend = await readDeliveryState()
            if (tornDown()) break
            if (!stateAfterSend || !isMergeTurn(stateAfterSend, wake.record.slug)) continue
            if (isSupersededMergeWake(wake.sessionID, stateAfterSend.leases?.[wake.record.slug])) continue
            if (!(await isIdle(wake.sessionID, true))) continue
            if (tornDown()) break
            // A merge-turn wake must steer the parked turn immediately, even when another lease of the same
            // session is still parked (the generic wake helper would queue that as "active"). Address only
            // the real `ses` session; never fall back to a parent/room alias, which would duplicate the wake.
            const delivered = await bounded(
              ctx.session.prompt({ sessionID: wake.sessionID, text: wake.text, delivery: "steer" } as Parameters<typeof ctx.session.prompt>[0]),
            )
              .then(() => true)
              .catch((error) => { log.warn("goal standby wake failed", { sessionID: wake.sessionID, error: errorSignature(error) }); return false })
            if (!delivered) {
              log.warn("goal standby wake undelivered; retrying next tick", { sessionID: wake.sessionID })
              ok = false
            }
          }
          if (!ok) continue
          // The prompt landed, so the durable mailbox copies of this wake have done their job: drain
          // them (the peer-wake path drains its delivered ids the same way). Leaving them would
          // resurface the stale merge directive ahead of the next peer letter, and every re-wake —
          // obligation retries after a refused prompt included — piles up another copy until the inbox
          // cap evicts real mail. Drain by this lease's wake prefix, not only the id just sent, so
          // refused-retry and pre-fix copies are cleaned too; peer mail and other leases' wakes keep
          // their own ids. Best-effort only: the wake already delivered, so a failed drain must not
          // flip `ok` (that would re-prompt a duplicate); copies stay as the manual `goal_msg_read`
          // fallback, matching the prompt-failed path above.
          if (typeof messaging.drainDelivered === "function") {
            try {
              const deliveredIDs: string[] = sentID !== undefined ? [sentID] : []
              if (typeof messaging.peek === "function") {
                const ownedPrefix = `${MERGE_WAKE_PREFIX}${wake.record.slug}.`
                const inbox = await bounded(messaging.peek(wake.sessionID))
                for (const message of inbox) {
                  if (message.text.startsWith(ownedPrefix) && !deliveredIDs.includes(message.id)) deliveredIDs.push(message.id)
                }
              }
              if (deliveredIDs.length > 0) await bounded(messaging.drainDelivered(wake.sessionID, deliveredIDs))
            } catch (error) {
              log.warn("goal standby wake mailbox drain failed", { sessionID: wake.sessionID, error: errorSignature(error) })
            }
          }
          // Delivered: retire the wait key and keep the durable obligation. The session stays counted as
          // active work until the lease lands, and a later tick re-wakes if it still has not.
          if (wake.standby) {
            await bounded(ctx.storage.remove(wake.standby.key))
            releaseStandby(wake.standby.key, wake.sessionID)
          }
          await bounded(ctx.storage.set(wake.key, wake.record as unknown as Parameters<typeof ctx.storage.set>[1]))
          addStandby(wake.key, wake.sessionID)
        }
      }
      await deliverWakes(wakes)
    })().catch((error) => log.warn("goal standby watcher failed", { error: errorSignature(error) }))
      .finally(() => { tickReadInfo = undefined; standbyTickRunning = false })
  }, 2_000)
  return standbyWatcher
}
