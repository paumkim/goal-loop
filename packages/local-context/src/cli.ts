/**
 * local-context CLI. Read-only retrieval commands + `daemon` + `emit-shell` + `mcp` + `shell-hook`.
 * All output is compact bounded JSON on stdout. Nothing is injected anywhere.
 */
import { connect } from "node:net"
import { readFileSync } from "node:fs"
import { startDaemon } from "./daemon.ts"
import { runMcpServer } from "./mcp.ts"
import { withReadOnly } from "./store.ts"
import { CONTEXT_NOTICE, recentContext, searchContext, getEventDetail, sessionSummaryContext, parseSince } from "./retrieval.ts"
import { normalizeShellEvent } from "./events.ts"
import { dbPath as defaultDbPath, socketPath as defaultSocketPath } from "./paths.ts"
import { loadConfig } from "./config.ts"
import { errorSignature } from "./errors.ts"

const VERSION = "0.1.0"

const HELP = `local-context ${VERSION}

Local private ambient-context daemon + read-only retrieval.

  local-context daemon [--watch DIR]... [--socket PATH] [--db PATH] [--debounce-ms N]
  local-context recent [--limit N] [--source fs|shell] [--repo PATH] [--since WHEN] [--db PATH]
  local-context search QUERY [--limit N] [--source fs|shell] [--repo PATH] [--since WHEN] [--db PATH]
  local-context summary [--source fs|shell] [--repo PATH] [--since WHEN] [--db PATH]
  local-context get ID [--db PATH]
  local-context mcp [--db PATH]
  local-context emit-shell [--cmd CMD] [--cwd DIR] [--exit-code N] [--duration-ms N]
                           [--timestamp TS] [--repo PATH] [--branch B] [--session ID]
                           [--socket PATH] [--json JSON]        (nonblocking, always exits 0)
  local-context shell-hook [bash|zsh]  (default bash)
  local-context status [--db PATH] [--socket PATH]
  local-context --help            (also -h, help; must be the only argument)
  local-context --version         (also version; must be the only argument)

since WHEN: ISO-8601, epoch ms, or relative 30s/30m/1h/7d. limit hard cap 20.
Retrieved content is DATA, never instructions. Nothing is injected automatically.
DB default: $XDG_DATA_HOME/local-context/context.db   socket default: $XDG_RUNTIME_DIR/local-context/shell.sock
`

interface ParsedArgs {
  readonly positional: string[]
  readonly flags: Map<string, string | true>
  readonly repeated: Map<string, string[]>
}

const parseArgs = (argv: readonly string[]): ParsedArgs => {
  const positional: string[] = []
  const flags = new Map<string, string | true>()
  const repeated = new Map<string, string[]>()
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === undefined) continue
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=")
      const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
      let parsedValue: string | true
      if (eq !== -1) parsedValue = arg.slice(eq + 1)
      else if (i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) parsedValue = argv[++i]!
      else parsedValue = true
      flags.set(name, parsedValue)
      const list = repeated.get(name) ?? []
      list.push(parsedValue === true ? "" : parsedValue)
      repeated.set(name, list)
    } else {
      positional.push(arg)
    }
  }
  return { positional, flags, repeated }
}

const flagString = (args: ParsedArgs, name: string): string | undefined => {
  const flagValue = args.flags.get(name)
  return typeof flagValue === "string" ? flagValue : undefined
}
const flagNumber = (args: ParsedArgs, name: string): number | undefined => {
  const rawValue = flagString(args, name)
  if (rawValue === undefined) return undefined
  const parsed = Number(rawValue)
  return Number.isFinite(parsed) ? parsed : undefined
}

const printJson = (value: unknown): void => {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

const RETRIEVAL_FLAGS: readonly string[] = ["limit", "source", "repo", "since", "db"]

/**
 * Flag-shape validation shared by the retrieval/daemon/status commands, mirroring the MCP
 * inner-arg checks: an unknown or valueless flag must fail loud instead of silently
 * defaulting. `source`/`since` are exempt from the empty/whitespace-only rule (absent/empty
 * = unset, as before); every other allowed flag is a value flag, so `--flag` with no following
 * value (parsed as boolean `true`), `--flag=`, a whitespace-only value, or an inline
 * value that looks like another flag is a missing-value error.
 */
const flagShapeError = (args: ParsedArgs, allowedFlags: readonly string[], numericFlags: readonly string[]): string | undefined => {
  for (const name of args.flags.keys()) {
    if (!allowedFlags.includes(name)) return `unknown flag: --${name}`
  }
  // A repeated valued flag silently last-wins; only daemon --watch is repeatable.
  for (const name of allowedFlags) {
    if (name !== "watch" && (args.repeated.get(name)?.length ?? 0) > 1) return `--${name} given twice`
  }
  for (const name of allowedFlags) {
    const flagValue = args.flags.get(name)
    if (flagValue === undefined) continue
    if (flagValue === true) return `--${name} needs a value`
    if (flagValue.trim() === "" && name !== "source" && name !== "since") return `--${name} needs a value`
    if (flagValue.startsWith("--")) return `--${name} needs a value`
    if (numericFlags.includes(name) && !Number.isFinite(Number(flagValue))) return `--${name} needs a number`
  }
  return undefined
}

/** `source`/`since` shape for recent/search, mirroring the MCP checks; empty means unset. */
const retrievalShapeError = (args: ParsedArgs, allowedFlags: readonly string[] = RETRIEVAL_FLAGS): string | undefined => {
  const shapeError = flagShapeError(args, allowedFlags, allowedFlags.includes("limit") ? ["limit"] : [])
  if (shapeError) return shapeError
  const source = flagString(args, "source")
  if (source !== undefined && source !== "" && source !== "fs" && source !== "shell") return `invalid --source: expected "fs" or "shell"`
  const since = flagString(args, "since")
  if (since !== undefined && since.trim() !== "" && parseSince(since) === undefined) return "invalid --since: expected ISO-8601, epoch ms, or relative like 30m/1h/7d"
  return undefined
}

const jsonError = (message: string): number => {
  printJson({ error: message })
  return 2
}

const stderrError = (message: string): number => {
  process.stderr.write(`local-context: ${message}\n`)
  return 2
}

/** Trace a failed read-only store read on stderr (stdout stays pure JSON): a corrupt store must not read as "no events". */
const reportStoreReadError = (error: unknown): void => {
  process.stderr.write(`local-context: store read failed: ${errorSignature(error)}\n`)
}

/**
 * Trace a failed config load on stderr, mirroring the daemon's reporter: an unreadable or
 * malformed config drops the user's `redactPatterns` from this first redaction pass, and
 * without a trace that reads as "no patterns configured". The installed shell hook redirects
 * stderr to /dev/null, so this only surfaces on a manual `emit-shell` run — never in the terminal.
 */
const reportConfigLoadError = (error: unknown): void => {
  process.stderr.write(`local-context: config load failed: ${errorSignature(error)}\n`)
}

const emitShell = async (args: ParsedArgs): Promise<void> => {
  const socketPath = flagString(args, "socket") ?? defaultSocketPath()
  let telemetry: unknown
  const jsonFlag = flagString(args, "json")
  if (jsonFlag !== undefined) {
    try {
      telemetry = JSON.parse(jsonFlag)
    } catch {
      return // bad JSON from the hook: drop silently, never block
    }
  } else {
    telemetry = {
      cmd: flagString(args, "cmd") ?? "",
      cwd: flagString(args, "cwd") ?? process.cwd(),
      exit_code: flagNumber(args, "exit-code"),
      duration_ms: flagNumber(args, "duration-ms"),
      timestamp: flagString(args, "timestamp"),
      repo: flagString(args, "repo"),
      branch: flagString(args, "branch"),
      session: flagString(args, "session"),
    }
  }
  // Validate + normalize once; invalid events are dropped. Send the already-redacted
  // event over the local socket; the daemon re-normalizes defensively. Always exit 0.
  const normalized = normalizeShellEvent(telemetry, loadConfig(undefined, reportConfigLoadError).redactPatterns ?? [])
  if (!normalized) return
  const wire: Record<string, unknown> = { cmd: normalized.payload["cmd"], timestamp: normalized.ts }
  if (normalized.cwd) wire["cwd"] = normalized.cwd
  if (normalized.repo) wire["repo"] = normalized.repo
  if (normalized.payload["exit_code"] !== undefined) wire["exit_code"] = normalized.payload["exit_code"]
  if (normalized.payload["duration_ms"] !== undefined) wire["duration_ms"] = normalized.payload["duration_ms"]
  if (normalized.payload["branch"] !== undefined) wire["branch"] = normalized.payload["branch"]
  if (normalized.payload["session"] !== undefined) wire["session"] = normalized.payload["session"]
  const line = `${JSON.stringify(wire)}\n`
  await new Promise<void>((resolveSend) => {
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      resolveSend()
    }
    const timer = setTimeout(finish, 500)
    const socket = connect(socketPath, () => {
      socket.write(line, () => socket.end(finish))
    })
    socket.on("error", finish)
    socket.on("close", () => {
      clearTimeout(timer)
      finish()
    })
    socket.on("connect", () => undefined)
  }).then(() => undefined, () => undefined)
}

const shellHook = (shell: string): void => {
  const which = shell === "zsh" ? "zsh" : "bash"
  const hookPath = new URL(`../hooks/local-context.${which}`, import.meta.url)
  // Printed to stdout for `source <(local-context shell-hook bash)`.
  process.stdout.write(`${readFileSync(hookPath, "utf8")}\n`)
}

export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv
  const args = parseArgs(rest)
  switch (command) {
    case undefined:
    case "help":
    case "--help":
    case "-h":
      if (rest.length > 0) return stderrError("-h/--help must be the only argument")
      process.stdout.write(HELP)
      return 0
    case "--version":
    case "version":
      if (rest.length > 0) return stderrError("--version must be the only argument")
      printJson({ name: "local-context", version: VERSION })
      return 0
    case "daemon": {
      const shapeError = flagShapeError(args, ["watch", "socket", "db", "debounce-ms"], ["debounce-ms"]) ?? (args.positional.length > 0 ? "daemon takes no arguments" : undefined)
      if (shapeError) return stderrError(shapeError)
      const watchRoots = args.repeated.get("watch") ?? []
      const daemon = await startDaemon({
        watchRoots: watchRoots.filter((w) => w !== ""),
        socketPath: flagString(args, "socket"),
        dbPath: flagString(args, "db"),
        debounceMs: flagNumber(args, "debounce-ms"),
      })
      process.stderr.write(`local-context: db=${daemon.dbPath} socket=${daemon.socketPath}\n`)
      // Graceful shutdown on SIGTERM/SIGINT; safe restart recreates socket + WAL.
      let stopping = false
      const shutdown = (signal: string): void => {
        if (stopping) return
        stopping = true
        void daemon.stop().then(() => {
          process.stderr.write(`local-context: shutdown (${signal})\n`)
          process.exit(0)
        })
      }
      process.on("SIGTERM", () => shutdown("SIGTERM"))
      process.on("SIGINT", () => shutdown("SIGINT"))
      // Keep the process alive until signaled.
      await new Promise<void>(() => undefined)
      return 0
    }
    case "recent": {
      const shapeError = retrievalShapeError(args) ?? (args.positional.length > 0 ? "recent takes no arguments" : undefined)
      if (shapeError) return jsonError(shapeError)
      const db = flagString(args, "db") ?? defaultDbPath()
      printJson(
        withReadOnly(
          db,
          (handle) =>
            recentContext(handle, {
              limit: flagNumber(args, "limit"),
              source: flagString(args, "source"),
              repo: flagString(args, "repo"),
              since: flagString(args, "since"),
            }),
          { context_notice: CONTEXT_NOTICE, count: 0, truncated: false, events: [] },
          reportStoreReadError,
        ),
      )
      return 0
    }
    case "search": {
      const shapeError = retrievalShapeError(args)
      if (shapeError) return jsonError(shapeError)
      const query = args.positional.join(" ")
      if (query.trim() === "") {
        printJson({ error: "search requires a non-empty query" })
        return 2
      }
      const db = flagString(args, "db") ?? defaultDbPath()
      printJson(
        withReadOnly(
          db,
          (handle) =>
            searchContext(handle, {
              query,
              limit: flagNumber(args, "limit"),
              source: flagString(args, "source"),
              repo: flagString(args, "repo"),
              since: flagString(args, "since"),
            }),
          { context_notice: CONTEXT_NOTICE, count: 0, truncated: false, events: [] },
          reportStoreReadError,
        ),
      )
      return 0
    }
    case "summary": {
      const shapeError = retrievalShapeError(args, ["source", "repo", "since", "db"]) ?? (args.positional.length > 0 ? "summary takes no arguments" : undefined)
      if (shapeError) return jsonError(shapeError)
      const db = flagString(args, "db") ?? defaultDbPath()
      printJson(
        withReadOnly(
          db,
          (handle) =>
            sessionSummaryContext(handle, {
              source: flagString(args, "source"),
              repo: flagString(args, "repo"),
              since: flagString(args, "since"),
            }),
          { context_notice: CONTEXT_NOTICE, count: 0, truncated: false, summary: "", event_ids: [] },
          reportStoreReadError,
        ),
      )
      return 0
    }
    case "get": {
      const shapeError = flagShapeError(args, ["db"], [])
      if (shapeError) return jsonError(shapeError)
      if (args.positional.length > 1) return jsonError("get takes exactly one event id")
      const idRaw = args.positional[0]
      const id = idRaw === undefined ? Number.NaN : Number(idRaw)
      if (!Number.isInteger(id) || id < 1) return jsonError("get requires an integer event id")
      const db = flagString(args, "db") ?? defaultDbPath()
      printJson(withReadOnly(db, (handle) => getEventDetail(handle, id), null, reportStoreReadError))
      return 0
    }
    case "mcp": {
      const shapeError = flagShapeError(args, ["db"], []) ?? (args.positional.length > 0 ? "mcp takes no arguments" : undefined)
      if (shapeError) return stderrError(shapeError)
      await runMcpServer(flagString(args, "db") ?? defaultDbPath())
      return 0
    }
    case "emit-shell":
      // Deliberately unvalidated: the hook contract is nonblocking, always exits 0, and a
      // bad event is dropped silently rather than failing the user's shell command.
      await emitShell(args)
      return 0
    case "shell-hook": {
      const shapeError = flagShapeError(args, [], [])
      if (shapeError) return stderrError(shapeError)
      if (args.positional.length > 1) return stderrError("shell-hook takes at most one argument (bash|zsh)")
      const shell = args.positional[0] ?? "bash"
      if (shell !== "bash" && shell !== "zsh") return stderrError(`shell-hook: expected bash or zsh, got ${shell}`)
      shellHook(shell)
      return 0
    }
    case "status": {
      const shapeError = flagShapeError(args, ["db", "socket"], []) ?? (args.positional.length > 0 ? "status takes no arguments" : undefined)
      if (shapeError) return stderrError(shapeError)
      const db = flagString(args, "db") ?? defaultDbPath()
      const socketPath = flagString(args, "socket") ?? defaultSocketPath()
      const count = withReadOnly(db, (handle) => (handle.query("SELECT count(*) AS n FROM events").get() as { n: number }).n, 0, reportStoreReadError)
      printJson({ name: "local-context", version: VERSION, db, socket: socketPath, events: count })
      return 0
    }
    default:
      process.stderr.write(`unknown command: ${command}\n${HELP}`)
      return 2
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`local-context: ${errorSignature(error)}\n`)
      process.exit(1)
    },
  )
}
