/**
 * Repo-local, forward-only OpenCode usage observations.
 *
 * The first snapshot for a session is a baseline, never retrospective usage. Later unique
 * snapshots are retained as forward observations; cumulative values are never summed or
 * presented as repository totals. Moved and unknown sessions therefore stay unavailable
 * until a fresh baseline exists in this repository.
 */
import { randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { closeSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { errorSignature } from "../core/errors/index.ts"
import { resolveProjectRoot } from "../core/coordinator/git.ts"
import { isRecord } from "../core/foundation/record.ts"
import { stringField } from "../core/foundation/safe-field.ts"
import type { ServerEvent } from "../runtime/events.ts"
import type { Logger } from "../runtime/ports.ts"
import { USAGE_HTML_REL, USAGE_HTML_TEMP_CHECK_REL, writeUsageReportHtml } from "./usage-report.ts"

export const USAGE_TRACKING_REL = ".goal-loop/usage/tracking.json"
const MAX_SESSIONS = 200
const MAX_EVENTS_PER_SESSION = 50
const TRACKED_EVENTS = new Set(["session.created", "session.moved", "session.usage.updated", "session.deleted"])

type TokenFields = {
  readonly input: number | null
  readonly output: number | null
  readonly reasoning: number | null
  readonly cache: { readonly read: number | null; readonly write: number | null }
}

interface UsageSnapshot {
  readonly cost: number | null
  readonly tokens: TokenFields | null
  readonly recordedAt: string
  readonly eventId: string
  readonly eventAt: number
}

type SessionStatus = "active" | "needs-baseline" | "moved" | "deleted"

interface SessionRecord {
  readonly sessionID: string
  readonly directory: string
  status: SessionStatus
  baseline: UsageSnapshot | null
  events: UsageSnapshot[]
  createdAt: string | null
  updatedAt: string | null
  lastEventId: string | null
  lastEventAt: number | null
  eventIds?: string[]
}

interface TrackingReport {
  version: 1
  directory: string
  sessions: SessionRecord[]
  tombstones?: Array<{ sessionID: string; status: "moved" | "deleted"; eventId: string; eventAt: number; eventIds?: string[] }>
  updatedAt: string | null
}

const USAGE_TRACKING_TEMP_GLOB = ".goal-loop/usage/.tracking.json.tmp-*"
const USAGE_HTML_TEMP_GLOB = ".goal-loop/usage/.report.html.tmp-*"
const USAGE_TRACKING_IGNORE_PATHS = [USAGE_TRACKING_REL, ".goal-loop/usage/tracking.json.lock", ".goal-loop/usage/.tracking.json.tmp-check"]
const USAGE_HTML_IGNORE_PATHS = [USAGE_HTML_REL, USAGE_HTML_TEMP_CHECK_REL]

function usagePathsCovered(projectRoot: string, paths: readonly string[], temporaryGlobs: readonly string[]): boolean {
  try {
    if (lstatSync(join(projectRoot, ".gitignore")).isSymbolicLink()) return false
    // Match the writers' numeric <pid>-<counter> shape, not a UUID-shaped lookalike.
    const probes = temporaryGlobs.flatMap((glob) => [
      glob.replace("*", `${process.pid}-0`),
      glob.replace("*", `${process.pid}-1`),
    ])
    for (const path of [...paths, ...probes]) {
      const ignored = spawnSync("git", ["-C", projectRoot, "check-ignore", "-q", "--", path], { stdio: "ignore", timeout: 3000 })
      if (ignored.status !== 0) return false
    }
    const tracked = spawnSync("git", ["-C", projectRoot, "ls-files", "--", ...paths, ...temporaryGlobs], { encoding: "utf8", timeout: 3000 })
    return tracked.status === 0 && tracked.stdout.trim() === ""
  } catch {
    return false
  }
}

export function usageTrackingIgnoreCovered(projectRoot: string): boolean {
  return usagePathsCovered(projectRoot, USAGE_TRACKING_IGNORE_PATHS, [USAGE_TRACKING_TEMP_GLOB])
}

export function usageHtmlIgnoreCovered(projectRoot: string): boolean {
  return usagePathsCovered(projectRoot, USAGE_HTML_IGNORE_PATHS, [USAGE_HTML_TEMP_GLOB])
}

export function usageIgnoreCovered(projectRoot: string): boolean {
  return usagePathsCovered(projectRoot, [...USAGE_TRACKING_IGNORE_PATHS, ...USAGE_HTML_IGNORE_PATHS], [USAGE_TRACKING_TEMP_GLOB, USAGE_HTML_TEMP_GLOB])
}

export interface UsageTrackerOptions {
  readonly projectRoot: string
  readonly log: Logger
  readonly probe?: boolean
  /** Setup asserts the already-checked ignore gate before enabling HTML output. */
  readonly htmlIgnoreCovered?: boolean
  /** Test seam; production resolves each event directory to its repository root. */
  readonly rootFor?: (directory: string) => string
}

export interface UsageTracker {
  initialize(): void
  handleEvent(event: ServerEvent): Promise<void>
  flush(): Promise<void>
}

const numberOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null

function tokensOrNull(value: unknown): TokenFields | null {
  if (!isRecord(value)) return null
  const cache = isRecord(value.cache) ? value.cache : {}
  const tokens: TokenFields = {
    input: numberOrNull(value.input),
    output: numberOrNull(value.output),
    reasoning: numberOrNull(value.reasoning),
    cache: { read: numberOrNull(cache.read), write: numberOrNull(cache.write) },
  }
  const fields = [tokens.input, tokens.output, tokens.reasoning, tokens.cache.read, tokens.cache.write]
  return fields.every((field) => field === null) ? null : tokens
}

function iso(value: number): string {
  return new Date(value).toISOString()
}

function within(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

function assertNoSymlinkComponents(root: string, directory: string): void {
  const path = relative(root, directory)
  if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error("usage tracking directory escapes repository")
  let current = root
  for (const segment of path.split(sep)) {
    current = join(current, segment)
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`usage tracking path is a symlink: ${current}`)
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ENOENT") break
      throw error
    }
  }
}

function eventIdentity(event: ServerEvent): { id: string; at: number } | null {
  const id = stringField(event, "id")
  const at = event.created
  if (!id || typeof at !== "number" || !Number.isFinite(at)) return null
  return { id, at }
}

function snapshotFromEvent(event: ServerEvent, identity: { id: string; at: number }): UsageSnapshot | null {
  const data = isRecord(event.data) ? event.data : undefined
  if (!data) return null
  const cost = numberOrNull(data.cost)
  const tokens = tokensOrNull(data.tokens)
  if (cost === null && tokens === null) return null
  return { cost, tokens, recordedAt: iso(identity.at), eventId: identity.id, eventAt: identity.at }
}

function validSnapshot(value: unknown): boolean {
  if (!isRecord(value)) return false
  const validNumber = (entry: unknown): boolean => entry === null || typeof entry === "number" && Number.isFinite(entry) && entry >= 0
  return validNumber(value.cost)
    && (value.tokens === null || isRecord(value.tokens))
    && typeof value.recordedAt === "string"
    && typeof value.eventId === "string"
    && typeof value.eventAt === "number" && Number.isFinite(value.eventAt)
}

function validSession(value: unknown): boolean {
  if (!isRecord(value) || typeof value.sessionID !== "string" || typeof value.directory !== "string" || typeof value.status !== "string") return false
  if (!["active", "needs-baseline", "moved", "deleted"].includes(value.status)) return false
  if (value.baseline !== null && !validSnapshot(value.baseline)) return false
  if (!Array.isArray(value.events) || value.events.length > MAX_EVENTS_PER_SESSION || !value.events.every(validSnapshot)) return false
  if (value.eventIds !== undefined && (!Array.isArray(value.eventIds) || !value.eventIds.every((id) => typeof id === "string"))) return false
  return (value.createdAt === null || typeof value.createdAt === "string")
    && (value.updatedAt === null || typeof value.updatedAt === "string")
    && (value.lastEventId === null || typeof value.lastEventId === "string")
    && (value.lastEventAt === null || typeof value.lastEventAt === "number" && Number.isFinite(value.lastEventAt))
}

function validReport(value: unknown, root: string): value is TrackingReport {
  if (!isRecord(value) || value.version !== 1 || value.directory !== root || !Array.isArray(value.sessions) || value.sessions.length > MAX_SESSIONS) return false
  if (!value.sessions.every(validSession)) return false
  if (value.tombstones !== undefined && (!Array.isArray(value.tombstones) || value.tombstones.length > MAX_SESSIONS || !value.tombstones.every((entry) =>
    isRecord(entry)
    && typeof entry.sessionID === "string"
    && (entry.status === "moved" || entry.status === "deleted")
    && typeof entry.eventId === "string"
    && typeof entry.eventAt === "number" && Number.isFinite(entry.eventAt)
    && (entry.eventIds === undefined || Array.isArray(entry.eventIds) && entry.eventIds.every((id) => typeof id === "string"))))) return false
  return value.updatedAt === null || typeof value.updatedAt === "string"
}

function rejectSymlink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error(`usage tracking path is a symlink: ${path}`)
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error
  }
}

/** Longer than any writer can hold the lock: writing one small report takes milliseconds. */
const USAGE_LOCK_STALE_MS = 60_000

/**
 * A lock left by a crashed writer must not disable usage tracking forever. Its owner is
 * provably gone when the pid in its token no longer exists, or when it is older than any
 * writer could hold it. An unreadable, foreign or fresh token stays held.
 */
function staleUsageLock(lock: string): boolean {
  let token: string
  let modified: number
  try {
    token = readFileSync(lock, "utf8")
    modified = statSync(lock).mtimeMs
  } catch {
    return false
  }
  const owner = Number.parseInt(token.split(":", 1)[0] ?? "", 10)
  if (Number.isInteger(owner) && owner > 0) {
    try {
      process.kill(owner, 0)
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ESRCH") return true
    }
  }
  return Date.now() - modified > USAGE_LOCK_STALE_MS
}

export function createUsageTracker(options: UsageTrackerOptions): UsageTracker {
  const { log, probe = false } = options
  const rootFor = options.rootFor ?? resolveProjectRoot
  const root = realpathSync(options.projectRoot)
  let htmlIgnoreCovered = options.htmlIgnoreCovered
  let report: TrackingReport | undefined
  let queue: Promise<void> = Promise.resolve()
  let temporaryCounter = 0

  const warn = (message: string, error: unknown): void => {
    try {
      log.warn(message, { error: errorSignature(error) })
    } catch {
      // Logging must not break event processing.
    }
  }

  const refreshHtml = async (): Promise<void> => {
    if (probe) return
    // Resolve the gate once per tracker, never with a git spawn on each event.
    const covered = htmlIgnoreCovered ?? usageIgnoreCovered(root)
    htmlIgnoreCovered = covered
    if (!covered) return
    try {
      await writeUsageReportHtml({ projectRoot: root, ignoreCovered: covered })
    } catch (error) {
      warn("repo usage HTML report failed", error)
    }
  }

  const reportDirectory = (): string => {
    const directory = dirname(join(root, USAGE_TRACKING_REL))
    assertNoSymlinkComponents(root, directory)
    mkdirSync(directory, { recursive: true })
    const canonical = realpathSync(directory)
    if (!within(root, canonical)) throw new Error(`usage tracking directory escapes repository: ${canonical}`)
    return canonical
  }

  const reportFile = (): string => join(reportDirectory(), "tracking.json")

  const acquireLock = async (): Promise<() => Promise<void>> => {
    const lock = join(reportDirectory(), "tracking.json.lock")
    const token = `${process.pid}:${randomUUID()}`
    const deadline = Date.now() + 5000
    while (true) {
      let descriptor: number
      try {
        descriptor = openSync(lock, "wx")
      } catch (error) {
        if (!error || (error as { code?: unknown } | null)?.code !== "EEXIST") throw error
        if (staleUsageLock(lock)) {
          try {
            unlinkSync(lock)
          } catch {
            // Another waiter reclaimed it first; the next open decides the winner.
          }
          continue
        }
        if (Date.now() >= deadline) throw new Error("usage tracking lock timeout")
        await new Promise((resolve) => setTimeout(resolve, 50))
        continue
      }
      try {
        writeSync(descriptor, token)
      } catch (error) {
        // A token write that never landed must not leave the lock behind.
        try {
          unlinkSync(lock)
        } catch {
          // Keep the original error.
        }
        throw error
      } finally {
        closeSync(descriptor)
      }
      return async () => {
        try {
          if (readFileSync(lock, "utf8") === token) unlinkSync(lock)
        } catch {
          // Do not remove another writer's replacement lock.
        }
      }
    }
  }

  const writeReport = (next: TrackingReport): void => {
    const directory = reportDirectory()
    const target = join(directory, "tracking.json")
    rejectSymlink(target)
    const temporary = join(directory, `.tracking.json.tmp-${process.pid}-${temporaryCounter++}`)
    try {
      writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: "wx", mode: 0o600 })
    } catch (error) {
      try {
        unlinkSync(temporary)
      } catch {
        // Best-effort scratch cleanup.
      }
      throw error
    }
    try {
      rejectSymlink(target)
      if (realpathSync(directory) !== directory) throw new Error("usage tracking directory changed")
      renameSync(temporary, target)
    } catch (error) {
      try {
        unlinkSync(temporary)
      } catch {
        // Best-effort scratch cleanup; never mask the original error.
      }
      throw error
    }
    report = next
  }

  const writeInitialReport = (target: string, initial: TrackingReport): boolean => {
    const temporary = join(dirname(target), `.tracking.json.tmp-${process.pid}-${temporaryCounter++}`)
    try {
      writeFileSync(temporary, `${JSON.stringify(initial, null, 2)}\n`, { flag: "wx", mode: 0o600 })
      try {
        linkSync(temporary, target)
        return true
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "EEXIST") return false
        throw error
      }
    } finally {
      try {
        unlinkSync(temporary)
      } catch {
        // Best-effort scratch cleanup.
      }
    }
  }

  const load = (): TrackingReport => {
    if (report) return report
    const target = reportFile()
    rejectSymlink(target)
    let text: string
    try {
      text = readFileSync(target, "utf8")
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "ENOENT") throw error
      const initial: TrackingReport = { version: 1, directory: root, sessions: [], tombstones: [], updatedAt: null }
      if (writeInitialReport(target, initial)) {
        report = initial
        return initial
      }
      rejectSymlink(target)
      text = readFileSync(target, "utf8")
    }
    const parsed: unknown = JSON.parse(text)
    if (!validReport(parsed, root)) throw new Error("invalid repo-local usage tracking report")
    report = parsed
    return parsed
  }

  const find = (current: TrackingReport, sessionID: string): SessionRecord | undefined =>
    current.sessions.find((session) => session.sessionID === sessionID)

  const newer = (session: SessionRecord | undefined, identity: { id: string; at: number }): boolean => {
    if (!session) return true
    const ids = new Set([...(session.eventIds ?? []), ...(session.lastEventId ? [session.lastEventId] : [])])
    if (ids.has(identity.id)) return false
    return session.lastEventAt === null || identity.at >= session.lastEventAt
  }

  const touch = (session: SessionRecord, identity: { id: string; at: number }): void => {
    const ids = [...(session.eventIds ?? [])]
    if (session.lastEventId && !ids.includes(session.lastEventId)) ids.push(session.lastEventId)
    if (!ids.includes(identity.id)) ids.push(identity.id)
    session.eventIds = ids.slice(-100)
    session.updatedAt = iso(identity.at)
    session.lastEventId = identity.id
    session.lastEventAt = identity.at
  }

  const save = (current: TrackingReport, at: number): void => {
    current.updatedAt = iso(at)
    writeReport(current)
  }

  const upsertTombstone = (current: TrackingReport, sessionID: string, status: "moved" | "deleted", identity: { id: string; at: number }): boolean => {
    const tombstones = current.tombstones ?? (current.tombstones = [])
    const existing = tombstones.find((entry) => entry.sessionID === sessionID)
    const previousIds = new Set([...(existing?.eventIds ?? []), ...(existing ? [existing.eventId] : [])])
    if (existing && (previousIds.has(identity.id) || identity.at < existing.eventAt)) return false
    const eventIds = [...previousIds, identity.id].filter((id, index, ids) => ids.indexOf(id) === index).slice(-100)
    const next = { sessionID, status, eventId: identity.id, eventAt: identity.at, eventIds }
    if (existing) Object.assign(existing, next)
    else tombstones.push(next)
    if (tombstones.length > MAX_SESSIONS) tombstones.shift()
    return true
  }

  const clearTombstone = (current: TrackingReport, sessionID: string, identity: { id: string; at: number }): string[] | null => {
    const tombstone = current.tombstones?.find((entry) => entry.sessionID === sessionID)
    if (!tombstone) return []
    const ids = new Set([...(tombstone.eventIds ?? []), tombstone.eventId])
    if (ids.has(identity.id) || identity.at < tombstone.eventAt) return null
    current.tombstones = current.tombstones?.filter((entry) => entry.sessionID !== sessionID)
    return [...ids]
  }

  const processEvent = async (event: ServerEvent): Promise<void> => {
    if (probe) return
    const type = stringField(event, "type") ?? ""
    if (!TRACKED_EVENTS.has(type)) return
    const identity = eventIdentity(event)
    if (!identity) return
    const current = structuredClone(load())
    const data = isRecord(event.data) ? event.data : undefined
    const sessionID = data ? stringField(data, "sessionID") : undefined
    if (!sessionID) return
    const session = find(current, sessionID)
    const tombstone = current.tombstones?.find((entry) => entry.sessionID === sessionID)
    const lifecycleAllowed = (!tombstone || !new Set([...(tombstone.eventIds ?? []), tombstone.eventId]).has(identity.id) && identity.at >= tombstone.eventAt) && (!session || newer(session, identity))

    if (type === "session.deleted") {
      if (!lifecycleAllowed) return
      if (session) {
        session.status = "deleted"
        session.baseline = null
        session.events = []
        touch(session, identity)
      }
      upsertTombstone(current, sessionID, "deleted", identity)
      save(current, identity.at)
      return
    }

    const location = type === "session.usage.updated"
      ? isRecord(event.location) ? stringField(event.location, "directory") : undefined
      : data && isRecord(data.location) ? stringField(data.location, "directory") : undefined
    if (type === "session.usage.updated" && tombstone) return
    if (!location) return
    const eventRoot = realpathSync(rootFor(location))

    if (type === "session.created") {
      if (eventRoot !== root || !lifecycleAllowed || session) return
      const cleared = clearTombstone(current, sessionID, identity)
      if (!cleared) return
      current.sessions.push({
        sessionID,
        directory: root,
        status: "needs-baseline",
        baseline: null,
        events: [],
        createdAt: iso(identity.at),
        updatedAt: iso(identity.at),
        lastEventId: identity.id,
        lastEventAt: identity.at,
        eventIds: [identity.id, ...cleared],
      })
      if (current.sessions.length > MAX_SESSIONS) current.sessions.shift()
      save(current, identity.at)
      return
    }

    if (type === "session.moved") {
      if (!lifecycleAllowed) return
      if (eventRoot === root) {
        const cleared = clearTombstone(current, sessionID, identity)
        if (!cleared) return
        if (session) {
          session.eventIds = [...new Set([...(session.eventIds ?? []), ...cleared])].slice(-100)
          session.status = "needs-baseline"
          session.baseline = null
          session.events = []
          touch(session, identity)
        } else {
          current.sessions.push({
            sessionID,
            directory: root,
            status: "needs-baseline",
            baseline: null,
            events: [],
            createdAt: iso(identity.at),
            updatedAt: iso(identity.at),
            lastEventId: identity.id,
            lastEventAt: identity.at,
            eventIds: [identity.id, ...cleared],
          })
          if (current.sessions.length > MAX_SESSIONS) current.sessions.shift()
        }
        save(current, identity.at)
        return
      }
      if (session && !newer(session, identity)) return
      if (session) {
        session.status = "moved"
        session.baseline = null
        session.events = []
        touch(session, identity)
      }
      upsertTombstone(current, sessionID, "moved", identity)
      save(current, identity.at)
      return
    }

    if (eventRoot !== root) {
      if (!session || !newer(session, identity)) return
      session.status = "moved"
      session.baseline = null
      session.events = []
      touch(session, identity)
      upsertTombstone(current, sessionID, "moved", identity)
      save(current, identity.at)
      return
    }

    const snapshot = snapshotFromEvent(event, identity)
    if (!session) {
      if (!snapshot) return
      current.sessions.push({
        sessionID,
        directory: root,
        status: "active",
        baseline: snapshot,
        events: [],
        createdAt: snapshot.recordedAt,
        updatedAt: snapshot.recordedAt,
        lastEventId: identity.id,
        lastEventAt: identity.at,
        eventIds: [identity.id],
      })
      if (current.sessions.length > MAX_SESSIONS) current.sessions.shift()
      save(current, identity.at)
      return
    }
    if (session.status === "deleted" || !newer(session, identity)) return
    if (!snapshot || session.baseline === null || session.status === "needs-baseline" || session.status === "moved") {
      session.status = snapshot ? "active" : "needs-baseline"
      session.baseline = snapshot
      session.events = []
      touch(session, identity)
      save(current, identity.at)
      return
    }
    session.events.push(snapshot)
    if (session.events.length > MAX_EVENTS_PER_SESSION) session.events.shift()
    session.baseline = snapshot
    session.status = "active"
    touch(session, identity)
    save(current, identity.at)
  }

  return {
    initialize(): void {
      if (probe) return
      load()
      queue = queue.then(refreshHtml)
    },
    handleEvent(event: ServerEvent): Promise<void> {
      if (probe || !TRACKED_EVENTS.has(stringField(event, "type") ?? "")) return Promise.resolve()
      queue = queue.then(async () => {
        const release = await acquireLock()
        try {
          report = undefined
          await processEvent(event)
        } finally {
          await release()
        }
        await refreshHtml()
      }).catch((error) => warn("repo usage tracking failed", error))
      return queue
    },
    async flush(): Promise<void> {
      await queue
    },
  }
}
