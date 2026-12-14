/**
 * Cross-repo agent feedback: the file inbox a session in any project writes to, and the
 * bounded reader the goal-loop repo drains.
 *
 * A session running in project X cannot write into the goal-loop repository, and it must
 * not: the backlog there is reviewed input, not a live socket. So feedback about goal-loop
 * leaves the session as one JSONL record in a per-machine inbox, and the goal-loop repo's
 * own housekeeping (selfcleanup's `feedback` step) drains that inbox into its improvement
 * backlog. Everything is file-based and asynchronous: the reporter never waits for, or
 * depends on, the maintainer's checkout being present.
 *
 * Inbox: `${XDG_STATE_HOME:-~/.local/state}/goal-loop/feedback.jsonl`
 * (state, not config: runtime data, produced and consumed, never edited by hand). Each
 * line is one entry; the reader skips a malformed line with a counted reason and never
 * lets it block the valid lines around it.
 */
import { createHash } from "node:crypto"
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { pathPresence, provesAbsence } from "../../src/core/foundation/presence.ts"

/** One feedback record: the report plus enough provenance to triage it. */
export interface FeedbackEntry {
  /** ISO timestamp of the report. */
  readonly at: string
  /** The feedback text: what was confusing, broken or missing. */
  readonly text: string
  /** The command or path that caused the friction, when the reporter named one. */
  readonly command?: string
  /** The goal-loop version the reporter was running. */
  readonly version?: string
  /** The project the reporter was working in (absolute path). */
  readonly project?: string
  /** The session id, when the reporter had one. */
  readonly session?: string
}

/**
 * The inbox path for an environment. `$HOME` wins over the passwd entry (containers and
 * `sudo -H` set it), and a non-absolute XDG_STATE_HOME is ignored per the XDG spec rather
 * than resolved against the cwd.
 */
export function feedbackInboxPath(env: Readonly<Record<string, string | undefined>> = process.env, home?: string): string {
  const homeDir = home ?? (env.HOME?.trim() ? env.HOME : homedir())
  const stateHome = env.XDG_STATE_HOME
  const stateDir = stateHome && stateHome.startsWith("/") ? stateHome : join(homeDir, ".local", "state")
  return join(stateDir, "goal-loop", "feedback.jsonl")
}

/** One JSONL line for an entry, keys in a fixed order so inbox diffs stay readable. */
export function formatFeedbackEntry(entry: FeedbackEntry): string {
  const ordered: Record<string, string> = { at: entry.at, text: entry.text }
  if (entry.command !== undefined) ordered.command = entry.command
  if (entry.version !== undefined) ordered.version = entry.version
  if (entry.project !== undefined) ordered.project = entry.project
  if (entry.session !== undefined) ordered.session = entry.session
  return JSON.stringify(ordered)
}

/**
 * Append one entry to the inbox (creating its directory). Append-only by design: concurrent
 * reporters in different projects never contend for a lock, and one partial line can only
 * cost that one entry, which the reader reports.
 */
export function appendFeedbackEntry(entry: FeedbackEntry, path: string = feedbackInboxPath()): void {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${formatFeedbackEntry(entry)}\n`)
}

export interface FeedbackRead {
  /** Valid entries, oldest first. */
  readonly entries: readonly FeedbackEntry[]
  /** Lines the reader could not use, with the reason (counted, never dropped silently). */
  readonly skipped: readonly { readonly line: number; readonly reason: string }[]
}

const asString = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value : undefined)

/** One parsed line as an entry, or the reason it is not one. Only `at` and `text` are required. */
const entryOf = (value: unknown): FeedbackEntry | string => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "not a JSON object"
  const record = value as Record<string, unknown>
  const at = asString(record.at)
  const text = asString(record.text)
  if (at === undefined) return 'missing "at"'
  if (text === undefined) return 'missing "text"'
  const command = asString(record.command)
  const version = asString(record.version)
  const project = asString(record.project)
  const session = asString(record.session)
  return {
    at,
    text,
    ...(command === undefined ? {} : { command }),
    ...(version === undefined ? {} : { version }),
    ...(project === undefined ? {} : { project }),
    ...(session === undefined ? {} : { session }),
  }
}

/**
 * Read the inbox without writing: valid entries plus the skipped lines. A missing inbox is
 * an empty read, not an error; any other read failure throws (only ENOENT/ENOTDIR prove
 * absence).
 */
export function readFeedbackInbox(path: string): FeedbackRead {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    if (provesAbsence(error)) return { entries: [], skipped: [] }
    throw error
  }
  const entries: FeedbackEntry[] = []
  const skipped: { line: number; reason: string }[] = []
  text.split("\n").forEach((raw, index) => {
    if (raw.trim() === "") return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      skipped.push({ line: index + 1, reason: "invalid JSON" })
      return
    }
    const entry = entryOf(parsed)
    if (typeof entry === "string") skipped.push({ line: index + 1, reason: entry })
    else entries.push(entry)
  })
  return { entries, skipped }
}

/**
 * Move the whole inbox aside and return its read result. The caller files the entries, then
 * deletes the returned `consumed` file; a crash in between leaves the entries in that file,
 * and the next call returns them first instead of renaming a new inbox over them.
 *
 * The rename happens before the read: a report appended in between would otherwise move
 * into `consumed` without ever being in the read result. After the rename, new reports land
 * in a fresh inbox and are taken next time. Undefined when there is nothing to consume.
 */
export function takeFeedbackInbox(path: string): { readonly read: FeedbackRead; readonly consumed: string } | undefined {
  const consumed = `${path}.consumed`
  // A leftover from a crashed drain is the first thing to file. Only a proved-empty one is
  // cleared; unknown presence falls through to the read, which fails loudly rather than
  // letting the rename below replace whatever is there.
  if (pathPresence(consumed) !== "absent") {
    const read = readFeedbackInbox(consumed)
    if (read.entries.length > 0 || read.skipped.length > 0) return { read, consumed }
    rmSync(consumed, { force: true })
  }
  try {
    renameSync(path, consumed)
  } catch (error) {
    if (provesAbsence(error)) return undefined
    throw error
  }
  const read = readFeedbackInbox(consumed)
  if (read.entries.length === 0 && read.skipped.length === 0) {
    rmSync(consumed, { force: true })
    return undefined
  }
  return { read, consumed }
}

/** Keep the unusable lines beside the inbox for a human to inspect, instead of dropping them. */
export function parkSkippedFeedback(read: FeedbackRead, path: string): void {
  if (read.skipped.length === 0) return
  const lines = read.skipped.map((entry) => `line ${entry.line}: ${entry.reason}`)
  writeFileSync(`${path}.skipped`, `${lines.join("\n")}\n`)
}

/** Stable slug for an id/dedupe key (lowercase, trim, collapse separators). Same shape as the backlog's. */
const slugify = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

/** Longest id stem kept from the text; the full title still carries the rest. */
const ID_STEM_MAX = 60

/**
 * The backlog item one inbox entry becomes. The id derives from the text alone, so the
 * same report from two projects upserts one item instead of duplicating it; provenance
 * (project, version, command, time) rides in context instead of splitting the identity.
 * A short content hash follows the truncated stem: without it two different reports
 * sharing their first 60 slug characters (a long common prefix, or non-ASCII text that
 * slugs to nothing) would collapse into one item and the second would overwrite the first.
 */
export function feedbackItemOf(entry: FeedbackEntry): {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly priority: number
  readonly status: string
  readonly finding: string
  readonly improvement: string
  readonly dedupeKeys: readonly string[]
  readonly source: string
  readonly reporter: string
  readonly context: string
} {
  const stem = slugify(entry.text).slice(0, ID_STEM_MAX).replace(/-+$/, "") || "report"
  const idHash = createHash("sha256").update(entry.text).digest("hex").slice(0, 12)
  const id = `feedback-${stem}-${idHash}`
  const title = entry.text.replace(/\s+/g, " ").trim().slice(0, 100)
  const provenance = [
    `reported ${entry.at}`,
    entry.project === undefined ? "" : `from ${entry.project}`,
    entry.version === undefined ? "" : `goal-loop ${entry.version}`,
    entry.command === undefined ? "" : `command: ${entry.command}`,
  ].filter((part) => part !== "")
  return {
    id,
    title,
    category: "feedback",
    priority: 3,
    status: "open",
    finding: entry.text,
    improvement: entry.command === undefined ? "Triage this feedback and fix the underlying friction." : `Reproduce with: ${entry.command}`,
    dedupeKeys: [id],
    source: "agent",
    reporter: entry.project === undefined ? "feedback-inbox" : basename(entry.project),
    context: provenance.join("; "),
  }
}
