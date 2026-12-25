import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { coordinatorRoot, findRepository } from "../core/coordinator/git.ts"
import { isArray, isRecord } from "../core/foundation/record.ts"
import { provesAbsence } from "../core/foundation/presence.ts"
import { workspaceContainmentError } from "../core/foundation/workspace-containment.ts"
import { protectedRootBlocked } from "../core/foundation/protected-root.ts"

export const RESEARCH_FINDING_PREFIX = "RESEARCH_FINDING: "
export const RESEARCH_REPORT_MAX_CHARS = 8000

/** The only marker-less research-first response allowed to finish without a backlog write. */
export function isNoResearchFindingReport(report: string): boolean {
  return report.split(/\r?\n/).some((line) => line.trim() === "No research finding.")
}

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const FINDING_FIELDS = new Set(["id", "title", "finding", "improvement", "evidence", "dedupeKeys", "related"])
const LEDGER_DESCRIPTION =
  "Live improvement backlog. Items may be added by automation or edited by hand; the frozen historical ledger is specs/archive/improvement-backlog.json."

interface ResearchFinding {
  readonly id: string
  readonly title: string
  readonly finding: string
  readonly improvement: string
  readonly evidence: readonly string[]
  readonly dedupeKeys: readonly string[]
  readonly related: readonly string[]
}

type LedgerItem = Record<string, unknown>
interface Ledger extends Record<string, unknown> {
  items: LedgerItem[]
}

/** Parse the single machine-readable finding without treating other report prose as input. */
function parseFinding(report: string): ResearchFinding {
  if (report.length > RESEARCH_REPORT_MAX_CHARS) throw new Error("research report is too large")
  const markers = report.split(/\r?\n/).filter((line) => line.startsWith(RESEARCH_FINDING_PREFIX))
  if (markers.length !== 1) throw new Error("report must contain exactly one research finding marker")
  const raw: unknown = JSON.parse(markers[0]!.slice(RESEARCH_FINDING_PREFIX.length))
  if (!isRecord(raw)) throw new Error("research finding must be a JSON object")
  const unknownField = Object.keys(raw).find((field) => !FINDING_FIELDS.has(field))
  if (unknownField !== undefined) throw new Error(`research finding has unknown field: "${unknownField}"`)

  const rawId = requiredString(raw.id, "id", 80)
  const id = slugify(rawId)
  if (!ID_PATTERN.test(id)) throw new Error("research finding id must be a slug")
  const title = requiredString(raw.title, "title", 160)
  const finding = requiredString(raw.finding, "finding", 2000)
  const improvement = requiredString(raw.improvement, "improvement", 2000)
  // A bare-string evidence is one fact, not a format failure: file it as a one-item array.
  const evidence = stringArray(typeof raw.evidence === "string" ? [raw.evidence] : raw.evidence, "evidence", 1, 500)
  const dedupeKeys = raw.dedupeKeys === undefined ? [id] : stringArray(raw.dedupeKeys, "dedupeKeys", 0, 120)
  const related = raw.related === undefined ? [] : stringArray(raw.related, "related", 0, 120)
  return { id, title, finding, improvement, evidence, dedupeKeys, related }
}

function requiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > maxLength) {
    throw new Error(`research finding ${field} must be a non-empty string of at most ${maxLength} characters`)
  }
  return value
}

function stringArray(value: unknown, field: string, minItems: number, maxLength: number): string[] {
  if (!isArray(value) || value.length < minItems || value.length > 20) {
    throw new Error(`research finding ${field} must contain ${minItems}-20 strings`)
  }
  const entries: string[] = []
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "" || entry.length > maxLength) {
      throw new Error(`research finding ${field} entries must be non-empty strings of at most ${maxLength} characters`)
    }
    entries.push(entry)
  }
  return entries
}

/** Match the harvester's normalization so ids and dedupe keys compare consistently. */
function slugify(text: string): string {
  return text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
}

function itemKeys(item: LedgerItem): string[] {
  const keys: string[] = []
  if (typeof item.id === "string") keys.push(slugify(item.id))
  if (isArray(item.dedupeKeys)) {
    for (const key of item.dedupeKeys) if (typeof key === "string") keys.push(slugify(key))
  }
  // Punctuation-only legacy keys normalize to empty and must not become shared identities.
  return keys.filter((key) => key !== "")
}

function emptyLedger(): Ledger {
  return { version: 1, updatedAt: new Date().toISOString(), description: LEDGER_DESCRIPTION, items: [] }
}

/** A corrupt ledger is an error, never an invitation to replace it with an empty one. */
function loadLedger(path: string): Ledger {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    if (provesAbsence(error)) return emptyLedger()
    throw error
  }
  const parsed: unknown = JSON.parse(text)
  if (!isRecord(parsed) || !isArray(parsed.items)) {
    throw new Error(`invalid research backlog at ${path}: expected an object with an items array`)
  }
  const items: LedgerItem[] = []
  for (const item of parsed.items) {
    if (!isRecord(item) || typeof item.id !== "string" || typeof item.status !== "string") {
      throw new Error(`invalid research backlog at ${path}: every item needs string id and status`)
    }
    if ("dedupeKeys" in item && item.dedupeKeys !== undefined) {
      if (!isArray(item.dedupeKeys) || item.dedupeKeys.some((key) => typeof key !== "string")) {
        throw new Error(`invalid research backlog at ${path}: every item dedupeKeys must be an array of strings`)
      }
    }
    items.push(item)
  }
  return { ...parsed, items }
}

function researchItem(finding: ResearchFinding): LedgerItem {
  return {
    id: finding.id,
    title: finding.title,
    category: "research",
    priority: 3,
    impact: "medium",
    risk: "low",
    status: "open",
    finding: finding.finding,
    improvement: finding.improvement,
    evidence: finding.evidence,
    dedupeKeys: finding.dedupeKeys,
    related: finding.related,
    source: "research",
    reporter: "research-only",
  }
}

function saveLedger(path: string, tempPath: string, ledger: Ledger): void {
  mkdirSync(dirname(path), { recursive: true })
  const stamped = { ...ledger, updatedAt: new Date().toISOString() }
  writeFileSync(tempPath, `${JSON.stringify(stamped, null, 2)}\n`)
  renameSync(tempPath, path)
}

/**
 * The checkout that owns coordination state: in a linked worktree the backlog is a copy that
 * dies with the worktree, so writes resolve to the main checkout first. Outside a repository
 * (or when the probe finds none) the given root is already the only checkout.
 */
function backlogRoot(projectRoot: string): string {
  const repository = findRepository(projectRoot)
  return repository === undefined ? resolve(projectRoot) : coordinatorRoot(repository)
}

/** File one terminal research finding, preserving done items and refusing unsafe ledger paths. */
export function fileResearchFinding(projectRoot: string, report: string): { action: "added" | "updated" | "skipped"; id: string } {
  const finding = parseFinding(report)
  const root = backlogRoot(projectRoot)
  const protectedReason = protectedRootBlocked(root)
  if (protectedReason !== undefined) throw new Error(`unsafe research backlog path: protected root (${protectedReason})`)
  const backlogPath = join(root, "docs", "improvement-backlog.json")
  const tempPath = `${backlogPath}.tmp`
  const containmentError = workspaceContainmentError(root, [backlogPath, tempPath])
  if (containmentError !== undefined) throw new Error(`unsafe research backlog path: ${containmentError}`)

  const ledger = loadLedger(backlogPath)
  const item = researchItem(finding)
  const incomingKeys = new Set(itemKeys(item))
  const matches = ledger.items
    .map((existing, index) => ({ existing, index }))
    .filter(({ existing }) => itemKeys(existing).some((key) => incomingKeys.has(key)))
  if (matches.length === 0) {
    ledger.items.push(item)
    saveLedger(backlogPath, tempPath, ledger)
    return { action: "added", id: finding.id }
  }

  const done = matches.find(({ existing }) => existing.status === "done")
  if (done) return { action: "skipped", id: done.existing.id as string }
  if (matches.length !== 1) return { action: "skipped", id: matches[0]!.existing.id as string }
  const { existing, index } = matches[0]!
  if (existing.status !== "open") return { action: "skipped", id: existing.id as string }
  ledger.items[index] = item
  saveLedger(backlogPath, tempPath, ledger)
  return { action: "updated", id: finding.id }
}
