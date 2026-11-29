import { INTAKE_MARKER, severityRank } from "./intake.ts"
import { ACTIVE_TASK_STATUSES, type BacklogLine, type IntakeProvenance, type TaskMarker, type TaskState } from "./types.ts"
import { shortId } from "./util.ts"

const CHECKBOX = /^(\s*)([-*+]\s+\[)([ xX])(\]\s*)(.*)$/
const MARKER = /<!--\s*prompter:\s*([a-z_]+)(?:\s+id=([0-9a-zA-Z]+))?\s*-->/

/** Parse a backlog into checkbox lines. Non-checkbox lines are ignored. */
export const parseBacklog = (text: string): BacklogLine[] => {
  const lines = text.split(/\r?\n/)
  const out: BacklogLine[] = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? ""
    const match = CHECKBOX.exec(raw)
    if (!match) continue
    const indent = match[1] ?? ""
    const checked = (match[3] ?? " ").toLowerCase() === "x"
    const body = match[5] ?? ""
    const markerMatch = MARKER.exec(body)
    const intakeMatch = INTAKE_MARKER.exec(body)
    const objective = body.replace(MARKER, "").replace(INTAKE_MARKER, "").trim()
    if (!objective) continue
    const marker: TaskMarker | undefined = markerMatch
      ? { status: markerMatch[1] ?? "unknown", id: markerMatch[2] ?? "" }
      : undefined
    const intake: IntakeProvenance | undefined = intakeMatch
      ? { key: intakeMatch[1] ?? "", severity: intakeMatch[2] as IntakeProvenance["severity"], source: intakeMatch[3] ?? "" }
      : undefined
    const id = marker?.id || shortId(objective)
    out.push({ index: i, raw, indent, checked, objective, id, ...(marker ? { marker } : {}), ...(intake ? { intake } : {}) })
  }
  return out
}

/**
 * Highest-priority eligible unchecked line, with file order as the tie-break. Agent-authored lines carry
 * a severity so evidence-ranked work wins over the hand-written "do this someday" backlog. Removing a
 * marker is the documented retry signal, so a *terminal* journal record (failed/rejected/interrupted/merged)
 * must not disqualify a line whose marker was removed — otherwise a failed or rejected task could never be
 * retried. Only live states still block selection (they cannot have a stale absence of a marker).
 */
export const selectNextTask = (lines: readonly BacklogLine[], states: ReadonlyMap<string, TaskState>): BacklogLine | undefined => {
  let best: BacklogLine | undefined
  for (const line of lines) {
    if (line.checked || line.marker || ACTIVE_TASK_STATUSES.has(states.get(line.id)?.status ?? "")) continue
    if (!best || severityRank(line) < severityRank(best)) best = line
  }
  return best
}

/** Render one line with an updated marker (and checkbox for terminal-done states). */
const renderLine = (line: BacklogLine, status: string, id: string, done: boolean): string => {
  const match = CHECKBOX.exec(line.raw)
  if (!match) return line.raw
  const indent = match[1] ?? ""
  const open = match[2] ?? "- ["
  const close = match[4] ?? "] "
  const rawBody = match[5] ?? ""
  const intakeMatch = INTAKE_MARKER.exec(rawBody)
  const body = rawBody.replace(MARKER, "").replace(INTAKE_MARKER, "").trim()
  const intakeSuffix = intakeMatch ? ` ${intakeMatch[0]}` : ""
  const check = done ? "x" : " "
  return `${indent}${open}${check}${close}${body}${intakeSuffix} <!-- prompter: ${status} id=${id} -->`
}

/** Replace a single line's text in the full backlog. */
export const writeLineStatus = (text: string, line: BacklogLine, status: string, id: string, done: boolean): string => {
  const lines = text.split(/\r?\n/)
  if (line.index < 0 || line.index >= lines.length) return text
  lines[line.index] = renderLine(line, status, id, done)
  return lines.join("\n")
}

/** Human-readable summary used by `prompter status`. */
export const summarizeBacklog = (lines: readonly BacklogLine[], states: ReadonlyMap<string, TaskState>): string => {
  const rows = lines.map((line) => {
    const state = states.get(line.id)
    const status = line.checked ? "done" : (state?.status ?? line.marker?.status ?? "todo")
    return `- [${status}] ${line.id}  ${line.objective}`
  })
  return rows.length > 0 ? rows.join("\n") : "(no tasks in backlog)"
}
