#!/usr/bin/env bun
/** CLI: map | files | pack. Selection is deterministic; no model call is made here. */
import { statSync } from "node:fs"
import { resolve } from "node:path"
import { listChangedFiles } from "./git.ts"
import { buildImportGraph } from "./imports.ts"
import { packFiles } from "./pack.ts"
import { buildRepoMap, groupSymbolsByPath, renderRepoMap } from "./repo-map.ts"
import { selectFiles } from "./select.ts"

// Mirrors packages/local-context: --version prints this constant; keep it in
// step with package.json "version" (the CLI tests pin the two together).
const VERSION = "0.1.0"

const USAGE = `usage: repo-map <map|files|pack> [options]

map    Print the live structural map (paths + declaration signatures).
files  Print the selected file paths, one per line.
pack   Print selected whole files inside <file path="..."> tags.

options:
  --root <dir>        Repository root (default: current directory)
  --query <text>      Rank files by path and symbol name matches (files and pack)
  --budget <tokens>   Pack token budget (pack only, default: 200000)
  --max-files <n>     Selection cap (files and pack, default: 40)
  --no-diff           Ignore uncommitted changes when selecting (files and pack)
  --map               Prepend the repo map to packed output (pack only)
  --json              Machine-readable output
  -h, --help, help    Show this help (must be the only argument)
  --version, version  Print the version (must be the only argument)
`

interface Flags {
  root: string
  query: string
  budget: number
  maxFiles: number
  diff: boolean
  map: boolean
  json: boolean
}

const fail = (message: string): never => {
  console.error(`repo-map: ${message}`)
  process.exit(2)
}

// execFileSync errors wrap git's stderr in a "Command failed:" message (with a
// stack when uncaught); surface git's own first line — e.g. "not a git
// repository" — stripped of its "fatal:" prefix, so every failure is one
// clean repo-map line.
const errorMessage = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown } | null)?.stderr
  const text = typeof stderr === "string" && stderr.trim() ? stderr : error instanceof Error ? error.message : String(error)
  const lines = text.split("\n").map((line) => line.trim()).filter((line) => line.length > 0)
  const detail = lines.find((line) => !line.startsWith("Command failed:")) ?? lines[0] ?? "unknown error"
  return detail.replace(/^fatal:\s*/, "")
}

// `repo-map map | head` should end quietly, not with an EPIPE stack.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0)
  throw error
})

// A flag value may not be absent, empty or whitespace-only, or another `--flag`:
// consuming `--json` as the query would silently drop the intended flag, and an
// empty value would silently mean "default" (as `--root ""` resolving to the cwd
// did) even though the inline `--root=` form already refused it. Single-dash
// values (negative numbers) are still values; positiveOf rejects them where
// that matters.
const valueOf = (flag: string, value: string | undefined): string => {
  if (value === undefined || value.trim() === "" || value.startsWith("--")) return fail(`${flag} needs a value`)
  return value
}

const positiveOf = (flag: string, value: string | undefined): number => {
  const parsed = Number(valueOf(flag, value))
  if (!Number.isInteger(parsed) || parsed <= 0) fail(`${flag} needs a positive integer`)
  return parsed
}

// Flags that only some commands read. Accepting one on a command that ignores
// it would silently drop the caller's intent (e.g. `map --budget 100` packs
// nothing), so an inapplicable flag exits 2 like the other validation errors.
const FLAG_COMMANDS: Readonly<Record<string, string>> = {
  "--query": "files and pack",
  "--budget": "pack",
  "--max-files": "files and pack",
  "--no-diff": "files and pack",
  "--map": "pack",
}

const flagsForCommand = (command: string): ReadonlySet<string> => {
  const selection = command === "files" || command === "pack"
  const packOnly = command === "pack"
  return new Set([
    "--root",
    "--json",
    ...(selection ? ["--query", "--max-files", "--no-diff"] : []),
    ...(packOnly ? ["--budget", "--map"] : []),
  ])
}

const parseFlags = (args: readonly string[], command: string): Flags => {
  const applicable = flagsForCommand(command)
  const flags: Flags = {
    root: process.cwd(),
    query: "",
    budget: 200_000,
    maxFiles: 40,
    diff: true,
    map: false,
    json: false,
  }
  const seenValueFlags = new Set<string>()
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!
    // An empty standalone token is a mistyped positional, not "no argument":
    // skipping it would silently map/select the cwd the caller never named.
    if (arg === "") fail("empty argument")
    // `--flag=value` splits like the sibling CLIs (harness, local-context): every
    // guard below keys on the flag name, so the `=` form gets the same duplicate,
    // applicability, and missing-value refusals as the space form.
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1
    const name = eq === -1 ? arg : arg.slice(0, eq)
    const inline = eq === -1 ? undefined : arg.slice(eq + 1)
    const onlyAppliesTo = FLAG_COMMANDS[name]
    if (onlyAppliesTo !== undefined && !applicable.has(name)) fail(`${name} only applies to ${onlyAppliesTo}`)
    // A repeated valued flag silently last-wins; fail before assigning its value.
    // Boolean flags (--json/--map/--no-diff) stay idempotent.
    const isValueFlag = name === "--root" || name === "--query" || name === "--budget" || name === "--max-files"
    if (isValueFlag) {
      if (seenValueFlags.has(name)) fail(`${name} given twice`)
      seenValueFlags.add(name)
    }
    if (inline !== undefined && (name === "--no-diff" || name === "--map" || name === "--json" || name === "--help")) fail(`${name} does not take a value`)
    // The raw value of a valued flag: inline after `=`, else the next token (which
    // valueOf still refuses when absent or flag-shaped). A blank inline is missing.
    const takeValue = (): string => {
      if (inline !== undefined) {
        if (inline.trim() === "") fail(`${name} needs a value`)
        return inline
      }
      const raw = args[index + 1]
      index += 1
      return valueOf(name, raw)
    }
    switch (name) {
      case "--root":
        flags.root = takeValue()
        break
      case "--query":
        flags.query = takeValue()
        break
      case "--budget":
        flags.budget = positiveOf(name, takeValue())
        break
      case "--max-files":
        flags.maxFiles = positiveOf(name, takeValue())
        break
      case "--no-diff":
        flags.diff = false
        break
      case "--map":
        flags.map = true
        break
      case "--json":
        flags.json = true
        break
      case "-h":
      case "--help":
        if (args.length !== 1) fail("-h/--help must be the only argument")
        process.stdout.write(USAGE)
        process.exit(0)
      default:
        fail(`unknown option: ${name}`)
    }
  }
  return flags
}

const COMMANDS = ["map", "files", "pack"] as const

const main = (): void => {
  const argv = process.argv.slice(2)
  const [first] = argv
  if (first === "-h" || first === "--help" || first === "help") {
    if (argv.length !== 1) fail("-h/--help must be the only argument")
    process.stdout.write(USAGE)
    return
  }
  if (first === "--version" || first === "version") {
    if (argv.length !== 1) fail("--version must be the only argument")
    process.stdout.write(`repo-map ${VERSION}\n`)
    return
  }
  if (first === "") fail("empty argument")
  // Flags-first invocation (`repo-map --json`) defaults to `map` with every
  // argument parsed as an option, so a leading flag is not a bogus command.
  const flagsFirst = first?.startsWith("-") ?? false
  const command = flagsFirst || first === undefined ? "map" : first
  const rest = flagsFirst ? argv : argv.slice(1)
  // Validate the command before scanning: a typo must fail without building a map.
  if (!(COMMANDS as readonly string[]).includes(command)) fail(`unknown command: ${command}`)
  const flags = parseFlags(rest, command)
  const root = resolve(flags.root)
  // Only ENOENT/ENOTDIR prove the root absent (a plain "not a directory"); a
  // looped or unreadable root (ELOOP/EACCES) says nothing about existence, so
  // name the actual error instead of misreporting it as absent. existsSync
  // cannot make this split: it answers false for every error, ELOOP included.
  try {
    if (!statSync(root).isDirectory()) fail(`not a directory: ${root}`)
  } catch (error) {
    // fail() exits rather than throwing, so only statSync errors land here.
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") fail(`not a directory: ${root}`)
    fail(`cannot read root: ${root} (${code ?? errorMessage(error)})`)
  }

  const map = buildRepoMap(root)
  if (command === "map") {
    if (flags.json) {
      process.stdout.write(`${JSON.stringify({ files: map.files.map((file) => file.path), symbols: map.symbols, truncated: map.truncated }, null, 2)}\n`)
    } else {
      process.stdout.write(renderRepoMap(map))
    }
    return
  }
  const changed = flags.diff ? listChangedFiles(root) : []
  const importsByPath = buildImportGraph(root, map.files)
  const selection = selectFiles({
    files: map.files,
    symbolsByPath: groupSymbolsByPath(map.symbols),
    importsByPath,
    changed,
    query: flags.query,
    maxFiles: flags.maxFiles,
  })

  if (command === "files") {
    if (flags.json) {
      const rows = [...selection.reasons.entries()].map(([path, reasons]) => ({ path, reasons }))
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`)
    } else {
      process.stdout.write(`${selection.paths.join("\n")}\n`)
    }
    return
  }

  const header = flags.map ? renderRepoMap(map) : undefined
  const packed = packFiles(root, selection.paths, {
    budgetTokens: flags.budget,
    header,
  })
  if (flags.json) {
    // The header is charged against the budget and reported tokens, so JSON
    // consumers must receive it too — otherwise they pay for discarded text.
    const payload = { included: packed.included, skipped: packed.skipped, tokens: packed.tokens, truncated: packed.truncated, ...(header !== undefined ? { map: header } : {}) }
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  } else {
    process.stdout.write(packed.text)
  }
}

// Every failure path is the one-line `repo-map: ...` exit-2 contract above;
// an uncaught throw (e.g. git ls-files on a non-repository root) would leak a
// stack and exit 1 instead. fail() exits directly, so validation is unaffected.
try {
  main()
} catch (error) {
  fail(errorMessage(error))
}
