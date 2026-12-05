/**
 * Pure helpers for `script/release/e2e.ts`, split out so the end-to-end harness's decision points can be
 * unit-tested without spawning a server. The executable (`e2e.ts`) owns process spawn, filesystem writes
 * and exit codes. Everything here is deterministic and import-safe except {@link findFreePort} (the OS
 * port probe) and {@link exitAfterFlush}, whose flush/exit seams are injected by the caller.
 * Not shipped (script/ is not in package.json `files`); this file lives in script/ only.
 */

import { createServer } from "node:net"
import { formatValue } from "../../src/core/errors/index.ts"

/** The default model, used when neither the positional argument nor E2E_MODEL is set. */
export const DEFAULT_MODEL = "opencode/deepseek-v4.1-flash-free"

/** What the harness should do with the target project's `.opencode/opencode.json`. */
type ConfigAction = "write" | "skip" | "refuse"

/**
 * Precedence for the model selection: positional argument wins over the E2E_MODEL environment
 * variable, which wins over the built-in default.
 */
export const resolveModel = (arg: string | undefined, env: string | undefined, fallback: string = DEFAULT_MODEL): string =>
  arg ?? env ?? fallback

/**
 * Parse a "provider/model" string. The model id may itself contain slashes
 * (`openrouter/anthropic/claude-3` is provider `openrouter`, id `anthropic/claude-3`), but the
 * provider segment must be a single slash-free, non-blank token and the id must be non-blank.
 * A trailing slash, a leading slash, an empty provider, an empty id (`opencode//`) and blanks
 * inside the provider are all rejected here instead of failing later with an opaque server error.
 */
export const parseModelArg = (modelArg: string): { providerID: string; modelID: string } => {
  const slash = modelArg.indexOf("/")
  const providerID = slash === -1 ? modelArg : modelArg.slice(0, slash)
  const modelID = slash === -1 ? "" : modelArg.slice(slash + 1)
  const providerOk = providerID.length > 0 && !providerID.includes("/") && !/\s/.test(providerID) && providerID.trim() === providerID
  // The id may carry slashes (org/model), but never a leading slash or an empty segment.
  const idOk =
    modelID.trim().length > 0 && !/\s/.test(modelID) && modelID.trim() === modelID && !modelID.startsWith("/") && !modelID.includes("//")
  if (slash <= 0 || !providerOk || !idOk) {
    throw new Error(`model must be "provider/model" (got ${formatValue(modelArg)})`)
  }
  return { providerID, modelID }
}

/** The exact bytes the harness wants in `.opencode/opencode.json` (single source of truth). */
export const buildIntendedConfig = (pluginPath: string): string =>
  JSON.stringify({ plugins: [pluginPath] }, null, 2)

/**
 * Decide what to do with the existing config:
 *   null (no file)   -> "write"   create it
 *   identical bytes   -> "skip"   rerun is idempotent — do not rewrite (also keeps a read-only
 *                                 but up-to-date file from failing with EACCES for no reason)
 *   different bytes   -> "refuse" never clobber the project's own plugin configuration
 */
export const decideConfigAction = (existing: string | null, intended: string): ConfigAction => {
  if (existing === null) return "write"
  return existing === intended ? "skip" : "refuse"
}

/** Error message for the refuse case; the pre-existing bytes are never touched. */
export const refuseConfigMessage = (opencodeJson: string): string =>
  `refusing to overwrite ${opencodeJson}: the target project already carries a different opencode.json; point the harness at an empty directory instead`

/** Process exit code for the run: 0 only when the goal resolved as achieved. */
export const goalExitCode = (status: string | undefined): number => (status === "achieved" ? 0 : 1)

/**
 * Ask the OS for a currently-free loopback TCP port by binding port 0 and reading back the
 * assignment, then release the probe so the harness server can take the port.
 *
 * The old fixed window (4700 plus a random offset under 200) collided whenever parallel e2e runs
 * drew the same offset: the spawned server could not bind, and the readiness loop burned its full
 * ~60s against a foreign or absent listener. Binding port 0 picks from the OS ephemeral range, so
 * concurrent runs never draw the same already-held port. A tiny race remains between the probe
 * closing and the server binding (another process could claim the port in between); that window is
 * far narrower than racing over 200 fixed candidates, and a lost race still surfaces as the server
 * failing to start rather than silently talking to the wrong server.
 */
export async function findFreePort(host = "127.0.0.1"): Promise<number> {
  const probe = createServer()
  try {
    await new Promise<void>((resolve, reject) => {
      probe.once("error", reject)
      probe.listen(0, host, resolve)
    })
    const address = probe.address()
    if (address === null || typeof address === "string") {
      throw new Error(`could not determine a free port on ${host} (got ${formatValue(address)})`)
    }
    return address.port
  } finally {
    if (probe.listening) await new Promise<void>((resolve) => probe.close(() => resolve()))
  }
}

/** Options for {@link pollWithRetry}. */
export interface PollWithRetryOptions {
  /** Total tries (first try plus retries). Must be a positive integer. */
  readonly maxAttempts: number
  /** Wait between a failed try and the next one. Defaults to no wait. */
  readonly delayMs?: number
  /** How to wait; injected by tests and by the harness's own sleep. Defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>
  /** Called on every failed try with the error and the 1-based attempt number, before any wait. */
  readonly onFailure?: (error: unknown, attempt: number) => void
}

/**
 * Poll `fetch` until it succeeds, retrying transient failures within a bounded attempt budget.
 *
 * The e2e harness polls the goal every few seconds for up to ten minutes; one transient RPC
 * failure used to throw out of the poll loop and abort the whole run (discarding the live-model
 * spend already made). A failure is now reported through `onFailure`, waited out for `delayMs`,
 * and retried; only when the budget is exhausted does the last error propagate, so a genuinely
 * dead server still fails the run instead of being masked until the outer timeout.
 */
export async function pollWithRetry<T>(fetch: () => Promise<T>, options: PollWithRetryOptions): Promise<T> {
  const { maxAttempts, delayMs = 0, onFailure } = options
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error(`maxAttempts must be a positive integer (got ${formatValue(maxAttempts)})`)
  }
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new Error(`delayMs must be a finite non-negative number (got ${formatValue(delayMs)})`)
  }
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch()
    } catch (error) {
      onFailure?.(error, attempt)
      if (attempt >= maxAttempts) throw error
      if (delayMs > 0) await sleep(delayMs)
    }
  }
}

/** Options for {@link exitAfterFlush}. */
export interface ExitAfterFlushOptions {
  /** Drain pending output (e.g. end the server-log stream and wait for it to finish). */
  readonly flush: () => Promise<void>
  /** Terminate the process with the requested code; injected so tests never really exit. */
  readonly exit: (code: number) => void
  /** Bound on the flush wait in ms. Defaults to 2000, the harness's previous finally-block bound. */
  readonly timeoutMs?: number
  /** How to wait; injected by tests and by the harness's own sleep. Defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>
}

/**
 * Call `exit(code)` once `flush` settles, giving up waiting after `timeoutMs`.
 *
 * The signal path used to end the log stream and exit synchronously in the same tick, truncating
 * whatever buffered server output had not reached disk — the normal finally path already waited
 * (bounded) for the stream to finish, so the Ctrl-C path was the only lossy one. A flush that
 * rejects (broken stream) or never settles (wedged stream) must still exit: the bounded race
 * guarantees termination, and a second signal during the wait is the caller's guard to make.
 */
export async function exitAfterFlush(code: number, options: ExitAfterFlushOptions): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2_000
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new Error(`timeoutMs must be a finite non-negative number (got ${formatValue(timeoutMs)})`)
  }
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const flushed = (async () => {
    await options.flush()
  })().catch(() => {})
  await Promise.race([flushed, sleep(timeoutMs)]).catch(() => {})
  options.exit(code)
}
