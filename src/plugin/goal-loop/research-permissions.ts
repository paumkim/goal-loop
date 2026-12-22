import { isRecord } from "../../core/foundation/record.ts"
import type { ResearchMode } from "../../runtime/research-mode.ts"

const researchOnlyTools = new Set(["read", "grep", "glob", "websearch", "webfetch"])
const researchFirstTools = new Set([...researchOnlyTools, "shell", "bash"])

export function researchToolNamesFor(mode: ResearchMode): ReadonlySet<string> {
  return mode === "research-first" ? researchFirstTools : researchOnlyTools
}

const readOnlyCommands = new Set([
  "cat", "cut", "df", "du", "echo", "file", "find", "git", "grep", "head", "jq",
  "ls", "printf", "pwd", "readlink", "realpath", "rg", "sort", "stat", "tail", "tr", "uname",
  "uniq", "wc",
])
const readOnlyGitCommands = new Set([
  "blame", "cat-file", "describe", "diff", "diff-tree", "grep", "log", "ls-files", "merge-base",
  "name-rev", "rev-parse", "show", "shortlog", "status",
])

function gitPermission(args: readonly string[]): boolean {
  const command = args[0]
  if (command === undefined || !readOnlyGitCommands.has(command)) return false
  return !args.some((arg) => /^(?:--out|--ext|--text|--open-files|--pager)/.test(arg))
}

function commandPermission(tokens: readonly string[]): boolean {
  const command = tokens[0]
  if (command === undefined || !readOnlyCommands.has(command)) return false
  const args = tokens.slice(1)
  if (command === "git") return gitPermission(args)
  if (command === "find") {
    return !args.some((arg) => /^(?:-exec|-ok|-delete|-fprint)/.test(arg))
  }
  if (command === "sort") {
    return !args.some((arg) => /^(?:-o|-T|--out|--temp|--compress)/.test(arg))
  }
  if (command === "rg") {
    return !args.some((arg) => /^(?:--pre|--pre-source|--hostname-bin)/.test(arg))
  }
  return true
}

/** Parse only the literal shell subset needed for inspection; all other syntax fails closed. */
function shellSegments(command: string): string[][] | undefined {
  if (command.length === 0 || command.length > 8192 || command.includes("\0")) return undefined
  const segments: string[][] = []
  let tokens: string[] = []
  let tokenValue = ""
  let quote: "'" | '"' | undefined
  let started = false
  const endToken = (): void => {
    if (!started) return
    tokens.push(tokenValue)
    tokenValue = ""
    started = false
  }
  const endSegment = (): boolean => {
    endToken()
    if (tokens.length === 0) return false
    segments.push(tokens)
    tokens = []
    return true
  }
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!
    if (char !== "\t" && /[\x00-\x1F\x7F]/.test(char)) return undefined
    if (quote === "'") {
      if (char === "'") quote = undefined
      else tokenValue += char
      continue
    }
    if (quote === '"') {
      if (char === '"') {
        quote = undefined
        continue
      }
      if (char === "\\" || char === "$" || char === "`" || char === "!") return undefined
      tokenValue += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      started = true
      continue
    }
    if (char === "\\" || char === "$" || char === "`" || char === "<" || char === ">") return undefined
    if (char === " " || char === "\t") {
      endToken()
      continue
    }
    if (char === ";" || char === "|" || char === "&") {
      if (char === "&" && command[index + 1] !== "&") return undefined
      if ((char === "|" || char === "&") && command[index + 1] === char) index += 1
      if (!endSegment()) return undefined
      continue
    }
    if ("(){}[]*?~#!".includes(char)) return undefined
    tokenValue += char
    started = true
  }
  if (quote !== undefined || !endSegment()) return undefined
  return segments
}

export function isReadOnlyShellInput(input: unknown): boolean {
  try {
    if (!isRecord(input) || typeof input.command !== "string") return false
    if (!Object.keys(input).every((key) => ["command", "workdir", "timeout"].includes(key))) return false
    if (input.workdir !== undefined && (typeof input.workdir !== "string" || input.workdir.length === 0 || input.workdir.includes("\0"))) return false
    if (input.timeout !== undefined && (typeof input.timeout !== "number" || !Number.isFinite(input.timeout) || input.timeout < 0)) return false
    const segments = shellSegments(input.command)
    return segments !== undefined && segments.every(commandPermission)
  } catch {
    return false
  }
}

export function assertResearchToolAllowed(mode: ResearchMode, tool: string, input: unknown): void {
  if (mode === "research-first" && (tool === "shell" || tool === "bash")) {
    if (isReadOnlyShellInput(input)) return
    throw new Error(`Research-only mode does not allow ${tool}: only read-only inspection commands are available.`)
  }
  if (researchToolNamesFor(mode).has(tool)) return
  throw new Error(`Research-only mode does not allow ${tool}; no write or execution tools are available.`)
}
