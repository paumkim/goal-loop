// Scheduled restore/recovery: re-dispatch the exactly one post-turn step a restored `pendingEvaluation`
// marker owes after a restart/plugin reload. Moved verbatim from core.ts `resumePendingEvaluations`;
// name, single-dispatch guard, ordering and read-only guards are unchanged. The GoalController keeps a
// thin private `resumePendingEvaluations()` delegating here.
import { errorMessage } from "../../../core/errors/index.ts"
import * as Prompt from "../../../core/prompts.ts"
import { truncate } from "../../../core/ui/format.ts"
import type { ControllerHost } from "../host.ts"

/**
 * Re-dispatch the exactly one post-turn step a restored marker owes. The marker is deleted before any
 * dispatch so a second restore (or a concurrent adopt) cannot double-fire; every guard is read-only and
 * fails closed to "clear and do nothing" when a newer execution or a changed goal owns the turn now.
 */
export function resumePendingEvaluations(host: ControllerHost): void {
  for (const record of host.goals.values()) {
    const pending = record.pendingEvaluation
    if (!pending) continue
    delete record.pendingEvaluation // single-dispatch guard
    const sessionID = record.sessionID
    const stale =
      record.status !== "active" ||
      host.running.has(sessionID) ||
      record.condition !== pending.condition ||
      (pending.phase === "evaluate" && record.turns >= pending.turn)
    if (stale) {
      void host.commit(record)
      continue
    }
    void host.commit(record)
    const runtime = host.runtime(sessionID)
    if (runtime.evaluating) continue
    host.deps.log.info("resuming interrupted goal step after restart", { sessionID, phase: pending.phase, turn: pending.turn })
    host.notify(sessionID, "resumed", "info", "Goal resumed after restart", pending.phase === "evaluate" ? "Re-checking the interrupted turn from fresh evidence." : "Re-sending the continuation for the judged turn.")
    if (pending.phase === "continue") {
      const turn = record.turns + 1
      void host.continueWith(record, {
        text: Prompt.continuation({ condition: record.condition, turn, reason: record.reason ?? "evaluation was interrupted by a restart", learnings: host.recentLearningsForPrompt(record) }, host.commitForSession(sessionID)),
        description: `goal · turn ${turn} · ${truncate(record.reason || "resumed after restart", 90)}`,
        turn,
      }).catch((error) => host.deps.log.error("resumed continuation failed", { sessionID, error: errorMessage(error) }))
    } else {
      const epoch = ++runtime.epoch
      // A restart-resumed evaluation is owed to an idle owner: the host replayed its context and no parent
      // turn is in flight. Reporting ownerInFlight=true here made the gate back off on the replayed context
      // (parent-active-no-summary) and drop the marker, so a crash during evaluation lost the verdict.
      void host.evaluate(record, runtime, epoch, pending.tools, false).catch((error) => host.deps.log.error("resumed evaluation failed", { sessionID, error: errorMessage(error) }))
    }
  }
}
