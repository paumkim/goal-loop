/**
 * Automatic session-report feed.
 *
 * The event pump captures each session's newest text-bearing assistant reply at a terminal event and stores it
 * in plugin storage, so a parent orchestrating parallel workers can read their reports without asking each
 * worker to send a message. One report per session: a newer capture replaces the previous one.
 */
import { isArray, isRecord } from "../core/foundation/record.ts"
import { safeCutIndex, safeStartIndex } from "../core/foundation/text-boundary.ts"
import { stripSponsoredBlock } from "../core/parse/sponsored-block.ts"
import { containsSponsoredPayload, stripSponsoredPayload } from "../core/parse/sponsored-payload.ts"
import { advanceScanCursor, type StoragePort } from "./ports.ts"

export const SESSION_REPORT_PREFIX = "goal/session-report/v1/"

/** A captured report is bounded here, before it ever reaches storage or a tool result. */
export const SESSION_REPORT_MAX_CHARS = 1200
/** The digest shown by default keeps one line per session short enough for a bounded tool result. */
export const SESSION_REPORT_DIGEST_CHARS = 240

interface SessionReport {
  readonly sessionID: string
  readonly at: number
  readonly text: string
}

/** Keep the head and the tail of a long report; the cut marker is inside the budget so the result stays bounded. */
function boundedHeadTail(text: string, max: number): string {
  const cap = Math.max(1, Math.floor(max))
  if (text.length <= cap) return text
  const marker = `… [${text.length - cap} chars cut] …`
  const room = cap - marker.length - 2
  if (room <= 0) return marker.slice(0, cap)
  const front = Math.ceil(room / 2)
  const back = room - front
  const tailStart = safeStartIndex(text, text.length - back)
  return `${text.slice(0, safeCutIndex(text, front))}\n${marker}\n${back > 0 && tailStart < text.length ? text.slice(tailStart) : ""}`
}

const textOf = (part: unknown) =>
  isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""

/**
 * The newest assistant message with actual text wins; a later tool-only message is not a report.
 * Only the newest turn counts: a user or synthetic message opens a turn, so when the scan reaches
 * one without finding text, the turn ended without a report instead of restarting an older turn's
 * text. A stalled turn would otherwise re-capture the previous turn's summary and read as done.
 */
export function extractSessionReportText(messages: readonly unknown[], maxChars = SESSION_REPORT_MAX_CHARS): string | undefined {
  if (!isArray(messages)) return undefined
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!isRecord(message)) continue
    const type = message.type
    if (type === "user" || type === "synthetic") return undefined
    if (type !== "assistant") continue
    const content = message.content
    if (!isArray(content)) continue
    const parts = content.map(textOf).filter((part) => part.trim() !== "")
    if (parts.length === 0) continue
    // A provider-injected sponsored block is not the session's report; stripping it here keeps
    // ads out of parent digests and the watcher. A sponsor-only turn has no report to capture.
    const stripped = stripSponsoredPayload(stripSponsoredBlock(parts.join("\n"))).trim()
    if (!stripped) return undefined
    return boundedHeadTail(stripped, maxChars)
  }
  return undefined
}

function isSessionReport(value: unknown): value is SessionReport {
  if (!isRecord(value)) return false
  const report = value as Partial<SessionReport>
  return (
    typeof report.sessionID === "string" && report.sessionID !== "" &&
    typeof report.at === "number" && Number.isFinite(report.at) &&
    typeof report.text === "string"
  )
}

// Equal stamps tiebreak by code-unit order, not localeCompare: ICU collation is locale-dependent
// (case, punctuation and accents rank differently per locale), so the same stored reports could
// order — and prune at the cap — differently on different machines.
const byNewest = (a: SessionReport, b: SessionReport) =>
  b.at - a.at || (a.sessionID < b.sessionID ? -1 : a.sessionID > b.sessionID ? 1 : 0)

interface StoredReport {
  readonly key: string
  readonly value: SessionReport
}

/**
 * The one paginated scan of the report family: the host paginates `scan`, so both the cap and the
 * reader must follow the cursor to the end. Keeping the prefix, page size and order here means the
 * two consumers can never disagree about which reports exist.
 */
async function* scanSessionReports(storage: StoragePort, reportInvalid?: (invalidKeys: readonly string[]) => void): AsyncGenerator<StoredReport> {
  let after: string | undefined
  const seenCursors = new Set<string>()
  const invalidKeys: string[] = []
  do {
    const page = await storage.scan({ prefix: SESSION_REPORT_PREFIX, limit: 200, ...(after ? { after } : {}) })
    for (const entry of page.entries) {
      if (!entry.key.startsWith(SESSION_REPORT_PREFIX)) continue
      if (isSessionReport(entry.value)) yield { key: entry.key, value: entry.value }
      else invalidKeys.push(entry.key)
    }
    after = advanceScanCursor(after, page.next, seenCursors)
  } while (after)
  // Shape-invalid entries are still dropped (they can never render), but a corrupt report must
  // leave a trace instead of vanishing from the digest and escaping the cap forever.
  if (invalidKeys.length > 0) {
    try {
      reportInvalid?.(invalidKeys)
    } catch {
      // A throwing error hook must not break the scan.
    }
  }
}

/** Build the once-per-scan invalid-shape report shared by the reader and the writer. */
const invalidShapeReporter = (onError?: (error: unknown) => void): ((invalidKeys: readonly string[]) => void) | undefined =>
  onError === undefined
    ? undefined
    : (invalidKeys) => onError(new Error(`session reports have invalid shape: ${invalidKeys.length} shape-invalid entr${invalidKeys.length === 1 ? "y" : "ies"} dropped (${invalidKeys.join(", ")})`))

/** Write one session's report and prune the oldest entries past `maxReports`. */
export async function saveSessionReport(storage: StoragePort, report: SessionReport, maxReports = 60, onError?: (error: unknown) => void): Promise<void> {
  // Report text is model output. Strip any provider ad payload, and refuse the write outright
  // when a tracked link survives the strip: a persisted ad is re-read on every later turn.
  const text = stripSponsoredPayload(stripSponsoredBlock(report.text))
  if (containsSponsoredPayload(text) || (text.trim() === "" && report.text.trim() !== "")) {
    onError?.(new Error(`sponsored payload: session report for ${report.sessionID} refused`))
    return
  }
  await storage.set(`${SESSION_REPORT_PREFIX}${report.sessionID}`, { ...report, text })
  // Reading only the first page made the cap look satisfied while reports on later pages survived
  // forever — a long-running parent accumulating parallel workers kept every report past page one.
  // The shared scan follows the cursor so the cap applies to the whole family.
  const stored: StoredReport[] = []
  for await (const entry of scanSessionReports(storage, invalidShapeReporter(onError))) stored.push(entry)
  stored.sort((a, b) => byNewest(a.value, b.value))
  for (const entry of stored.slice(Math.max(0, Math.floor(maxReports)))) await storage.remove(entry.key)
}

/** All valid stored reports, newest first. */
export async function loadSessionReports(storage: StoragePort, onError?: (error: unknown) => void): Promise<readonly SessionReport[]> {
  // Same pagination as the writer: a single page would hide reports from a parent orchestrating many
  // parallel workers, so the reader follows the same shared scan to the end before sorting.
  const found: SessionReport[] = []
  for await (const entry of scanSessionReports(storage, invalidShapeReporter(onError))) found.push(entry.value)
  return found.sort(byNewest)
}

/** One bounded line per report, for injection into a parent's tool result. */
export function renderSessionReports(reports: readonly SessionReport[], max = 8, perReport = SESSION_REPORT_DIGEST_CHARS): string {
  return reports.slice(0, Math.max(0, Math.floor(max)))
    .map((report) => `- ${report.sessionID}: ${boundedHeadTail(report.text.replace(/\s+/g, " ").trim(), perReport)}`)
    .join("\n")
}
