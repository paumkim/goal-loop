/**
 * Coordinator merge-turn standby: the durable record an agent parks on after `coordinator submit`, and the
 * pure FIFO check that decides when the system should wake it.
 *
 * The gate is the only authority on timing: the agent submits, registers a wait, and ends its turn. The plugin
 * watches the same coordinator state file the CLI writes; only when the parked lease becomes the FIFO head and no
 * merge holds the lock does it send the one-shot wake. A busy gate stays silent, so the session stays parked.
 *
 * Nothing here polls on the agent's behalf inside a turn: the watcher is a cheap background tick in the plugin,
 * and the wake is one `session.prompt`, the same delivery path `goal_msg_send` already uses.
 */
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { provesAbsence } from "../foundation/presence.ts"
import { isArray, isRecord } from "../foundation/record.ts"
import type { BackgroundPort } from "../../runtime/ports.ts"

/** Storage prefix for standby records, deliberately separate from goal records and agent messages. */
export const STANDBY_PREFIX = "goal/standby/v1/"

/**
 * Durable merge obligation: written when a merge-turn wake is delivered and retired only when the lease lands.
 * A delivered wake is not proof that the agent ran `merge-next` — the obligation keeps the session parked and
 * lets the watcher re-wake a submitted-but-unmerged head, so a lost or ignored wake cannot stall the lease.
 */
export const MERGE_OBLIGATION_PREFIX = "goal/merge-obligation/v1/"

/** Quiet period after a delivered wake before the watcher re-sends it while the lease is still unmerged. */
export const MERGE_WAKE_REINTERVAL_MS = 60_000

/** Prefix of the coordinator's own merge wake; recognized so a re-read never reformats it as peer mail. */
export const MERGE_WAKE_PREFIX = "goal-loop: it is your merge turn for lease "

/**
 * The main checkout owning a coordinator state file (`<root>/.goal-loop/coordinator/state.json`, legacy
 * `.term/` included); other paths answer `undefined`. The wake names this directory: "the main repo"
 * alone is ambiguous when repositories share plugin storage.
 */
export const coordinatorMainRepoFromStatePath = (statePath: string): string | undefined =>
  /^(.+)[/\\]\.(?:goal-loop|term)[/\\]coordinator[/\\]state\.json$/.exec(statePath)?.[1]

/**
 * One-shot directive for a merge-turn wake. The gate owns the wording because it owns the wake: the resumed
 * turn's first and only action must be `merge-next` from the main repo (named when `mainRepo` is given) —
 * no branch/status pre-check, no preamble Thought, no spec re-read. No other instruction rides the wake.
 */
export const mergeTurnWakeText = (slug: string, bin = "coordinator", mainRepo?: string): string =>
  `${MERGE_WAKE_PREFIX}${slug}. Merge now — no pre-checks. Run \`${bin} merge-next --wait --target ${slug}\`${mainRepo ? ` from the main repo at \`${mainRepo}\`` : " from the main repo"} as your first and only action: do not check git branch, status, spec or merge-status first. Then confirm the lease is done with \`${bin} status --json --all\`. A submitted lease is only merge-ready, not done.`

export const isMergeTurnWakeText = (text: string): boolean => text.startsWith(MERGE_WAKE_PREFIX)

export interface StandbyRecord {
  /** Submitted lease the agent is waiting to land. */
  readonly slug: string
  /** Real OpenCode session id of the waiting agent; merge-turn wakes are addressed here. */
  readonly address: string
  /** When the agent parked, epoch ms. */
  readonly at: number
}

/** OpenCode session ids used for merge-turn wakes. Non-`ses` addresses are dropped before shared kv is touched. */
export const SESSION_ID_PATTERN = /^ses_[A-Za-z0-9_-]{1,124}$/

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_PATTERN.test(value)
}

/**
 * One record per (session, submitted lease): a session can park several leases at once, and retiring one
 * record must not clear the others. The slug lives in the key, not only in the record body, so a stale body
 * cannot retarget a wake.
 */
export const standbyKey = (sessionID: string, slug: string): string => `${STANDBY_PREFIX}${sessionID}/${slug}`

/** Decode a `<session>/<slug>` key under a known prefix. Legacy keys carry only the session id. */
function splitKey(key: string, prefix: string): { sessionID: string; slug?: string } | undefined {
  if (!key.startsWith(prefix)) return undefined
  const rest = key.slice(prefix.length)
  const slash = rest.indexOf("/")
  const sessionID = slash === -1 ? rest : rest.slice(0, slash)
  if (!sessionID) return undefined
  return slash === -1 ? { sessionID } : { sessionID, slug: rest.slice(slash + 1) || undefined }
}

/** Decode a standby key. Legacy keys carry only a session id, with the slug supplied by the record body. */
export function standbySessionFromKey(key: string): string | undefined {
  return splitKey(key, STANDBY_PREFIX)?.sessionID
}

export function standbySlugFromKey(key: string): string | undefined {
  return splitKey(key, STANDBY_PREFIX)?.slug
}

export function isStandbyRecord(value: unknown): value is StandbyRecord {
  if (!isRecord(value)) return false
  const r = value as Partial<StandbyRecord>
  return typeof r.slug === "string" && r.slug !== "" && isSessionId(r.address) && typeof r.at === "number" && Number.isFinite(r.at)
}

/** A standby record promoted to a merge obligation. `notifiedAt` is 0 until the first wake lands. */
export interface MergeObligationRecord extends StandbyRecord {
  readonly notifiedAt?: number
}

export const mergeObligationKey = (sessionID: string, slug: string): string => `${MERGE_OBLIGATION_PREFIX}${sessionID}/${slug}`

export function mergeObligationSessionFromKey(key: string): string | undefined {
  return splitKey(key, MERGE_OBLIGATION_PREFIX)?.sessionID
}

export function mergeObligationSlugFromKey(key: string): string | undefined {
  return splitKey(key, MERGE_OBLIGATION_PREFIX)?.slug
}

export function isMergeObligation(value: unknown): value is MergeObligationRecord {
  if (!isStandbyRecord(value)) return false
  const notifiedAt = (value as MergeObligationRecord).notifiedAt
  return notifiedAt === undefined || (typeof notifiedAt === "number" && Number.isFinite(notifiedAt))
}

export const obligationNotifiedAt = (record: MergeObligationRecord): number =>
  typeof record.notifiedAt === "number" && Number.isFinite(record.notifiedAt) ? record.notifiedAt : 0

/** Structural view of coordinator state; the CLI writes more fields, none of which matter to the wake check. */
interface CoordinatorLease {
  readonly status?: unknown
  readonly submittedAt?: unknown
  readonly createdAt?: unknown
  /** Real OpenCode session id registered by `coordinator identify`; non-`ses` values are not wake addresses. */
  readonly session?: unknown
  /** Legacy/room agent field. A recovery wake may use it only when it is itself a real `ses` session id. */
  readonly agent?: unknown
  /** Explicit merge-turn owner set by `coordinator identify --transfer`; only a real `ses` id counts. */
  readonly mergeOwner?: unknown
}
export interface CoordinatorState {
  readonly leases?: Record<string, CoordinatorLease>
  readonly mergeLock?: unknown
}

const turnStamp = (lease: CoordinatorLease | undefined): string => {
  if (!lease) return ""
  if (typeof lease.submittedAt === "string") return lease.submittedAt
  if (typeof lease.createdAt === "string") return lease.createdAt
  return ""
}

/**
 * Oldest submitted lease: the same key the coordinator's `merge-next` FIFO guard uses
 * (`sort_by(.value.submittedAt // .value.createdAt // "")`). `Object.entries` keeps JSON insertion order, so
 * equal stamps tie the same way jq's stable sort does.
 */
export function fifoHead(state: CoordinatorState): string | undefined {
  const leases = state.leases
  if (!isRecord(leases)) return undefined
  const submitted = Object.entries(leases)
    .filter(([, lease]) => lease && lease.status === "submitted")
    // jq's sort_by compares strings by byte order. localeCompare uses ICU collation, where punctuation
    // and case can rank differently (e.g. lowercase "z" sorts before uppercase "Z"), picking a different head.
    .sort(([, a], [, b]) => {
      const left = turnStamp(a)
      const right = turnStamp(b)
      return left < right ? -1 : left > right ? 1 : 0
    })
  return submitted[0]?.[0]
}

/**
 * True exactly when `slug` is the next lease the coordinator will land. A live merge lock defers the wake:
 * `merge-next` would refuse the lock anyway, and waking early would spend the resumed turn on another wait.
 */
export function isMergeTurn(state: CoordinatorState, slug: string): boolean {
  const lease = state.leases?.[slug]
  if (!lease || lease.status !== "submitted") return false
  if (state.mergeLock !== null && state.mergeLock !== undefined) return false
  return fifoHead(state) === slug
}

/**
 * Registered wake address of a lease. Recovery must not invent an address: only a real `ses` session id
 * registered on the lease by `coordinator identify` is safe to wake. Non-`ses` room/agent names are dropped.
 */
export function mergeWakeAddress(lease: CoordinatorLease | undefined): string | undefined {
  if (isSessionId(lease?.session)) return lease.session
  if (isSessionId(lease?.agent)) return lease.agent
  return undefined
}

/**
 * Explicit merge-turn owner of a lease, when `coordinator identify --transfer` recorded one.
 * Only a real `ses` session id is an address: an absent or malformed owner is ignored, so the
 * legacy `session`/`agent` fallback still applies and a stale value can never silence the wake.
 */
export function mergeOwnerAddress(lease: CoordinatorLease | undefined): string | undefined {
  return isSessionId(lease?.mergeOwner) ? lease.mergeOwner : undefined
}

/**
 * True when a durable wake record addressed to `sessionID` was superseded by an explicit
 * merge-owner transfer: the replaced session must not be woken again. No usable owner means
 * no supersession, keeping the previous behavior as the fallback.
 */
export function isSupersededMergeWake(sessionID: string, lease: CoordinatorLease | undefined): boolean {
  const owner = mergeOwnerAddress(lease)
  return owner !== undefined && owner !== sessionID
}

function coordinatorSlugFromOutput(result: unknown, pattern: RegExp): string | undefined {
  if (!isRecord(result)) return undefined
  const { output, content } = result as { output?: unknown; content?: unknown }
  const text =
    typeof output === "string"
      ? output
      : isArray(content)
        ? content
            .map((part) => (part && typeof part === "object" ? (part as { text?: unknown }).text : undefined))
            .filter((part): part is string => typeof part === "string")
            .join("\n")
        : ""
  return pattern.exec(text)?.[1]
}

/**
 * Recognize the coordinator's `claimed wt/<slug> worktree <path>` success line. The plugin uses it to
 * register the running session on a fresh lease automatically, so `coordinator peers` has a messaging
 * address even when the agent never remembers to run `coordinator identify`. Only the exact success line
 * counts: a transcript mention of a claim must not write to the live lease state.
 */
export function claimedSlugFromClaimOutput(result: unknown): string | undefined {
  return coordinatorSlugFromOutput(result, /\bclaimed wt\/([a-z0-9][a-z0-9-]*) worktree\b/)
}

/**
 * A parked agent is still active work, not a stale session: the goal is live and the agent is waiting on a
 * submitted lease, so the evaluator must abstain instead of judging mid-wait. `GoalController.isActive` is that
 * signal, and it reads `BackgroundPort.busy`, so standby contributes one virtual worker there. This wrapper is
 * installed only on the controller's port — the compactor keeps the real tracker, whose job is physical work.
 */
export function withStandbyActivity(
  background: BackgroundPort,
  // `undefined` means the parked set could not be proved (the restore scan is still in flight or
  // failed): the session may be parked under a record nobody read, so "not parked" is unknown,
  // never a proved idle.
  isStandby: (sessionID: string) => boolean | undefined,
): BackgroundPort {
  return {
    busy: async (sessionID) => {
      const work = await background.busy(sessionID)
      const parked = isStandby(sessionID)
      // Reject into the consumers' existing failed-busy-check path (bounded retry, then evaluate):
      // folding unknown to the unparked answer would let the evaluator judge a parked wait as stale.
      if (parked === undefined) throw new Error(`standby state unknown for ${sessionID}; cannot prove parked or not parked`)
      return parked ? { subagents: work.subagents + 1, shells: work.shells } : work
    },
  }
}

/**
 * Report a failed state/lock read through `onError`. A missing file stays silent — before any
 * coordinator state exists, and whenever no merge holds the on-disk lock, absence is the common
 * case. Any other failure (unreadable file, malformed JSON) must leave a trace: folding it to
 * "no turn yet" / "no holder" silently parks a session forever, or wakes it into a running merge.
 * A throwing `onError` hook is fenced off, mirroring the store's error hook.
 */
function reportReadFailure(error: unknown, onError?: (error: unknown) => void): void {
  if (provesAbsence(error)) return
  try {
    onError?.(error)
  } catch {
    // A throwing error hook must not break the read path.
  }
}

/**
 * Read a non-empty lock record line, tri-state: the holder text, `null` when the file proves
 * absent or empty (no recorded holder), or `undefined` when the file exists but cannot be
 * read — presence unknown, which must never fold into "no merge running".
 */
async function readLockLine(path: string, onError?: (error: unknown) => void): Promise<string | null | undefined> {
  try {
    const text = (await readFile(path, "utf8")).trim()
    return text === "" ? null : text
  } catch (error) {
    reportReadFailure(error, onError)
    return provesAbsence(error) ? null : undefined
  }
}

/**
 * A live merge is held as an on-disk lock by `merge-next`: a `.merge-lock/holder` record under the data dir
 * (legacy `.merge-lock-file` fallback), acquired before the `mergeLock` field is mirrored into `state.json`.
 * `coordinator merge-status` reads that on-disk lock; the merge-turn wake must see the same fact. The CLI clears
 * the on-disk record when the merge releases, so a transient null `mergeLock` does not mean no merge is running.
 */
async function onDiskMergeLock(statePath: string, onError?: (error: unknown) => void): Promise<unknown> {
  const dataDir = dirname(statePath)
  // An unreadable holder (`undefined`) short-circuits to unknown: falling through to the
  // legacy record, or to `null`, would read a possibly-held lock as free and wake its head.
  const holder = await readLockLine(join(dataDir, ".merge-lock", "holder"), onError)
  if (holder !== null) return holder
  const legacy = await readLockLine(join(dataDir, ".merge-lock-file"), onError)
  if (legacy !== null) return legacy
  return null
}

/**
 * Read and minimally validate coordinator state. Any failure is "no turn yet", never a wake.
 * A missing file is silent, but any other failure surfaces through `onError` first: a corrupt or
 * unreadable state file — or parsed JSON with the wrong shape — otherwise reads as "not your turn"
 * on every tick, and a parked session is never woken for its merge turn, with no trace.
 */
export async function readCoordinatorState(
  statePath: string,
  onError?: (error: unknown) => void,
): Promise<CoordinatorState | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(statePath, "utf8"))
    if (!isRecord(value)) {
      // Parsed JSON with the wrong shape is a corrupt state file, not an absent one: trace it through
      // the same fenced hook as a read/parse failure, or a parked session reads "not your turn" forever
      // with no trace. Still fail closed — a shape-invalid file never yields a wake.
      reportReadFailure(new Error("coordinator state has invalid shape: root is not an object"), onError)
      return undefined
    }
    const leases = (value as { leases?: unknown }).leases
    if (leases !== undefined && !isRecord(leases)) {
      reportReadFailure(new Error("coordinator state has invalid shape: leases is not an object"), onError)
      return undefined
    }
    let validLeases: Record<string, unknown> | undefined
    if (leases !== undefined) {
      // Per-entry shape is the root check one level down: a non-record entry, or a FIFO-relevant
      // field (`status`/`submittedAt`/`createdAt`) present but not a string, silently filters or
      // mis-sorts in `fifoHead`/`isMergeTurn` (a numeric stamp read as "" sorts to the head) — the
      // parked session reads "not your turn" forever with no trace. Drop the invalid entries, count
      // them once per read, and keep every valid sibling; the return below swaps in the cleaned map.
      validLeases = {}
      let invalidLeaseCount = 0
      for (const [slug, lease] of Object.entries(leases as Record<string, unknown>)) {
        if (!isRecord(lease)) {
          invalidLeaseCount++
          continue
        }
        const record = lease as Record<string, unknown>
        if (
          (record.status !== undefined && typeof record.status !== "string") ||
          (record.submittedAt !== undefined && typeof record.submittedAt !== "string") ||
          (record.createdAt !== undefined && typeof record.createdAt !== "string")
        ) {
          invalidLeaseCount++
          continue
        }
        validLeases[slug] = lease
      }
      if (invalidLeaseCount > 0) {
        reportReadFailure(new Error(`coordinator state has invalid shape: ${invalidLeaseCount} lease record(s) are invalid`), onError)
      }
    }
    const recordedLock = (value as { mergeLock?: unknown }).mergeLock ?? null
    // Legal recorded locks are null, a legacy slug string, or a holder object. Any other type is
    // truthy in `isMergeTurn`, deferring the wake forever with no trace — report it; the value is
    // kept, so the wake still fails closed exactly as before.
    if (recordedLock !== null && typeof recordedLock !== "string" && !isRecord(recordedLock)) {
      reportReadFailure(new Error("coordinator state has invalid shape: mergeLock is not an object or string"), onError)
    }
    // A recorded `mergeLock` wins; otherwise fall back to the on-disk lock `merge-next` actually holds.
    // An unreadable on-disk holder is unknown, not free: fail closed with no state (no wake),
    // exactly like an unreadable state file above, instead of folding to `mergeLock: null`.
    const mergeLock = recordedLock !== null ? recordedLock : await onDiskMergeLock(statePath, onError)
    if (mergeLock === undefined) return undefined
    return {
      ...(value as CoordinatorState),
      ...(validLeases !== undefined ? { leases: validLeases as CoordinatorState["leases"] } : {}),
      mergeLock,
    }
  } catch (error) {
    reportReadFailure(error, onError)
    return undefined
  }
}
