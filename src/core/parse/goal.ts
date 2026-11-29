/** `/goal` parser only. Kept separate from the `/goal-loop` parser so a change to one cannot touch the other. */

export type GoalCommand =
  | { readonly type: "status" }
  | { readonly type: "clear" }
  | { readonly type: "set"; readonly condition: string }
  | { readonly type: "invalid"; readonly message: string }

/** Same aliases Claude Code accepts for `/goal clear`. */
export const CLEAR_ALIASES: ReadonlySet<string> = new Set(["clear", "stop", "off", "reset", "none", "cancel"])

/** `/goal` -> status, `/goal clear|stop|...` -> clear, anything else sets (or replaces) the goal.
 *  A non-finite limit, or Number.MAX_SAFE_INTEGER (the default), means unlimited: whole pasted files are accepted.
 *  An explicit finite limit (e.g. 4000) is still enforced. */
export function parseGoalCommand(raw: string, maxChars: number): GoalCommand {
  const text = raw.replace(/\r\n?/g, "\n").trim()
  if (text === "") return { type: "status" }
  if (CLEAR_ALIASES.has(text.toLowerCase())) return { type: "clear" }
  const condition = unquote(text)
  if (condition === "") return { type: "status" }
  const unlimited = !Number.isFinite(maxChars) || maxChars >= Number.MAX_SAFE_INTEGER
  if (!unlimited) {
    // Count characters (code points), not UTF-16 code units: lone surrogates and astral pairs are one
    // character each. Only materialize the iterator when a finite limit must be enforced: the default
    // is unlimited, and spreading a multi-megabyte pasted condition into an array just to count it
    // allocates one element per code point on every parse (heavy-load failure).
    let count = 0
    for (let i = 0; i < condition.length; i++) {
      const code = condition.charCodeAt(i)
      // A high surrogate followed by a low surrogate is one astral code point; a lone high surrogate
      // still counts as one. Advancing i here consumes the pair exactly once.
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < condition.length) {
        const next = condition.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) i++
      }
      count++
    }
    if (count > maxChars)
      return { type: "invalid", message: `Goal condition is ${count} characters; the limit is ${maxChars}.` }
  }
  return { type: "set", condition }
}

function unquote(text: string) {
  const first = text[0]
  if (text.length >= 2 && (first === '"' || first === "'" || first === "`") && text.endsWith(first)) return text.slice(1, -1).trim()
  // A lone quote (`/goal "`) is an unterminated opener, not a one-character condition. Return empty so
  // parseGoalCommand falls back to status instead of setting the goal's condition to a bare `"`.
  if (text.length === 1 && (first === '"' || first === "'" || first === "`")) return ""
  return text
}
