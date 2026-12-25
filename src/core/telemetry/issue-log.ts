/**
 * Automatic issue log for tool errors and plugin warnings/errors, read by the work-loop wake.
 *
 * The host swallows plugin console output and a failed tool call leaves only a transcript line:
 * neither survives a cold reset or reaches the next autonomous cycle. This sink keeps a small
 * bounded JSONL trail per project under `.goal-loop/issues/`:
 *   - `recordToolError` writes a tool `execute.after` failure under the calling session's file;
 *   - `withIssueRecorder` wraps the plugin logger and mirrors every `warn`/`error` line under the
 *     session named in its fields, or the shared `_plugin` file when no session is named;
 *   - `readIssueDigest` folds the session's and plugin entries into a bounded, grouped digest that
 *     the work-loop wake appends to its prompt;
 *   - `consumeIssueLogs` rotates the consumed files to one `.1` generation after the wake is sent.
 *
 * Every write is best-effort: a logging failure never throws into a tool call or log site. Messages
 * are redacted for credential shapes and bounded before they reach disk or a prompt. The files are
 * rotated at `ISSUE_LOG_MAX_BYTES` and read with a bounded tail, so no tick or wake scans a growing log.
 */
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { isSessionId } from "../coordinator/coordinator-wait.ts"
import { redactCredentials } from "../credentials/redact.ts"
import { errorSignature } from "../errors/index.ts"
import { isRecord } from "../foundation/record.ts"
import { safeCutIndex } from "../foundation/text-boundary.ts"
import type { Logger } from "../../runtime/ports.ts"
/** Runtime directory holding the issue logs; gitignored like the other project-local journals. */
export const ISSUE_LOG_DIR = ".goal-loop/issues"
/** Rotation threshold in bytes, matching one generation of history kept in `<file>.1`. */
export const ISSUE_LOG_MAX_BYTES = 512 * 1024
/** Longest single issue message kept on disk and in a wake digest. */
export const ISSUE_MESSAGE_MAX_CHARS = 160
/** Most grouped issue rows one wake digest carries. */
export const ISSUE_DIGEST_MAX_ITEMS = 6
/** Character cap for the whole wake digest, keeping the wake text bounded. */
export const ISSUE_DIGEST_MAX_CHARS = 700
const PLUGIN_FILE = "_plugin"
const KINDS: ReadonlySet<string> = new Set(["tool_error", "warning", "error"])
export type IssueKind = "tool_error" | "warning" | "error"
export interface IssueEntry {
  readonly version: 1
  readonly at: string
  readonly kind: IssueKind
  readonly message: string
  readonly tool?: string
  readonly sessionID?: string
}
export interface IssueInput {
  readonly kind: IssueKind
  readonly message: string
  readonly tool?: string
  readonly sessionID?: string
  readonly at?: string
}
export interface IssueLogOptions {
  /** Clock override for tests; defaults to Date.now. */
  readonly now?: () => number
  /** Rotation threshold in bytes; defaults to ISSUE_LOG_MAX_BYTES. */
  readonly maxBytes?: number
}
export interface IssueDigestOptions {
  readonly maxItems?: number
  readonly maxChars?: number
}
export const issueLogDir = (projectRoot: string): string => join(projectRoot, ISSUE_LOG_DIR)
/** One session's log file, or the shared plugin file when no valid session is named. */
export const issueLogPath = (projectRoot: string, sessionID?: string): string =>
  join(issueLogDir(projectRoot), `${sessionID !== undefined && isSessionId(sessionID) ? encodeURIComponent(sessionID) : PLUGIN_FILE}.jsonl`)
const collapse = (text: string): string => text.replace(/\s+/g, " ").trim()
/** Redact and bound a message before it reaches disk or a wake prompt. */
function cleanMessage(text: string, maxChars = ISSUE_MESSAGE_MAX_CHARS): string {
  const flat = collapse(redactCredentials(text))
  if (!flat) return "unknown error"
  if (maxChars <= 0) return ""
  if (flat.length <= maxChars) return flat
  return `${flat.slice(0, safeCutIndex(flat, Math.max(1, maxChars - 1)))}…`
}
const cleanLabel = (text: string): string => cleanMessage(text, 48)
/** Extract the readable text of a thrown value, tool error or logged error field. */
function errorText(error: unknown): string {
  if (typeof error === "string") return error
  if (isRecord(error) && typeof error.message === "string") return error.message
  return errorSignature(error)
}
function parseEntry(value: unknown): IssueEntry | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined
  if (typeof value.at !== "string" || typeof value.kind !== "string" || !KINDS.has(value.kind) || typeof value.message !== "string") return undefined
  return {
    version: 1,
    at: value.at,
    kind: value.kind as IssueKind,
    message: value.message,
    ...(typeof value.tool === "string" && value.tool ? { tool: value.tool } : {}),
    ...(typeof value.sessionID === "string" && value.sessionID ? { sessionID: value.sessionID } : {}),
  }
}
/** Best-effort parse of JSONL issue text; malformed or unknown-shape lines are skipped. */
export function parseIssueEntries(text: string): IssueEntry[] {
  const out: IssueEntry[] = []
  for (const line of text.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const entry = parseEntry(JSON.parse(trimmed))
      if (entry) out.push(entry)
    } catch {
      // A torn or corrupt line is skipped; the log is advisory and must never break a wake.
    }
  }
  return out
}
/** Bounded read of one JSONL log: a missing file reads as empty, an oversized file keeps its tail. */
function readJsonl(file: string, maxBytes: number): IssueEntry[] {
  let text: string
  try {
    const size = statSync(file).size
    if (size <= maxBytes) {
      text = readFileSync(file, "utf8")
    } else {
      const fd = openSync(file, "r")
      try {
        const buffer = Buffer.alloc(maxBytes)
        const read = readSync(fd, buffer, 0, maxBytes, size - maxBytes)
        text = buffer.subarray(0, read).toString("utf8")
        const firstNl = text.indexOf("\n")
        if (firstNl !== -1) text = text.slice(firstNl + 1)
      } finally {
        closeSync(fd)
      }
    }
  } catch {
    return []
  }
  return parseIssueEntries(text)
}
function rotateIfNeeded(file: string, maxBytes: number): void {
  let size: number
  try {
    size = statSync(file).size
  } catch {
    return
  }
  if (size <= maxBytes) return
  try {
    unlinkSync(`${file}.1`)
  } catch {
    // No previous generation to replace.
  }
  try {
    renameSync(file, `${file}.1`)
  } catch {
    // Rotation failed; the append still lands and the bounded reader keeps the tail.
  }
}
/** Append one issue entry, redacted and bounded. Never throws. */
export function recordIssue(file: string, input: IssueInput, options: IssueLogOptions = {}): void {
  try {
    const now = options.now ?? Date.now
    const maxBytes = options.maxBytes ?? ISSUE_LOG_MAX_BYTES
    const sessionID = input.sessionID !== undefined && isSessionId(input.sessionID) ? input.sessionID : undefined
    const entry: IssueEntry = {
      version: 1,
      at: input.at ?? new Date(now()).toISOString(),
      kind: input.kind,
      message: cleanMessage(input.message),
      ...(input.tool ? { tool: cleanLabel(input.tool) } : {}),
      ...(sessionID ? { sessionID } : {}),
    }
    mkdirSync(dirname(file), { recursive: true })
    rotateIfNeeded(file, maxBytes)
    appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8")
  } catch {
    // The issue log is advisory: a write failure must never break a tool call or log site.
  }
}
/** Record a failed tool call under the session's log file. Never throws. */
export function recordToolError(
  projectRoot: string,
  sessionID: string,
  tool: string,
  error: unknown,
  options: IssueLogOptions = {},
): void {
  recordIssue(issueLogPath(projectRoot, sessionID), {
    kind: "tool_error",
    tool,
    message: errorText(error),
    sessionID,
  }, options)
}
const positiveInt = (value: number | undefined, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
const sortKeyOf = (entry: IssueEntry): string => `${entry.kind}\u0000${entry.tool ?? ""}\u0000${entry.message}`
/** Group entries by kind/tool/message and render a bounded, newest-agnostic digest. */
export function formatIssueDigest(entries: readonly IssueEntry[], options: IssueDigestOptions = {}): string | undefined {
  if (entries.length === 0) return undefined
  const groups = new Map<string, { readonly key: string; readonly entry: IssueEntry; count: number }>()
  for (const entry of entries) {
    const key = sortKeyOf(entry)
    const seen = groups.get(key)
    if (seen) seen.count += 1
    else groups.set(key, { key, entry, count: 1 })
  }
  const sorted = [...groups.values()].sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const maxItems = positiveInt(options.maxItems, ISSUE_DIGEST_MAX_ITEMS)
  const maxChars = positiveInt(options.maxChars, ISSUE_DIGEST_MAX_CHARS)
  const lines = sorted.slice(0, maxItems).map(({ entry, count }) => {
    const label = entry.kind === "tool_error" ? `tool ${entry.tool ?? "unknown"}` : entry.kind
    return `- ${label} ×${count}: ${entry.message}`
  })
  const text = lines.join("\n")
  if (text.length <= maxChars) return text
  return `${text.slice(0, safeCutIndex(text, Math.max(1, maxChars - 1)))}…`
}
/** Read the session's and shared plugin entries into one bounded wake digest. */
export function readIssueDigest(projectRoot: string, sessionID: string, options: IssueDigestOptions = {}): string | undefined {
  const entries = [
    ...(isSessionId(sessionID) ? readJsonl(issueLogPath(projectRoot, sessionID), ISSUE_LOG_MAX_BYTES) : []),
    ...readJsonl(issueLogPath(projectRoot), ISSUE_LOG_MAX_BYTES),
  ]
  return formatIssueDigest(entries, options)
}
/** Delete a deleted session's issue log and its one history generation. Never throws. */
export function removeIssueLog(projectRoot: string, sessionID: string): void {
  if (!isSessionId(sessionID)) return
  const file = issueLogPath(projectRoot, sessionID)
  for (const target of [file, `${file}.1`]) {
    try {
      unlinkSync(target)
    } catch {
      // Absent or unremovable: nothing to clean.
    }
  }
}
/** Rotate the session's and plugin issue logs to their one `.1` generation after a delivered wake. */
export function consumeIssueLogs(projectRoot: string, sessionID: string): void {
  const files = new Set<string>([issueLogPath(projectRoot, sessionID)])
  if (isSessionId(sessionID)) files.add(issueLogPath(projectRoot))
  for (const file of files) {
    const consumed = `${file}.1`
    try {
      unlinkSync(consumed)
    } catch {
      // No previous consumed generation.
    }
    try {
      renameSync(file, consumed)
    } catch {
      // Absent or unrenameable: nothing to consume.
    }
  }
}
/**
 * Scalar fields worth carrying into the log line, in a fixed order so repeats group. The wake
 * digest renders `kind`/`message` only, so a warning whose meaning lives in its fields (`blocker`,
 * `slug`, `step`) would otherwise arrive as a bare repeated phrase: `blocker` names the blocking
 * signal, the rest cover the other per-line labels the plugin passes.
 */
const CARRIED_FIELDS = ["blocker", "slug", "step", "count", "status"] as const
/** Render a scalar field value for the log line; objects/arrays are skipped (they never group stably). */
const scalarText = (value: unknown): string =>
  typeof value === "string" ? collapse(value) : typeof value === "number" || typeof value === "boolean" ? String(value) : ""
/** ` (blocker=x, step=2)` suffix for the scalar fields a log line carries, or "" for none. */
const carriedFields = (extra: Record<string, unknown> | undefined): string => {
  const parts = extra === undefined ? [] : CARRIED_FIELDS.flatMap((key) => (scalarText(extra[key]) ? [`${key}=${scalarText(extra[key])}`] : []))
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`
}
/**
 * Wrap a logger so every warning and error line also lands in the project's issue log. The base
 * logger is always called first and the sink is best-effort, so a logging failure never escapes.
 */
export function withIssueRecorder(base: Logger, projectRoot: string | undefined, options: IssueLogOptions = {}): Logger {
  const root = typeof projectRoot === "string" ? projectRoot.trim() : ""
  if (!root) return base
  const record = (kind: "warning" | "error", message: string, extra?: Record<string, unknown>): void => {
    const sessionID = extra !== undefined && isSessionId(extra.sessionID) ? extra.sessionID : undefined
    const detail = extra?.error === undefined ? "" : errorText(extra.error)
    const head = detail && !message.includes(detail) ? `${message}: ${detail}` : message
    const text = `${head}${carriedFields(extra)}`
    recordIssue(issueLogPath(root, sessionID), { kind, message: text, ...(sessionID ? { sessionID } : {}) }, options)
  }
  return {
    info: (message, extra) => base.info(message, extra),
    warn: (message, extra) => {
      base.warn(message, extra)
      record("warning", message, extra)
    },
    error: (message, extra) => {
      base.error(message, extra)
      record("error", message, extra)
    },
    ...(base.debug ? { debug: (message: string, extra?: Record<string, unknown>) => base.debug?.(message, extra) } : {}),
  }
}
