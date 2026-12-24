/**
 * The `@tab <task>` directive.
 *
 * A prompt that starts with `@tab` (followed by whitespace, a colon, or end of
 * text) hands its task to a brand-new live tab instead of this session: the
 * task text is queued as the new tab's first prompt and never enters the
 * current session's context, so the user can keep talking here without
 * bloating this conversation. The tab is created by `createLiveTab` in
 * `src/plugin/goal-loop/live-tab.ts`; this module only decides whether a
 * prompt carries the directive and derives its title. An ordinary prompt that
 * merely mentions `@tab` later in the text, or a longer word like `@table`,
 * is not the directive and passes through untouched.
 */

export const TAB_TITLE_MAX_CHARS = 60

export interface TabPrompt {
  readonly prompt: string
  readonly title: string
}

const TAB_DIRECTIVE_PREFIX = /^\s*@tab(?=$|[\s:])/i

/** One-line tab title for a prompt: first line, whitespace collapsed, capped. */
export function deriveTabTitle(prompt: string): string {
  const firstLine = prompt.split("\n")[0] ?? ""
  const collapsed = firstLine.replace(/\s+/g, " ").trim()
  if (collapsed.length <= TAB_TITLE_MAX_CHARS) return collapsed
  return `${collapsed.slice(0, TAB_TITLE_MAX_CHARS - 1).trimEnd()}…`
}

/**
 * Parse a prompt's `@tab` directive. Returns the task and its derived title,
 * `"empty"` for a bare `@tab` with no task, or undefined when the prompt is
 * not a directive at all.
 */
export function parseTabDirective(text: string): TabPrompt | "empty" | undefined {
  const match = TAB_DIRECTIVE_PREFIX.exec(text)
  if (!match) return undefined
  const prompt = text.slice(match[0].length).replace(/^\s*:\s*/, "").trim()
  if (prompt === "") return "empty"
  return { prompt, title: deriveTabTitle(prompt) }
}
