/**
 * Agent-authored work intake: turn evidence into ordinary backlog lines.
 *
 * Nothing here runs a task or merges anything. It only produces checkbox lines that the existing
 * `prompter tick` already knows how to select, run and gate. A line carries a compact
 * `prompter-intake` marker with a stable key, so re-running an audit or a harvest cannot file the
 * same finding twice, and a severity so the selector can prefer P1 work over P3 work. The full
 * evidence stays where it came from (the ledger item id is the marker's `source`).
 *
 * The marker is deliberately a *second* comment beside `prompter:` status markers. Both are
 * stripped from the objective before a task is dispatched, so status rewrites cannot leak
 * bookkeeping into the goal condition.
 */
import { elideAtWordBoundary } from "../core/ui/format.ts"
import type { BacklogLine } from "./types.ts"

export type Severity = "P1" | "P2" | "P3" | "P4"

export interface IntakeCandidate {
  /** Stable identity across harvests; duplicates with the same key are suppressed. */
  readonly key: string
  /** One-line task with enough context to be actionable on its own. */
  readonly objective: string
  readonly severity: Severity
  /** Where the evidence lives, e.g. `docs/improvement-backlog.json#some-id`. */
  readonly source: string
}

export interface AppendResult {
  readonly text: string
  readonly added: readonly string[]
  readonly skipped: readonly string[]
}

const TOKEN = /^[A-Za-z0-9._:\/#-]+$/
const GLOBAL_INTAKE_MARKER = new RegExp("<!--\\s*prompter-intake:\\s*key=([^\\s]+)\\s+severity=(P[1-4])\\s+source=([^\\s]+)\\s*-->", "g")

/** Marker pattern, shared with backlog parsing and status rewrites. */
export const INTAKE_MARKER = /<!--\s*prompter-intake:\s*key=([^\s]+)\s+severity=(P[1-4])\s+source=([^\s]+)\s*-->/

export const rankSeverity = (severity: Severity | undefined): number =>
  severity === "P1" ? 0 : severity === "P2" ? 1 : severity === "P3" ? 2 : severity === "P4" ? 4 : 3

/** Sort order for eligible lines: lower first, with file order as the tie-break. */
export const severityRank = (line: BacklogLine): number => rankSeverity(line.intake?.severity)

/** Collapse whitespace and refuse text that could break out of the marker comment. */
const oneLine = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const text = value.replace(/\s+/g, " ").trim()
  if (!text || text.includes("-->") || text.includes("<!--")) return undefined
  return text
}

/** Validate one candidate; undefined means unusable, and callers skip it rather than guessing. */
export const normaliseCandidate = (raw: unknown): IntakeCandidate | undefined => {
  if (!raw || typeof raw !== "object") return undefined
  const row = raw as Record<string, unknown>
  const key = oneLine(row.key)
  const objective = oneLine(row.objective)
  const source = oneLine(row.source)
  const severity = row.severity === "P1" || row.severity === "P2" || row.severity === "P3" || row.severity === "P4" ? row.severity : undefined
  if (!key || !objective || !source || !severity) return undefined
  if (!TOKEN.test(key) || !TOKEN.test(source)) return undefined
  return { key, objective, severity, source }
}

/** Render one agent-authored checkbox line. */
export const renderIntakeLine = (candidate: IntakeCandidate): string =>
  `- [ ] ${candidate.objective} <!-- prompter-intake: key=${candidate.key} severity=${candidate.severity} source=${candidate.source} -->`

/** Every intake key already in the backlog, checked or marked included. */
export const existingKeys = (text: string): ReadonlySet<string> => {
  const keys = new Set<string>()
  for (const match of text.matchAll(GLOBAL_INTAKE_MARKER)) {
    if (match[1]) keys.add(match[1])
  }
  return keys
}

/**
 * Append candidates that are not already filed. The returned text is unchanged when every
 * candidate is a duplicate, so a caller can skip the write entirely.
 */
export const appendCandidates = (text: string, candidates: readonly IntakeCandidate[]): AppendResult => {
  const seen = new Set(existingKeys(text))
  const added: string[] = []
  const skipped: string[] = []
  const rendered: string[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.key)) { skipped.push(candidate.key); continue }
    seen.add(candidate.key)
    added.push(candidate.key)
    rendered.push(renderIntakeLine(candidate))
  }
  const separator = text.length === 0 || text.endsWith("\n") ? "" : "\n"
  const suffix = rendered.length === 0 ? "" : `${separator}${rendered.join("\n")}\n`
  return { text: `${text}${suffix}`, added, skipped }
}

/**
 * Convert open items in `docs/improvement-backlog.json` into candidates. The ledger's numeric
 * priority maps to P1/P2/P3; its finding and proposed improvement become the objective so the
 * task is actionable without opening the ledger, while `source` still points to the full evidence.
 */
export const harvestLedger = (json: string): IntakeCandidate[] => {
  let parsed: unknown
  try { parsed = JSON.parse(json) } catch (error) {
    throw new Error(`invalid improvement ledger JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!parsed || typeof parsed !== "object") throw new Error("improvement ledger is not an object")
  const items = (parsed as Record<string, unknown>).items
  if (!Array.isArray(items)) throw new Error("improvement ledger has no items array")
  const out: IntakeCandidate[] = []
  const seen = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== "object") continue
    const row = item as Record<string, unknown>
    if (row.status !== "open") continue
    const id = typeof row.id === "string" ? row.id : ""
    const title = oneLine(row.title)
    if (!id || !title) continue
    const key = `ledger:${id}`
    if (seen.has(key)) continue
    seen.add(key)
    const detail = elideAtWordBoundary([oneLine(row.finding), oneLine(row.improvement)].filter(Boolean).join(" "), 360)
    const objective = detail ? `${title} — ${detail}` : title
    const priority = row.priority
    const severity: Severity = priority === 1 ? "P1" : priority === 2 ? "P2" : priority === 3 ? "P3" : "P4"
    const candidate = normaliseCandidate({ key, objective, severity, source: `docs/improvement-backlog.json#${id}` })
    if (candidate) out.push(candidate)
  }
  // JS sort is stable: equal severities keep ledger order, so repeated `--limit` runs page through
  // the ledger in a predictable order.
  return out.sort((a, b) => rankSeverity(a.severity) - rankSeverity(b.severity))
}
