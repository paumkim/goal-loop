/** `/reset-context` command surface. Neither goal command owns it; kept out of the registration facade. */
import type { CommandDeps, CommandExecuteArgs } from "./shared.ts"
import { measureRecap, RECAP_MAX_CHARS, RECAP_MAX_LINES, recapTooLongMessage, recapWithinBounds } from "../../core/foundation/reset-recap.ts"

/**
 * The optional `/reset-context` recap shares one bound with the `goal_reset_context` tool
 * (`src/core/foundation/reset-recap.ts`), so the two surfaces cannot drift apart. Both check it
 * before anything is marked for compaction.
 */

/** The recap contract the command advertises: the same five fields agents are told to write. */
export const RESET_DESCRIPTION = (): string =>
  `Drop this session's context in place, keeping the same session ID. Optional argument: a compact recap (${RECAP_MAX_LINES} lines / ${RECAP_MAX_CHARS} chars) with STATE:, DIAGNOSIS:, MODEL:, ACTION: and NEXT: fields; with no argument the next turn starts cold.`

export async function executeResetContextCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  const { session, resetPending, emit } = deps
  // Same-session context reset. The host still performs a real compaction (so prior messages leave the model
  // request), but the compaction hook below stores an empty checkpoint instead of a native replay window.
  // No new session is created, so the session ID, its files and its history on disk all survive; only the
  // model-visible context is cleared. An optional recap becomes the checkpoint's whole summary, so a fresh
  // continuation has something to work from; the no-argument path stays a true cold start.
  const raw = (args.prompt?.text ?? "").trim()
  let recap = ""
  if (raw) {
    const measurement = measureRecap(raw)
    if (!recapWithinBounds(measurement)) throw new Error(recapTooLongMessage("/reset-context", measurement))
    recap = raw
  }
  resetPending.set(args.sessionID, recap)
  try {
    await session.compact(args.sessionID)
  } catch (error) {
    resetPending.delete(args.sessionID)
    throw error
  }
  emit.notice({
    sessionID: args.sessionID,
    kind: "compact",
    level: "info",
    title: "goal-loop",
    message: recap
      ? "Context reset. Same session ID; the next turn keeps only your recap as conversation history."
      : "Context reset. Same session ID; the next turn starts with no conversation history.",
  })
}
