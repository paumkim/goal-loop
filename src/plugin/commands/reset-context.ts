/** `/reset-context` command surface. Neither goal command owns it; kept out of the registration facade. */
import { readFileSync } from "node:fs"
import path from "node:path"
import type { CommandDeps, CommandExecuteArgs } from "./shared.ts"

/**
 * The optional `/reset-context` recap follows the same bound as the `goal_reset_context` tool's
 * argument (`RECAP_MAX_LINES`/`RECAP_MAX_CHARS` in setup.ts). Kept here because this module owns the
 * command and setup.ts owns the tool; both are checked before anything is marked for compaction.
 */
const RESET_RECAP_MAX_LINES = 10
const RESET_RECAP_MAX_CHARS = 600

/** Load the real handoff contract so the command advertises the same five fields agents are told to write. */
export const RESET_DESCRIPTION = (): string => {
  const base = "Drop this session's context in place, keeping the same session ID. Optional argument: a compact STATE/DIAGNOSIS/MODEL/ACTION/NEXT recap (10 lines / 600 chars); with no argument the next turn starts cold."
  try {
    const template = path.resolve(import.meta.dir, "..", "..", "..", "prompts", "handoff", "recap.md")
    return `${base}\n${readFileSync(template, "utf8").trim()}`
  } catch {
    return base
  }
}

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
    const lines = raw.split("\n").length
    const chars = [...raw].length
    if (lines > RESET_RECAP_MAX_LINES || chars > RESET_RECAP_MAX_CHARS) {
      throw new Error(`/reset-context recap is too long: ${lines} lines / ${chars} chars; limit is ${RESET_RECAP_MAX_LINES} lines / ${RESET_RECAP_MAX_CHARS} chars.`)
    }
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
