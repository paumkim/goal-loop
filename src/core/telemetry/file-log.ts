/**
 * Opt-in file sink for the plugin's logger.
 *
 * The plugin logs through raw `console.*`, which the host swallows (documented in SPEC): an operator
 * whose goal silently fails to adopt has no log anywhere to look at. `GOAL_LOOP_LOG_FILE` names a
 * file every log line is appended to as JSON Lines — one object per line with `ts` (ISO), `level`,
 * `message` and optional `data`. The sink is strictly best-effort: a logging failure never throws into
 * the caller, and the base logger is always called first.
 *
 * Very long sessions are the target case, so the file cannot grow without bound: when the target
 * exceeds `maxBytes` (default 5 MiB) it is rotated to `<file>.1` before the next append, replacing any
 * previous `.1`. One generation of history is kept; older lines are dropped by design.
 */
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, renameSync, statSync } from "node:fs"
import { dirname } from "node:path"
import type { Logger } from "../../runtime/ports.ts"
import { errorSignature } from "../errors/index.ts"
import { isArray, isRecord } from "../foundation/record.ts"

export const FILE_LOG_MAX_BYTES = 5 * 1024 * 1024

interface FileSinkOptions {
  /** Clock override for tests; defaults to Date.now. */
  readonly now?: () => number
  /** Rotation threshold in bytes; defaults to FILE_LOG_MAX_BYTES. */
  readonly maxBytes?: number
}

/** JSON.stringify that survives anything a log site might hand it: cycles, bigints, Errors. */
function safeStringify(value: unknown): string | undefined {
  const seen = new Set<object>()
  // Encode one value into its JSON literal. Returns undefined when the value has no JSON form.
  const encode = (entry: unknown): string | undefined => {
    if (typeof entry === "bigint") return JSON.stringify(entry.toString())
    if (typeof entry === "object" && entry !== null) {
      // A revoked or otherwise opaque carrier has no readable shape: encode as absent, never throw.
      // Checked before instanceof/toJSON, which both read through the proxy and would throw.
      if (!isArray(entry) && !isRecord(entry)) return undefined
      if (entry instanceof Error) return JSON.stringify({ name: entry.name, message: entry.message })
      const toJSON = (entry as { toJSON?: unknown }).toJSON
      if (typeof toJSON === "function") {
        try {
          return encode((toJSON as () => unknown).call(entry))
        } catch {
          return undefined
        }
      }
      // A true cycle (the value already on the path) is replaced; a shared non-cyclic object encodes fully.
      if (seen.has(entry)) return JSON.stringify("[circular]")
      seen.add(entry)
      if (isArray(entry)) {
        const parts: string[] = []
        for (const item of entry) parts.push(encode(item) ?? "null")
        seen.delete(entry)
        return `[${parts.join(",")}]`
      }
      const parts: string[] = []
      for (const [key, nested] of Object.entries(entry)) {
        const encoded = encode(nested)
        if (encoded !== undefined) parts.push(`${JSON.stringify(key)}:${encoded}`)
      }
      seen.delete(entry)
      return `{${parts.join(",")}}`
    }
    return JSON.stringify(entry)
  }
  try {
    return encode(value)
  } catch {
    return undefined
  }
}

/**
 * True when the log file's last byte is not "\n" — a crash mid-append left a torn last line.
 * The next JSONL append must separate first or the new line glues onto the torn one and neither
 * parses. Missing/empty needs no separator; any probe failure reads as none so the append itself
 * surfaces the failure through the existing warn-once path. Never throws (best-effort sink).
 */
function tailNeedsSeparator(file: string): boolean {
  let handle: number | undefined
  try {
    handle = openSync(file, "r")
    const size = statSync(file).size
    if (size === 0) return false
    const last = Buffer.alloc(1)
    readSync(handle, last, 0, 1, size - 1)
    return last[0] !== 0x0a
  } catch {
    return false
  } finally {
    if (handle !== undefined) {
      try { closeSync(handle) } catch { /* probe close failure never blocks the append */ }
    }
  }
}

function rotateIfNeeded(file: string, maxBytes: number): void {
  try {
    if (statSync(file).size > maxBytes) renameSync(file, `${file}.1`)
  } catch {
    // Missing file (first write) or a failed stat/rename: append below will surface real errors.
  }
}

/**
 * Wraps `base` so every line also lands in `file` as JSONL. Returns `base` unchanged when `file` is
 * unset or blank — the sink is strictly opt-in.
 */
export function withFileSink(base: Logger, file: string | undefined, options: FileSinkOptions = {}): Logger {
  const target = file?.trim()
  if (!target) return base
  const now = options.now ?? Date.now
  const maxBytes = options.maxBytes ?? FILE_LOG_MAX_BYTES

  // The sink runs on every log line, so a persistently unwritable target must not warn through
  // `base` on every line — nor, as before, drop every line with no trace while the operator
  // believes `GOAL_LOOP_LOG_FILE` is recording. Warn once per distinct failure through the
  // base logger (not this wrapper, so no recursion); a successful write clears the memory so a
  // later failure is reported afresh.
  let lastWriteFailure: string | undefined
  const warnWriteFailureOnce = (error: unknown): void => {
    const signature = errorSignature(error)
    if (lastWriteFailure === signature) return
    lastWriteFailure = signature
    try {
      base.warn("goal log file write failed; lines will not be recorded", { file: target, error: signature })
    } catch {
      // Logging must never break the caller — including the failure report itself.
    }
  }

  const write = (level: "debug" | "info" | "warn" | "error", message: string, value?: Record<string, unknown>): void => {
    try {
      rotateIfNeeded(target, maxBytes)
      const line =
        safeStringify({ ts: new Date(now()).toISOString(), level, message, ...(value !== undefined ? { data: value } : {}) }) ??
        safeStringify({ ts: new Date(now()).toISOString(), level, message, data: "[unserializable]" })
      const payload = `${tailNeedsSeparator(target) ? "\n" : ""}${line}\n`
      try {
        appendFileSync(target, payload)
      } catch {
        // Parent directory may not exist yet; create it once and retry. Beyond that, the outer
        // catch reports the failure instead of dropping lines silently forever.
        mkdirSync(dirname(target), { recursive: true })
        appendFileSync(target, tailNeedsSeparator(target) ? `\n${line}\n` : payload)
      }
      lastWriteFailure = undefined
    } catch (error) {
      warnWriteFailureOnce(error)
    }
  }

  return {
    ...(base.debug
      ? {
          debug: (message: string, value?: Record<string, unknown>) => {
            base.debug?.(message, value)
            write("debug", message, value)
          },
        }
      : {}),
    info: (message, value) => {
      base.info(message, value)
      write("info", message, value)
    },
    warn: (message, value) => {
      base.warn(message, value)
      write("warn", message, value)
    },
    error: (message, value) => {
      base.error(message, value)
      write("error", message, value)
    },
  }
}
