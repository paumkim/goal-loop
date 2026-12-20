/**
 * Standing approvals: the actions the user already granted, persisted as a capped list so a
 * fresh session (or a compacted one) never re-asks the same question.
 *
 * The list is deliberately tiny. It is injected into model context on every worker request,
 * so the cap is the feature: a few lines, never a growing ledger. A grant is a decision by the
 * person at this checkout, not repository policy, so the file is local (gitignored) like the
 * coordinator's state; the context hook reads it from the main checkout, so every linked
 * worktree shares the one list without committing it.
 *
 * Format: markdown, one `- ` line per approval. Headings, prose and blank lines are ignored;
 * a line longer than the per-entry cap is ignored too (a truncated permission could invert
 * its meaning, so an unreadable grant is not a grant).
 */
import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { provesAbsence } from "./presence.ts"
import { workspaceContainmentError } from "./workspace-containment.ts"

/** Repo-relative location of the approvals file (scaffolded by the maintenance scaffold). */
export const STANDING_APPROVALS_REL = ".goal-loop/approvals.md"

/** Entries kept: enough for the real workflow, small enough to ride every request. */
export const STANDING_APPROVAL_MAX_ENTRIES = 8

/** Per-entry cap; over-long lines are refused on write and ignored on read. */
export const STANDING_APPROVAL_MAX_CHARS = 120

export const STANDING_APPROVALS_HEADING = "# Standing approvals"

export const STANDING_APPROVALS_GUIDE = "Already-granted actions; do them without asking again. One per line."

/** Scaffold template: the heading plus the format guide, no entries yet. */
export const STANDING_APPROVALS_TEMPLATE = `${STANDING_APPROVALS_HEADING}\n\n${STANDING_APPROVALS_GUIDE}\n`

/** What a write attempt did; `entries` is the file's list after the attempt either way. */
export interface StandingApprovalChange {
  readonly status: "added" | "duplicate" | "full" | "too-long" | "empty" | "removed" | "missing" | "refused"
  readonly entries: readonly string[]
}

/** One approval line normalized to a single spaced string, or undefined for a non-entry line. */
function entryText(line: string): string | undefined {
  const match = /^\s*[-*]\s+(.+)$/.exec(line)
  const text = match?.[1]?.replace(/\s+/g, " ").trim()
  if (!text || text.startsWith("#")) return undefined
  return text.length <= STANDING_APPROVAL_MAX_CHARS ? text : undefined
}

/**
 * Parse approvals out of the file text: bullet lines only, whitespace collapsed, duplicates
 * dropped case-insensitively (the first spelling wins), capped by count.
 */
export function parseStandingApprovals(text: string): string[] {
  const entries: string[] = []
  const seen = new Set<string>()
  for (const line of text.split("\n")) {
    const entry = entryText(line)
    if (entry === undefined) continue
    const key = entry.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    entries.push(entry)
    if (entries.length === STANDING_APPROVAL_MAX_ENTRIES) break
  }
  return entries
}

/** Render the file: heading, guide, then one bullet per entry (capped). */
export function renderStandingApprovals(entries: readonly string[]): string {
  const lines = entries
    .slice(0, STANDING_APPROVAL_MAX_ENTRIES)
    .map((entry) => `- ${entry.replace(/\s+/g, " ").trim()}`)
  return `${STANDING_APPROVALS_TEMPLATE}${lines.length > 0 ? `\n${lines.join("\n")}\n` : ""}`
}

/** The local approvals path, or undefined when a symlink or escape makes it untrusted. */
function standingApprovalsPath(projectRoot: string): string | undefined {
  const directory = join(projectRoot, ".goal-loop")
  const path = join(projectRoot, STANDING_APPROVALS_REL)
  try {
    // A link is not a person's local grant, even when its target happens to stay in-root.
    if (lstatSync(directory).isSymbolicLink() || lstatSync(path).isSymbolicLink()) return undefined
  } catch (error) {
    if (!provesAbsence(error)) return undefined
  }
  return workspaceContainmentError(projectRoot, [path]) === undefined ? path : undefined
}

/**
 * Read the approvals for a project root. Best effort and fail closed: a missing, unreadable or
 * symlinked file grants nothing, and no error escapes into a request path.
 */
export function readStandingApprovals(projectRoot: string): string[] {
  const path = standingApprovalsPath(projectRoot)
  if (path === undefined) return []
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return []
  }
  return parseStandingApprovals(text)
}

/**
 * Append one approval. Refuses an empty, over-long, duplicate or full list instead of
 * silently dropping the grant; the caller reports the status and the unchanged entries.
 */
export function addStandingApproval(projectRoot: string, approval: string): StandingApprovalChange {
  const path = standingApprovalsPath(projectRoot)
  if (path === undefined) return { status: "refused", entries: [] }
  const entries = readStandingApprovals(projectRoot)
  const text = approval.replace(/\s+/g, " ").trim()
  if (text.length === 0) return { status: "empty", entries }
  if (text.length > STANDING_APPROVAL_MAX_CHARS) return { status: "too-long", entries }
  if (entries.some((entry) => entry.toLowerCase() === text.toLowerCase())) return { status: "duplicate", entries }
  if (entries.length >= STANDING_APPROVAL_MAX_ENTRIES) return { status: "full", entries }
  const next = [...entries, text]
  writeFileSync(path, renderStandingApprovals(next), "utf8")
  return { status: "added", entries: next }
}

/** Remove every approval matching `approval` case-insensitively. */
export function removeStandingApproval(projectRoot: string, approval: string): StandingApprovalChange {
  const path = standingApprovalsPath(projectRoot)
  if (path === undefined) return { status: "refused", entries: [] }
  const entries = readStandingApprovals(projectRoot)
  if (entries.length === 0) return { status: "missing", entries }
  const key = approval.replace(/\s+/g, " ").trim().toLowerCase()
  const next = entries.filter((entry) => entry.toLowerCase() !== key)
  if (next.length === entries.length) return { status: "missing", entries }
  writeFileSync(path, renderStandingApprovals(next), "utf8")
  return { status: "removed", entries: next }
}
