/**
 * One lightweight daemon: independent async capture tasks + a single DB writer.
 * Unix socket for shell telemetry (newline-delimited JSON, size-capped); fs watcher
 * roots; graceful shutdown drains the writer and removes the socket. Nothing is
 * injected anywhere; capture is one-way into local SQLite.
 */
import { createConnection, createServer, type Server, type Socket } from "node:net"
import { mkdirSync, chmodSync, lstatSync, rmSync, statSync, unlinkSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { EventStore } from "./store.ts"
import { normalizeShellEvent, scrubEvent, type ContextEvent } from "./events.ts"
import { startWatcher, type WatcherHandle } from "./watcher.ts"
import { SOCKET_LINE_MAX_BYTES } from "./limits.ts"
import { socketDir, socketPath as defaultSocketPath, dbPath as defaultDbPath } from "./paths.ts"
import { loadConfig } from "./config.ts"
import { errorSignature } from "./errors.ts"

export interface DaemonOptions {
  readonly watchRoots?: readonly string[]
  readonly socketPath?: string
  readonly dbPath?: string
  readonly extraPatterns?: readonly RegExp[]
  readonly debounceMs?: number
  /** Reports a failed config load, watcher (incl. ignore-rules) failure or event insert. All fall back silently by design
   * (defaults, or a dropped event; capture stays one-way and non-blocking), so this callback is the
   * only trace that config or context was lost. Defaults to a stderr line. */
  readonly onError?: (error: unknown) => void
}

export interface RunningDaemon {
  readonly socketPath: string
  readonly dbPath: string
  readonly store: EventStore
  /** Events accepted so far. */
  readonly accepted: number
  stop(): Promise<void>
}

const ensureDir = (dir: string): void => {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}

/** Remove a stale socket file left by a crashed run; safe to re-bind afterwards. */
const removeStaleSocket = (path: string): void => {
  try {
    const stat = statSync(path)
    if (stat.isSocket()) unlinkSync(path)
    else rmSync(path, { force: true })
  } catch {
    // `statSync` follows symlinks: a looped or dangling stale link throws here although
    // a path demonstrably exists, and swallowing it left the link in place for the bind
    // to fail on. `lstatSync` sees the link itself — unlink the dead link (never its
    // target); a proved-absent path (ENOENT/ENOTDIR) leaves nothing to remove.
    try {
      if (lstatSync(path).isSymbolicLink()) unlinkSync(path)
    } catch {
      // Nothing there, or not removable: the bind below surfaces any real error.
    }
  }
}

/**
 * True when a process still accepts connections on `path`. A crashed daemon leaves a socket file
 * with no listener, so connecting fails immediately (ECONNREFUSED); only a successful connection
 * proves that the path is owned by a live process and must not be unlinked.
 */
const socketHasListener = (path: string): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createConnection(path)
    probe.once("connect", () => {
      probe.destroy()
      resolve(true)
    })
    probe.once("error", () => {
      probe.destroy()
      resolve(false)
    })
  })

export async function startDaemon(options: DaemonOptions = {}): Promise<RunningDaemon> {
  const socketPath = options.socketPath ?? defaultSocketPath()
  const dbPath = options.dbPath ?? defaultDbPath()
  // One reporter for every silent-by-design fallback below: a rejected insert drops that event, and
  // an unreadable/malformed config drops watchRoots + redactPatterns — both must leave a trace, or a
  // full disk (or a typo'd config) reads as a healthy daemon that simply stopped seeing/capturing work.
  const reportFailure = (what: string, error: unknown): void => {
    try {
      if (options.onError) options.onError(error)
      else process.stderr.write(`local-context: ${what} failed: ${errorSignature(error)}\n`)
    } catch {
      // Reporting runs in a catch; a throwing reporter must not take capture or startup down.
    }
  }
  const config = loadConfig(undefined, (error) => reportFailure("config load", error))
  const extraPatterns = [...(config.redactPatterns ?? []), ...(options.extraPatterns ?? [])]
  const watchRoots = (options.watchRoots && options.watchRoots.length > 0 ? options.watchRoots : config.watchRoots ?? []).map((r) => resolve(r))

  ensureDir(dirname(dbPath))
  ensureDir(dirname(socketPath))
  if (dirname(socketPath) === socketDir()) ensureDir(socketDir())

  // One daemon per socket: a live listener owns the path and must never be unlinked out from
  // under its clients. Only a path that refuses connections is a crash leftover safe to replace.
  // Probed before the store and watchers exist so a refused start leaves nothing running.
  if (await socketHasListener(socketPath)) {
    throw new Error(`local-context daemon already running on ${socketPath}`)
  }
  removeStaleSocket(socketPath)

  const store = new EventStore(dbPath, extraPatterns)

  let acceptedCount = 0

  // The one async writer: capture tasks only ever call store.enqueue; a rejected insert drops that
  // event by design and reports through `reportFailure` above.
  const accept = (event: ContextEvent): void => {
    acceptedCount += 1
    void store.enqueue(scrubEvent(event, extraPatterns)).catch((error) => reportFailure("event insert", error))
  }

  // Dropped socket lines still drop, but leave one trace per kind: a client
  // sending garbage forever must not spam stderr, and a silently deaf daemon
  // must not read as healthy. The raw line is never reported (it may carry secrets).
  const reportedDropKinds = new Set<string>()
  const reportDropOnce = (kind: string, what: string, error: unknown): void => {
    if (reportedDropKinds.has(kind)) return
    reportedDropKinds.add(kind)
    reportFailure(what, error)
  }

  const handleLine = (line: string): void => {
    if (Buffer.byteLength(line, "utf8") > SOCKET_LINE_MAX_BYTES) {
      reportDropOnce("overlong-line", "overlong shell event line dropped", new Error(`line exceeded ${SOCKET_LINE_MAX_BYTES} bytes`))
      return
    }
    const trimmed = line.trim()
    if (trimmed === "") return
    const event = normalizeShellEvent(trimmed, extraPatterns)
    if (!event) {
      reportDropOnce("invalid-line", "invalid shell event dropped", new Error("line did not normalize to a shell event"))
      return
    }
    accept(event)
  }

  const watcher: WatcherHandle | undefined = watchRoots.length > 0 ? startWatcher(watchRoots, accept, extraPatterns, options.debounceMs, (error) => reportFailure("watcher", error)) : undefined

  // --- shell telemetry listener on a local Unix socket ---
  const connections = new Set<Socket>()
  const server: Server = createServer((socket: Socket) => {
    connections.add(socket)
    socket.once("close", () => connections.delete(socket))
    let buffer = ""
    // An overlong partial line is dropped whole: keeping its tail could let the tail parse as
    // an event. Complete lines still go through handleLine, which drops overlong ones itself.
    let discarding = false
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => {
      buffer += chunk
      let newline = buffer.indexOf("\n")
      while (newline !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (discarding) discarding = false
        else handleLine(line)
        newline = buffer.indexOf("\n")
      }
      if (Buffer.byteLength(buffer, "utf8") > SOCKET_LINE_MAX_BYTES) {
        // Overlong line: drop what accumulated; keep listening for a newline.
        if (!discarding) {
          reportDropOnce("overlong-line", "overlong shell event line dropped", new Error(`line exceeded ${SOCKET_LINE_MAX_BYTES} bytes`))
        }
        discarding = true
        buffer = ""
      }
    })
    socket.on("error", (error) => reportDropOnce("socket-error", "socket error", error))
    // Flush a trailing unterminated line on close.
    socket.on("end", () => {
      if (!discarding && buffer.trim() !== "") handleLine(buffer)
      buffer = ""
    })
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen)
    server.listen(socketPath, () => {
      server.removeListener("error", rejectListen)
      resolveListen()
    })
  })
  try {
    chmodSync(socketPath, 0o600)
  } catch {
    // Best effort on exotic filesystems.
  }

  const running: RunningDaemon = {
    socketPath,
    dbPath,
    store,
    get accepted() {
      return acceptedCount
    },
    async stop() {
      watcher?.close()
      const closed = new Promise<void>((resolveClose) => server.close(() => resolveClose()))
      // server.close waits for existing connections; an idle client must not block shutdown.
      for (const connection of connections) connection.destroy()
      await closed
      await store.close()
      removeStaleSocket(socketPath)
    },
  }
  return running
}
