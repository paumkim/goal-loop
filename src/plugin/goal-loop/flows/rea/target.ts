/** Target-bound REA flow wording and metadata. The targetless singleton remains unchanged. */
import { measureRecap, recapWithinBounds } from "../../../../core/foundation/reset-recap.ts"
import { assertWellFormedUnicode, WorkFlowResolutionError } from "../../work-flow-error.ts"
import type { WorkFlow } from "../../work-flow.ts"
import type { WorkFlowReportHook } from "../../work-flow-report.ts"
import { reaFlow } from "./index.ts"

export interface ReaTargetFlow extends WorkFlow, WorkFlowReportHook {
  /** Canonical absolute target root resolved inside the session project. */
  readonly targetRoot: string
}

const BASE_RECAP = reaFlow.workRecap()
const BASE_LINES = BASE_RECAP.split("\n")
const BASE_RECAP_TAIL = BASE_LINES.slice(1).join("\n")
const TARGET_PREFIX = "STATE: work loop armed. REA read-only static analysis only. TARGET: "
const STATIC_INSPECT_COMMANDS = "inspect-go-binary, inspect-rust-binary, inspect-managed-artifact, inspect-managed-members, inspect-pe-resources, inspect-analysis-view, inspect-evidence-bundle"
const FULL_COMMANDS = `Static commands (goal-loop rea/external rea; each <cmd> <rel-path> --json): ${STATIC_INSPECT_COMMANDS}.`
const COMPACT_ALLOWED = "Enforced: read/grep/glob, project-relative (grep/glob explicit path); shell/bash only rea capabilities --json, rea providers --json, goal-loop rea, inspect below."
const COMPACT_COMMANDS = `Rea commands (goal-loop rea <rel-path> --json): ${STATIC_INSPECT_COMMANDS}.`
const COMPACT_BLOCK = "BLOCK: line-start `REA blocked: <reason>` if required."
const COMPACT_REPORT = "REPORT: otherwise line-start `REA exhausted: no static findings`."

function targetRecap(targetRoot: string): string {
  const full = [
    `${TARGET_PREFIX}${targetRoot}.`,
    BASE_LINES[1]!,
    FULL_COMMANDS,
    ...BASE_LINES.slice(3),
  ]
  const compact = [
    `STATE: work loop armed. TARGET: ${targetRoot}.`,
    COMPACT_ALLOWED,
    COMPACT_COMMANDS,
    BASE_LINES[3]!,
    BASE_LINES[4]!,
    COMPACT_BLOCK,
    COMPACT_REPORT,
    BASE_LINES[7]!,
  ]
  for (const lines of [full, compact]) {
    const recap = lines.join("\n")
    if (recapWithinBounds(measureRecap(recap))) return recap
  }
  throw new WorkFlowResolutionError(`Invalid reaTarget ${JSON.stringify(targetRoot)}: target path is too long for a full-policy REA recap`)
}

/** Return the target root carried by a target-bound flow, if it has one. */
export function reaTargetRoot(flow: WorkFlow | undefined): string | undefined {
  if (!flow) return undefined
  const targetRoot = (flow as Partial<ReaTargetFlow>).targetRoot
  return typeof targetRoot === "string" && targetRoot.trim().length > 0 ? targetRoot : undefined
}

/** Build a REA plug whose prompts and durable report identity belong to one canonical target. */
export function reaFlowForTarget(targetRoot: string): ReaTargetFlow {
  if (typeof targetRoot !== "string" || targetRoot.trim().length === 0) {
    throw new WorkFlowResolutionError("Invalid reaTarget: expected a non-empty relative path")
  }
  assertWellFormedUnicode(targetRoot)
  if (/[\x00-\x1F\x7F-\x9F]/.test(targetRoot)) throw new WorkFlowResolutionError("Invalid reaTarget: control characters are not allowed")
  const recap = targetRecap(targetRoot)
  const recapTail = recap.split("\n").slice(1).join("\n")
  const targetPrompt = (text: string): string => {
    const withRecap = text.includes(BASE_RECAP)
      ? text.split(BASE_RECAP).join(recap)
      : text.split(BASE_RECAP_TAIL).join(recapTail)
    return `${withRecap}\nREA target: ${targetRoot}. Analyze only this target; tool paths remain relative to the session project cwd. For capabilities/providers, set shell workdir to an in-target relative directory.`
  }
  const flow: ReaTargetFlow = {
    ...reaFlow,
    workRecap: () => recap,
    workStartText: (sessionID, options) => targetPrompt(reaFlow.workStartText(sessionID, options)),
    workWakeText: (sessionID, options) => targetPrompt(reaFlow.workWakeText(sessionID, options)),
    workRetryText: (sessionID, stepIndex, belt, handoffPending) => targetPrompt(reaFlow.workRetryText(sessionID, stepIndex, belt, handoffPending)),
    workRetryWakeText: (sessionID, options) => targetPrompt(reaFlow.workRetryWakeText(sessionID, options)),
    reportFlowKey: `rea:${encodeURIComponent(targetRoot)}`,
    targetRoot,
  }
  return flow
}
