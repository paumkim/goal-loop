/**
 * Pauses for evaluator outcomes that never became a judgeable answer. Kept out of the evaluation pipeline
 * so the "unusable verdict" policy grows in one small module instead of the ratcheted pipeline file.
 */
import { EvaluationCancelledError, EvaluatorVerdictError } from "../evaluator.ts"
import type { GoalRecord } from "../../core/foundation/types.ts"
import type { EvalHost } from "./evaluation.ts"

/**
 * Pause when the error is an unusable verdict; return false for every other error so the caller keeps its
 * retry/quota handling. Both cases converge on one resumable pause: an unreadable report cannot be repaired
 * by re-arming the worker, and a judge the user cancelled must not be respawned behind their back.
 */
export function handleUnusableVerdict(host: EvalHost, record: GoalRecord, error: unknown): boolean {
  if (error instanceof EvaluatorVerdictError) {
    void host.pause(record, error.message, "repeated_failure")
    return true
  }
  if (error instanceof EvaluationCancelledError) {
    void host.pause(record, `${error.message} The turn was not judged.`, "user")
    return true
  }
  return false
}
