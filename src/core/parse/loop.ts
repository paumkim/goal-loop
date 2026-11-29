/** `/goal-loop` parser only. Kept separate from the `/goal` parser so a change to one cannot touch the other. */

/** A leading `/goal-loop[-N|=N]` directive in a raw user prompt (the unknown-slash-command path). */
export interface GoalLoopDirective {
  /** Everything after the directive token, trimmed: the objective/context. The directive and N are never part of it. */
  readonly objective: string
  /** Valid per-run override from the token (1..1000). Absent means the configured/default limit applies. */
  readonly maxLoops?: number
  /** Raw suffix when one was provided but is not an integer from 1 to 1000. */
  readonly invalidCount?: string
}

/** `/goal-loop` · `/goal-loop-<N>` · `/goal-loop=<N>` at the very beginning of the message. N must be ASCII digits, 1..1000. */
const GOAL_LOOP_DIRECTIVE = /^\/goal-loop(?:[-\=]([^\s]*))?(?=[\s]|$)/

/**
 * Parse a leading goal-loop directive out of raw prompt text. Returns undefined when the text does not start with one
 * (the `/goal` command, a plain prompt, `/goal-loopy ...`). Everything after the token is the objective; the count is
 * never part of the completion condition. Surrounding whitespace before/after the token is ignored.
 * An invalid suffix does not throw and does not get guessed: `invalidCount` is set and the caller falls back to the default.
 */
export function parseGoalLoopDirective(raw: string): GoalLoopDirective | undefined {
  const text = raw.replace(/\r\n?/g, "\n").trimStart()
  const match = GOAL_LOOP_DIRECTIVE.exec(text)
  if (!match) return undefined
  const objective = text.slice(match[0].length).trim()
  const suffix = match[1]
  if (suffix === undefined) return { objective }
  if (!/^[0-9]+$/.test(suffix)) return { objective, invalidCount: suffix }
  const maxLoops = Number.parseInt(suffix, 10)
  if (maxLoops < 1 || maxLoops > 1000) return { objective, invalidCount: suffix }
  return { objective, maxLoops }
}
