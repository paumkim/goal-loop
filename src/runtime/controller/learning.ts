// Learning-journal writes: the durable evidence trail the evaluator reads back into its next turn.
// Extracted from the controller so file resolution, the single clock read and the swallowed-warn
// failure mode live in one place, decoupled from the state machine by a narrow host interface.
import { errorMessage } from "../../core/errors/index.ts"
import { isAbsolute, join } from "node:path"
import {
  appendLearningEntry,
  buildGoalArmedLearningEntry,
  buildGoalTerminalLearningEntry,
  buildSessionOutcomeLearningEntry,
  buildTurnVerdictLearningEntry,
  readLearningEntriesTail,
  type LearningEntry,
} from "../../core/telemetry/learning-log.ts"
import { formatLearningsForPrompt } from "../../core/telemetry/outcome-telemetry.ts"
import { resolveProjectRoot } from "../../core/coordinator/git.ts"
import { isWindowsDrivePathOnPosix } from "../../core/coordinator/wire.ts"
import { protectedRootBlocked } from "../../core/foundation/protected-root.ts"
import type { GoalRecord, VerdictEntry } from "../../core/foundation/types.ts"
import type { ControllerDeps } from "./state.ts"

/**
 * The subset of `GoalController` the learning-journal helpers reach back into. Passed explicitly so the
 * writers can live as free functions instead of methods on the god class.
 */
export interface LearningHost {
  readonly deps: ControllerDeps
  /** The directory the host last reported for `sessionID`, falling back to the goal record then the setup directory. */
  directoryFor(sessionID: string): string
}

/** Resolve the goal journal file for a directory, or undefined when learning is disabled/unresolvable. */
export function learningLogFile(host: LearningHost, directory: string | undefined): string | undefined {
  const learning = host.deps.config.learning
  if (!learning?.enabled) return undefined
  const base = directory ?? host.deps.directory
  const raw = typeof learning.path === "string" ? learning.path.trim() : ""
  const path = raw || learning.path
  if (isAbsolute(path)) return path
  if (!base) return undefined
  // Avoid creating literal "C:" directories on POSIX when tests pass Windows-style fixture paths.
  if (isWindowsDrivePathOnPosix(base)) return undefined
  // Anchor the journal at the repository root so a goal armed from a subfolder never leaves a
  // .goal-loop/ in that subfolder. Outside a repo, resolveProjectRoot returns `base` unchanged.
  const root = resolveProjectRoot(base)
  // A protected root (filesystem root, home, home's ancestors) is not a project: no journal
  // there. The startup scaffold already notes the skip; dropping the entry is the write half.
  if (protectedRootBlocked(root)) return undefined
  return join(root, path)
}

/**
 * One learning-log write: resolve the log file, build the entry (or entries) for this record, and append.
 * Shared by the four writers so file resolution, the single clock read and the swallowed-warn failure mode
 * live in one place. The build thunk receives the same `now`, so an entry pair (goal terminal + session
 * outcome) still shares one timestamp.
 */
export function appendLearning(
  host: LearningHost,
  record: GoalRecord,
  label: string,
  context: { iteration?: number; turn?: number },
  build: (now: number) => LearningEntry[],
): void {
  if (host.deps.probe) return // probe instances are read-only end to end, journal included
  try {
    const file = learningLogFile(host, host.directoryFor(record.sessionID))
    if (!file) return
    const now = host.deps.clock.now()
    build(now).forEach((entry) => appendLearningEntry(file, entry))
  } catch (error) {
    host.deps.log.warn(`learning log (${label}) write failed`, { sessionID: record.sessionID, ...context, error: errorMessage(error) })
  }
}

export function writeLearningGoalTerminal(host: LearningHost, record: GoalRecord): void {
  appendLearning(host, record, "goal terminal/session outcome", {}, (now) => [
    buildGoalTerminalLearningEntry(record, now),
    buildSessionOutcomeLearningEntry(record, now),
  ])
}

export function writeLearningTurnVerdict(host: LearningHost, record: GoalRecord, entry: VerdictEntry): void {
  appendLearning(host, record, "turn verdict", { turn: entry.turn }, (now) => [buildTurnVerdictLearningEntry(record, entry, now)])
}

export function recentLearningsForPrompt(host: LearningHost, record: GoalRecord): string | undefined {
  try {
    const file = learningLogFile(host, host.directoryFor(record.sessionID))
    if (!file) return undefined
    // One bounded tail read feeds one bounded, focused block. Both the I/O window and the injected string are
    // capped so a long session with many goal versions cannot bloat the evaluator's context turn after turn.
    return (
      formatLearningsForPrompt(
        readLearningEntriesTail(file, undefined, (error) =>
          host.deps.log.warn("learning log read failed", { sessionID: record.sessionID, error: errorMessage(error) }),
        ),
      ) || undefined
    )
  } catch (error) {
    // A failed resolution/format folds to no learnings block, but surfaces first: silently, the
    // evaluator loses its outcome history with no trace — the write path warns on the same calls.
    host.deps.log.warn("learning log prompt read failed", { sessionID: record.sessionID, error: errorMessage(error) })
    return undefined
  }
}

export function writeLearningGoalArmed(host: LearningHost, record: GoalRecord): void {
  appendLearning(host, record, "goal armed", {}, (now) => [buildGoalArmedLearningEntry(record, now)])
}
