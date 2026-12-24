import { isRecord } from "../../core/foundation/record.ts"
import type { ResearchMode } from "../../runtime/research-mode.ts"

const researchOnlyTools = new Set(["read", "grep", "glob", "websearch", "webfetch"])
const researchFirstTools = new Set([...researchOnlyTools, "shell", "bash"])

export function researchToolNamesFor(mode: ResearchMode): ReadonlySet<string> {
  return mode === "research-first" ? researchFirstTools : researchOnlyTools
}

const readOnlyCommands = new Set([
  // `cd` only changes the shell's own working directory, so a leading `cd <dir> &&` stays
  // inspection as long as every segment after it is allowed too.
  "cat", "cd", "cut", "df", "du", "echo", "file", "find", "git", "grep", "head", "jq",
  "ls", "printf", "pwd", "readlink", "realpath", "rg", "sort", "stat", "tail", "tr", "uname",
  "uniq", "wc",
])
const readOnlyGitCommands = new Set([
  "blame", "cat-file", "describe", "diff", "diff-tree", "grep", "log", "ls-files", "merge-base",
  "name-rev", "rev-parse", "show", "shortlog", "status",
])

interface CommandArgs {
  readonly shortFlags: readonly string[]
  readonly longOptions: readonly string[]
  readonly operands: readonly string[]
}

/**
 * Split one argv tail into option tokens and operands. Short options that take a value consume
 * the rest of their cluster or the next token, so `sort -tT` is not mistaken for `sort -T`.
 */
function commandArgs(
  args: readonly string[],
  shortValueOptions: string,
  longValueOptions: readonly string[],
): CommandArgs {
  const shortFlags: string[] = []
  const longOptions: string[] = []
  const operands: string[] = []
  let endOfOptions = false
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    if (endOfOptions || arg === "-" || !arg.startsWith("-")) {
      operands.push(arg)
      continue
    }
    if (arg === "--") {
      endOfOptions = true
      continue
    }
    if (arg.startsWith("--")) {
      const body = arg.slice(2)
      const equals = body.indexOf("=")
      const name = equals === -1 ? body : body.slice(0, equals)
      longOptions.push(name)
      if (equals === -1 && longValueOptions.includes(name)) index += 1
      continue
    }
    const cluster = arg.slice(1)
    for (let offset = 0; offset < cluster.length; offset += 1) {
      const flag = cluster[offset]!
      shortFlags.push(flag)
      if (shortValueOptions.includes(flag)) {
        if (offset === cluster.length - 1) index += 1
        break
      }
    }
  }
  return { shortFlags, longOptions, operands }
}

const hasLongPrefix = (options: readonly string[], prefixes: readonly string[]): boolean =>
  options.some((option) => prefixes.some((prefix) => option.startsWith(prefix)))

const isGitGlobalOption = (arg: string): boolean =>
  arg === "-C" || (arg.startsWith("-C") && arg.length > 2) || arg === "--no-pager" || arg === "--no-optional-locks"
function gitPermission(args: readonly string[]): boolean {
  let index = 0
  let ok = true
  // Global options before the subcommand: only the directory switch and no-op flags.
  while (ok && index < args.length && isGitGlobalOption(args[index]!)) {
    const arg = args[index]!
    const separated = arg === "-C"
    if (separated) {
      const value = args[index + 1]
      ok = value !== undefined && !value.startsWith("-")
    }
    index += separated ? 2 : 1
  }
  const command = args[index]
  if (!ok || command === undefined || !readOnlyGitCommands.has(command)) return false
  const parsed = commandArgs(args.slice(index + 1), command === "grep" ? "CABfEm" : "", [])
  if (command === "grep" && parsed.shortFlags.includes("O")) return false
  const blockedLong: readonly string[] = command === "cat-file"
    ? ["out", "ext", "text", "op", "pager", "f"]
    : ["out", "ext", "text", "op", "pager"]
  return !hasLongPrefix(parsed.longOptions, blockedLong)
}

function findPermission(args: readonly string[]): boolean {
  // -fls joins -fprint* as a file-writing predicate; -exec*/-ok*/-delete are already blocked.
  return !args.some((arg) => /^-(?:exec|ok|delete|fprint|fls)/.test(arg))
}

function sortPermission(args: readonly string[]): boolean {
  const parsed = commandArgs(args, "kStTo", [
    "key", "field-separator", "buffer-size", "temporary-directory", "output",
    "parallel", "batch-size", "compress-program", "files0-from", "random-source",
  ])
  if (parsed.shortFlags.includes("o") || parsed.shortFlags.includes("T")) return false
  return !hasLongPrefix(parsed.longOptions, ["o", "t", "co"])
}

function filePermission(args: readonly string[]): boolean {
  const parsed = commandArgs(args, "m", [])
  if (parsed.shortFlags.includes("C")) return false
  return !hasLongPrefix(parsed.longOptions, ["co"])
}

function uniqPermission(args: readonly string[]): boolean {
  const parsed = commandArgs(args, "fsw", ["skip-fields", "skip-chars", "check-chars"])
  // GNU uniq accepts [INPUT [OUTPUT]]: a second operand is an output file, not inspection.
  return parsed.operands.length <= 1
}

function rgPermission(args: readonly string[]): boolean {
  const parsed = commandArgs(args, "efEmjgdtTABCMr", [])
  return !hasLongPrefix(parsed.longOptions, ["pre", "hostname"])
}

function commandPermission(tokens: readonly string[]): boolean {
  const command = tokens[0]
  if (command === undefined || !readOnlyCommands.has(command)) return false
  const args = tokens.slice(1)
  if (command === "git") return gitPermission(args)
  if (command === "find") return findPermission(args)
  if (command === "sort") return sortPermission(args)
  if (command === "file") return filePermission(args)
  if (command === "uniq") return uniqPermission(args)
  if (command === "rg") return rgPermission(args)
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
    // `/dev/null` output discard and `2>&1` write no file; any other redirect fails closed.
    const tail = char === ">" ? command.slice(index + 1) : ""
    const discard = tail.startsWith("/dev/null") && (tail.length === 9 || /[\s;|&]/.test(tail[9]!))
    const merge = tail.startsWith("&1") && (tail.length === 2 || /[\s;|&]/.test(tail[2]!))
    const redirect = char === ">" && (tokenValue === "" || tokenValue === "1" || tokenValue === "2") && (discard || merge)
    if (!redirect && (char === "\\" || char === "$" || char === "`" || char === "<" || char === ">")) return undefined
    if (char === " " || char === "\t" || redirect) {
      if (redirect) {
        index += discard ? 9 : 2
        tokenValue = ""
        started = false
      } else endToken()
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
    throw new Error(`Research-only mode does not allow ${tool}: only read-only inspection commands are available. Use the read, grep or glob tools for file inspection instead.`)
  }
  if (researchToolNamesFor(mode).has(tool)) return
  throw new Error(`Research-only mode does not allow ${tool}; no write or execution tools are available.`)
}
