#!/usr/bin/env bun
/** CLI: map | files | pack. Selection is deterministic; no model call is made here. */
import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { listChangedFiles } from "./git.ts"
import { buildImportGraph } from "./imports.ts"
import { packFiles } from "./pack.ts"
import { buildRepoMap, groupSymbolsByPath, renderRepoMap } from "./repo-map.ts"
import { selectFiles } from "./select.ts"

const USAGE = `usage: repo-map <map|files|pack> [options]

map    Print the live structural map (paths + declaration signatures).
files  Print the selected file paths, one per line.
pack   Print selected whole files inside <file path="..."> tags.

options:
  --root <dir>        Repository root (default: current directory)
  --query <text>      Rank files by path and symbol name matches
  --budget <tokens>   Pack token budget (default: 200000)
  --max-files <n>     Selection cap (default: 40)
  --no-diff           Ignore uncommitted changes when selecting
  --map               Prepend the repo map to packed output
  --json              Machine-readable output
  -h, --help          Show this help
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

// `repo-map map | head` should end quietly, not with an EPIPE stack.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0)
  throw error
})

// A flag value may not be absent or another `--flag`: consuming `--json` as the
// query would silently drop the intended flag. Single-dash values (negative
// numbers) are still values; positiveOf rejects them where that matters.
const valueOf = (flag: string, value: string | undefined): string => {
  if (value === undefined || value.startsWith("--")) return fail(`${flag} needs a value`)
  return value
}

const positiveOf = (flag: string, value: string | undefined): number => {
  const parsed = Number(valueOf(flag, value))
  if (!Number.isInteger(parsed) || parsed <= 0) fail(`${flag} needs a positive integer`)
  return parsed
}

const parseFlags = (args: readonly string[]): Flags => {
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
    const arg = args[index]
    if (!arg) continue
    // A repeated valued flag silently last-wins; fail before assigning its value.
    // Boolean flags (--json/--map/--no-diff) stay idempotent.
    if (arg === "--root" || arg === "--query" || arg === "--budget" || arg === "--max-files") {
      if (seenValueFlags.has(arg)) fail(`${arg} given twice`)
      seenValueFlags.add(arg)
    }
    switch (arg) {
      case "--root":
        flags.root = valueOf(arg, args[index + 1])
        index += 1
        break
      case "--query":
        flags.query = valueOf(arg, args[index + 1])
        index += 1
        break
      case "--budget":
        flags.budget = positiveOf(arg, args[index + 1])
        index += 1
        break
      case "--max-files":
        flags.maxFiles = positiveOf(arg, args[index + 1])
        index += 1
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
        fail(`unknown option: ${arg}`)
    }
  }
  return flags
}

const COMMANDS = ["map", "files", "pack"] as const

const main = (): void => {
  const argv = process.argv.slice(2)
  const [first] = argv
  if (first === "-h" || first === "--help") {
    if (argv.length !== 1) fail("-h/--help must be the only argument")
    process.stdout.write(USAGE)
    return
  }
  // Flags-first invocation (`repo-map --json`) defaults to `map` with every
  // argument parsed as an option, so a leading flag is not a bogus command.
  const flagsFirst = first?.startsWith("-") ?? false
  const command = flagsFirst || first === undefined ? "map" : first
  const rest = flagsFirst ? argv : argv.slice(1)
  // Validate the command before scanning: a typo must fail without building a map.
  if (!(COMMANDS as readonly string[]).includes(command)) fail(`unknown command: ${command}`)
  const flags = parseFlags(rest)
  const root = resolve(flags.root)
  if (!existsSync(root) || !statSync(root).isDirectory()) fail(`not a directory: ${root}`)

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

  const packed = packFiles(root, selection.paths, {
    budgetTokens: flags.budget,
    header: flags.map ? renderRepoMap(map) : undefined,
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ included: packed.included, skipped: packed.skipped, tokens: packed.tokens, truncated: packed.truncated }, null, 2)}\n`)
  } else {
    process.stdout.write(packed.text)
  }
}

main()
