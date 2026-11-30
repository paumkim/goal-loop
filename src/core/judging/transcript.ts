/**
 * Renders session context into a compact, evidence-first digest for an independent evaluator.
 * Works on loosely typed messages so it tolerates schema additions across OpenCode releases.
 */
import { backgroundResultIDs, INSTRUCTION_TAGS } from "../prompts.ts"

/**
 * Start-of-turn marker, derived from the one instruction-tag list in prompts.ts. The trailing `>` is
 * dropped from `<goal>` so the word boundary sits after the tag *name* — the same `\b` behavior as the
 * former inline regex, including `<goal>...` with text following the closing bracket.
 */
const GOAL_INSTRUCTION_START = new RegExp(`(?:${INSTRUCTION_TAGS.map((tag) => tag.replace(/>$/, "")).join("|")})\\b`)

/**
 * A host-injected subagent report is a wake signal, not the goal owner's work. Blank the report-bearing text
 * while keeping every message in place (turn-start indices stay valid): the judge must never score a child's
 * summary as the parent's finished turn, including when the parent is idle waiting on that child.
 */
export function withoutSubagentReports<T>(messages: readonly T[]): readonly T[] {
  return messages.map((message) => {
    if (typeof message !== "object" || message === null || backgroundResultIDs(message).length === 0) return message
    const clone = { ...(message as Record<string, unknown>) }
    if (typeof clone.text === "string") clone.text = ""
    if (Array.isArray(clone.content)) {
      clone.content = (clone.content as unknown[]).map((part) =>
        typeof part === "object" && part !== null && backgroundResultIDs(part).length > 0 ? { ...part, text: "" } : part,
      )
    }
    return clone as T
  })
}

type Unknown = Record<string, unknown>

interface DigestOptions {
  readonly maxChars: number
  /** Per-tool-output cap. Tails are kept: test runners and builds report results last. */
  readonly maxToolChars?: number
  readonly maxInputChars?: number
}

/**
 * Index of the first message in the worker's current turn — immediately after the newest goal steer or kickoff.
 *
 * A native judge gets a digest of what the parent did *this turn*. Including older messages reintroduces prior
 * turn replies and pre-goal chatter; a small free-tier judge then treats those as the current answer and exports a
 * stale condition from them. The controller writes a synthetic `metadata.source: "goal"` steer after every verdict,
 * and the initial `<goal>` kickoff is a user message; whichever is newest starts the live turn.
 */
export function currentTurnStart(messages: readonly unknown[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as Unknown | undefined
    if (!m || typeof m !== "object") continue
    const md = m.metadata as Unknown | undefined
    if (m.type === "synthetic" && md?.source === "goal") return i + 1
    if (m.type === "user" && typeof m.text === "string" && GOAL_INSTRUCTION_START.test(m.text)) return i + 1
  }
  return 0
}

/**
 * True when the worker has written its own report in the current turn — an assistant text part after the newest
 * goal steer. Tool output alone is not a report: a turn that only ran tools may still be mid-work, and judging it
 * before the worker summarises is what fires the evaluator while the parent is still active. Feeds the
 * `summaryReported` signal of the evaluation gate.
 */
export function hasParentReport(messages: readonly unknown[], since = 0): boolean {
  for (let i = messages.length - 1; i >= since; i--) {
    const m = messages[i] as Unknown | undefined
    if (!m || typeof m !== "object" || m.type !== "assistant") continue
    const content = Array.isArray(m.content) ? (m.content as Unknown[]) : []
    for (const part of content) {
      if (part && typeof part === "object" && part.type === "text" && str(part.text).trim()) return true
    }
  }
  return false
}

const str = (value: unknown) => (typeof value === "string" ? value : "")

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff

/**
 * Largest code-unit index <= `n` that ends on a clean UTF-16 boundary. If a cut at `n` would end on a high surrogate
 * (its low partner sits just beyond the cut), back off one unit so the astral pair is excluded whole instead of
 * leaking a lone surrogate into the evaluator's evidence corpus.
 */
function safeFrontCut(text: string, n: number): number {
  let end = Math.max(0, Math.min(text.length, Math.floor(n)))
  if (isHigh(text.charCodeAt(end - 1))) end -= 1
  return end
}

/**
 * Smallest code-unit index >= `n` that starts on a clean UTF-16 boundary. If the cut would start on a low surrogate
 * (its high partner sits just before the cut), advance one unit so the orphan half is dropped, not emitted alone.
 */
function safeBackStart(text: string, n: number): number {
  let start = Math.max(0, Math.min(text.length, Math.floor(n)))
  if (isLow(text.charCodeAt(start))) start += 1
  return start
}

function head(text: string, max: number) {
  if (text.length <= max) return text
  const end = safeFrontCut(text, max)
  return `${text.slice(0, end)}\u2026 [${text.length - end} chars cut]`
}

function headTailUtf8(text: string, max: number) {
  if (text.length <= max) return text
  const cap = Math.max(1, Math.floor(max)) // a zero budget returns the cut marker plus a proven tail, never the whole input
  const front = safeFrontCut(text, Math.floor(cap * 0.25))
  const back = cap - Math.floor(cap * 0.25)
  const tailStart = safeBackStart(text, text.length - back)
  const tail = tailStart >= text.length ? "" : text.slice(tailStart) // slice(-0) would return the whole input
  return `${text.slice(0, front)}\n\u2026 [${text.length - cap} chars cut] \u2026\n${tail}`
}

function toolText(content: unknown): string {
  if (!Array.isArray(content)) return ""
  return content
    .map((part: Unknown) => (part?.type === "text" ? str(part.text) : part?.type === "file" ? `[file ${str(part.name) || str(part.uri)}]` : ""))
    .filter(Boolean)
    .join("\n")
}

/**
 * Human-readable one-line summary of a tool call's arguments. The old digest dumped `JSON.stringify(input)`,
 * which filled the judge's prompt with escaped command strings and full file bodies — exactly the noise the
 * evidence rubric asks it to look past. Keep the identifying field per tool, cap it, and never spill raw JSON.
 */
function toolArgs(name: string, input: unknown, limit: number): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return ""
  const args = input as Unknown
  // One shared budget across all fields: two capped values must not double the old single-JSON cap.
  let remaining = Math.max(0, limit)
  const take = (text: string) => {
    const value = head(text, remaining)
    remaining = Math.max(0, remaining - value.length)
    return value
  }
  // Bash-family tools carry the whole command; that is the evidence, so keep it verbatim (capped).
  if (/^(bash|shell|terminal|execute)$/i.test(name)) {
    const command = str(args.command ?? args.cmd ?? args.script)
    return command ? `command: ${take(command.replace(/\s+/g, " ").trim())}` : ""
  }
  // Everything else is summarised by its most identifying scalar fields, in a stable order.
  const preferred = ["path", "file", "filePath", "pattern", "query", "url", "command", "name", "id", "message"]
  const parts: string[] = []
  for (const key of preferred) {
    const value = args[key]
    if (typeof value === "string" && value.trim()) parts.push(`${key}: ${take(value.replace(/\s+/g, " ").trim())}`)
    if (parts.length >= 2) break
  }
  return parts.join("  ·  ")
}

/** Indent a block under a tool header so output reads as evidence rather than a flat wall of text. */
function indent(block: string, prefix = "    ") {
  return block.split("\n").map((line) => (line ? `${prefix}${line}` : line)).join("\n")
}

function renderAssistant(message: Unknown, options: Required<DigestOptions>): string {
  const blocks: string[] = []
  const content = Array.isArray(message.content) ? (message.content as Unknown[]) : []
  for (const part of content) {
    if (part.type === "text") {
      // Trim once: the digest is rebuilt on every evaluator turn and this is its largest input.
      const text = str(part.text).trim()
      if (text) blocks.push(text)
    }
    if (part.type !== "tool") continue
    const state = (part.state ?? {}) as Unknown
    const name = str(part.name)
    const args = toolArgs(name, state.input, options.maxInputChars)
    const suffix = args ? ` ${args}` : ""
    if (state.status === "completed") {
      const output = headTailUtf8(toolText(state.content), options.maxToolChars)
      blocks.push(`[tool ${name}]${suffix}${output ? `\n  output:\n${indent(output)}` : ""}`)
    } else if (state.status === "error") {
      const error = (state.error ?? {}) as Unknown
      const detail = headTailUtf8(str(error.message) || toolText(state.content), options.maxToolChars)
      blocks.push(`[tool ${name} FAILED]${suffix}${detail ? `\n  error:\n${indent(detail)}` : ""}`)
    } else {
      blocks.push(`[tool ${name} ${str(state.status) || "pending"}]${suffix}`)
    }
  }
  const error = message.error as Unknown | undefined
  if (error && str(error.message)) blocks.push(`[turn error] ${str(error.message)}`)
  return blocks.length ? `ASSISTANT:\n${blocks.join("\n\n")}` : ""
}

function renderMessage(message: unknown, options: Required<DigestOptions>): string {
  if (typeof message !== "object" || message === null) return ""
  const m = message as Unknown
  switch (m.type) {
    case "user": {
      const text = str(m.text).trim()
      return text ? `USER:\n${head(text, options.maxToolChars)}` : ""
    }
    case "synthetic": {
      const text = str(m.text).trim()
      return text ? `NOTE:\n${head(text, options.maxToolChars)}` : ""
    }
    case "assistant":
      return renderAssistant(m, options)
    case "shell": {
      const output = (m.output ?? {}) as Unknown
      return `[user shell] ${str(m.command)} (exit ${String(m.exit ?? "?")})\n${headTailUtf8(str(output.output), options.maxToolChars)}`
    }
    case "compaction":
      return m.status === "completed" && str(m.summary) ? `EARLIER CONTEXT (summary):\n${str(m.summary)}` : ""
    case "system":
      return ""
    default:
      return ""
  }
}

/** Newest-first packing under the character budget, then restored to chronological order. */
export function renderTranscript(messages: readonly unknown[], options: DigestOptions): string {
  const resolved: Required<DigestOptions> = {
    maxChars: options.maxChars,
    maxToolChars: options.maxToolChars ?? Math.max(1_500, Math.floor(options.maxChars / 12)),
    maxInputChars: options.maxInputChars ?? 400,
  }
  const picked: string[] = []
  let used = 0
  let omitted = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const block = renderMessage(messages[i], resolved)
    if (!block) continue
    if (used + block.length + 2 > resolved.maxChars) {
      if (picked.length === 0) {
        picked.push(headTailUtf8(block, resolved.maxChars))
        used = resolved.maxChars
        continue
      }
      omitted = i + 1
      break
    }
    picked.push(block)
    used += block.length + 2
  }
  picked.reverse()
  if (omitted > 0) picked.unshift(`[${omitted} earlier messages omitted]`)
  return picked.join("\n\n")
}

/**
 * True for the `task`/`subagent` tool call that delegates the verdict to the `evaluator` agent. That call is the
 * judge's *own* spawn — it is not evidence the parent produced for the goal. Leaving it in the digest makes the
 * judge read its own armed prompt (the delegation task plus the "working in background" output) as if it were the
 * parent's work, which is exactly the "evaluator judging its own prompt" failure reported in ses_e003809c3ffe.
 */
function isEvaluatorDelegation(name: string, input: unknown): boolean {
  if (!/^(task|subagent|delegate)$/i.test(name)) return false
  if (!input || typeof input !== "object" || Array.isArray(input)) return false
  const agent = (input as Unknown).agent
  return typeof agent === "string" && agent.toLowerCase() === "evaluator"
}

/**
 * A tight "what the parent actually did" digest for a *native* evaluator child.
 *
 * {@link renderTranscript} packs the whole raw context for the generation judge, which has no other source of
 * truth. A native child is different: the enrichment hook already gives it the original goal in its own prompt.
 * Everything else in a long-lived session is noise — earlier goal directives, prior `<subagent>`
 * verdicts about *other* conditions, goal continuations quoting stale evaluator reasons, and the worker's own
 * narration of all of it. A small model will happily mistake one of those stale conditions for the armed one (that
 * is exactly what happened in ses_e0098ece6ffeTolK2m5fCkkGiE: four children judged four different old conditions).
 *
 * Keep tool calls and their results, newest first, under a small budget. Two special cases matter for a judge of a
 * *communication* goal (e.g. "reply hi"):
 *  - the evaluator's own delegation `task` call is dropped — it is the judge's armed prompt, not parent evidence;
 *  - a message that is only text (no tool work) is the parent's actual reply, so keep it. Narration interleaved
 *    with tool work is still dropped — in that case the tool output is the evidence.
 * Returns "" when the worker produced no usable evidence.
 */
export function renderParentSummary(
  messages: readonly unknown[],
  options: DigestOptions & { readonly since?: number },
): string {
  const resolved: Required<DigestOptions> = {
    maxChars: options.maxChars,
    maxToolChars: options.maxToolChars ?? Math.max(800, Math.floor(options.maxChars / 6)),
    maxInputChars: options.maxInputChars ?? 200,
  }
  const since = options.since ?? 0
  const picked: string[] = []
  let used = 0
  // The parent's final answer is the only place it says what the tool evidence means (e.g. which lease a
  // merge landed). Keep it even when the turn also ran tools; drop narration from earlier assistant messages
  // so a prior condition cannot be re-imported as this turn's answer. A turn can end on an assistant message
  // that only calls a tool (a final check), with the closing text in the previous assistant message — locate the
  // newest text-bearing assistant, not merely the last one, or that report never reaches the judge.
  let lastReport = -1
  for (let i = messages.length - 1; i >= since; i--) {
    const m = messages[i] as Unknown | undefined
    if (m?.type !== "assistant") continue
    const content = Array.isArray(m.content) ? (m.content as Unknown[]) : []
    if (content.some((part) => part && typeof part === "object" && part.type === "text" && str(part.text).trim())) {
      lastReport = i
      break
    }
  }
  for (let i = messages.length - 1; i >= since; i--) {
    const message = messages[i]
    if (!message || typeof message !== "object") continue
    const m = message as Unknown
    const content = Array.isArray(m.content) ? (m.content as Unknown[]) : []
    const toolBlocks: string[] = []
    const textBlocks: string[] = []
    for (const part of content) {
      if (!part || typeof part !== "object") continue
      if (part.type === "text") {
        const text = str(part.text).trim()
        if (text) textBlocks.push(headTailUtf8(text, Math.min(resolved.maxToolChars, 800)))
        continue
      }
      if (part.type !== "tool") continue
      const state = (part.state ?? {}) as Unknown
      const name = str(part.name)
      // The judge's own spawn is not the parent's work. Drop it so the evaluator never judges its armed prompt.
      if (isEvaluatorDelegation(name, state.input)) continue
      const args = toolArgs(name, state.input, resolved.maxInputChars)
      const suffix = args ? ` ${args}` : ""
      if (state.status === "completed") {
        const output = headTailUtf8(toolText(state.content), resolved.maxToolChars)
        toolBlocks.push(`[tool ${name}]${suffix}${output ? `\n  output:\n${indent(output)}` : ""}`)
      } else if (state.status === "error") {
        const error = (state.error ?? {}) as Unknown
        const detail = headTailUtf8(str(error.message) || toolText(state.content), resolved.maxToolChars)
        toolBlocks.push(`[tool ${name} FAILED]${suffix}${detail ? `\n  error:\n${indent(detail)}` : ""}`)
      } else {
        toolBlocks.push(`[tool ${name} ${str(state.status) || "pending"}]${suffix}`)
      }
    }
    // A pure reply (text only, no tool work left after filtering self-spawns) is the work product for a
    // communication goal. With real tool work the output is still the proof, but the parent's final report rides
    // beside it as the interpretation — without it a judge can read ambiguous tool output (a merge-next against
    // a different lease) as proof the condition failed. Earlier narration stays dropped.
    const blocks = toolBlocks.length
      ? i === lastReport ? [...toolBlocks, ...textBlocks.map((text) => `[parent report] ${text}`)] : toolBlocks
      : textBlocks
    if (!blocks.length) continue
    const block = blocks.join("\n\n")
    if (used + block.length + 2 > resolved.maxChars) {
      if (picked.length === 0) {
        picked.push(headTailUtf8(block, resolved.maxChars))
        used = resolved.maxChars
        continue
      }
      break
    }
    picked.push(block)
    used += block.length + 2
  }
  picked.reverse()
  return picked.join("\n\n")
}
