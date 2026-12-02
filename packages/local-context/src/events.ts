/**
 * Event model. Every captured event is append-only, already redacted, and keeps raw
 * payload separate from the compact summary. `ts` is epoch milliseconds.
 */
import { repoInfoFor } from "./repo.ts"
import { redactDeep, redactSecrets } from "./redact.ts"
import { CMD_MAX_CHARS, SUMMARY_MAX_CHARS, truncateChars } from "./limits.ts"

export type EventSource = "fs" | "shell"

export interface ContextEvent {
  readonly ts: number
  readonly source: EventSource
  readonly kind: string
  readonly repo: string | null
  readonly cwd: string | null
  readonly payload: Record<string, unknown>
  readonly summary: string
}

/** Shell telemetry as sent by the hook; only `cmd` is required. */
export interface ShellTelemetry {
  readonly cmd: string
  readonly cwd?: string
  readonly exit_code?: number
  readonly duration_ms?: number
  readonly timestamp?: number | string
  readonly repo?: string
  readonly branch?: string
  readonly session?: string
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const optionalString = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined)
const optionalNumber = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

/** Parse epoch ms or ISO-8601; invalid/missing -> undefined. */
export function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.round(value)
  }
  if (typeof value === "string") {
    const asNumber = Number(value)
    if (value.trim() !== "" && Number.isFinite(asNumber)) return parseTimestamp(asNumber)
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return undefined
}

/** JSON parsing that never throws; returns null for non-object payloads. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(text))
  } catch {
    return null
  }
}

/**
 * Normalize one shell-telemetry message. Returns null when `cmd` is missing or empty;
 * unknown fields are dropped; secrets are scrubbed; sizes are capped.
 */
export function normalizeShellEvent(raw: unknown, extraPatterns: readonly RegExp[] = [], now: number = Date.now()): ContextEvent | null {
  const record = typeof raw === "string" ? parseJsonObject(raw) : asRecord(raw)
  if (!record) return null
  const cmdRaw = optionalString(record["cmd"]) ?? optionalString(record["command"])
  if (!cmdRaw || cmdRaw.trim() === "") return null
  const cmd = truncateChars(redactSecrets(cmdRaw, extraPatterns), CMD_MAX_CHARS)
  const cwd = redactSecrets(optionalString(record["cwd"]) ?? "", extraPatterns) || null
  const explicitRepo = optionalString(record["repo"])
  const detected = cwd ? repoInfoFor(cwd) : { repo: undefined, branch: undefined }
  const repo = redactSecrets(explicitRepo ?? detected.repo ?? "", extraPatterns) || null
  const branch = redactSecrets(optionalString(record["branch"]) ?? detected.branch ?? "", extraPatterns) || undefined
  const session = optionalString(record["session"]) ?? optionalString(record["session_id"]) ?? optionalString(record["sessionId"])
  const exitCode = optionalNumber(record["exit_code"]) ?? optionalNumber(record["exitCode"])
  const durationMs = optionalNumber(record["duration_ms"]) ?? optionalNumber(record["durationMs"])
  const ts = parseTimestamp(record["timestamp"] ?? record["ts"]) ?? now
  const payload: Record<string, unknown> = { cmd }
  if (cwd) payload["cwd"] = cwd
  if (exitCode !== undefined) payload["exit_code"] = exitCode
  if (durationMs !== undefined) payload["duration_ms"] = durationMs
  if (branch) payload["branch"] = branch
  if (session) payload["session"] = redactSecrets(session, extraPatterns)
  const kind = "command"
  const exitText = exitCode === undefined ? "" : ` exit=${exitCode}`
  const durText = durationMs === undefined ? "" : ` ${Math.round(durationMs)}ms`
  const summary = truncateChars(`shell ${cmd}${exitText}${durText}`, SUMMARY_MAX_CHARS)
  return { ts, source: "shell", kind, repo, cwd, payload, summary }
}

/** Build an fs event; `kind` is create/change/delete/rename; never captures file contents. */
export function makeFsEvent(input: {
  kind: string
  path: string
  cwd: string
  repo: string | undefined
  branch: string | undefined
  watchedRoot: string
  mtimeMs?: number
  size?: number
  ts?: number
}, extraPatterns: readonly RegExp[] = []): ContextEvent {
  const safePath = redactSecrets(input.path, extraPatterns)
  const payload: Record<string, unknown> = { path: safePath, watched_root: input.watchedRoot, kind: input.kind }
  if (input.mtimeMs !== undefined) payload["mtime_ms"] = Math.round(input.mtimeMs)
  if (input.size !== undefined) payload["size"] = input.size
  if (input.branch) payload["branch"] = input.branch
  const rel = safePath.startsWith(input.watchedRoot) ? safePath.slice(input.watchedRoot.length).replace(/^[/\\]/, "") : safePath
  return {
    ts: input.ts ?? Date.now(),
    source: "fs",
    kind: input.kind,
    repo: input.repo ? redactSecrets(input.repo, extraPatterns) : null,
    cwd: redactSecrets(input.cwd, extraPatterns),
    payload,
    summary: truncateChars(`fs ${input.kind} ${rel}`, SUMMARY_MAX_CHARS),
  }
}

/** Final defensive pass before storage. */
export function scrubEvent(event: ContextEvent, extraPatterns: readonly RegExp[] = []): ContextEvent {
  const payload = redactDeep(event.payload, extraPatterns) as Record<string, unknown>
  return { ...event, payload, summary: truncateChars(redactSecrets(event.summary, extraPatterns), SUMMARY_MAX_CHARS) }
}
