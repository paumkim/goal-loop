/**
 * The opt-in file sink (`GOAL_LOOP_LOG_FILE`): JSONL lines, best-effort semantics, one-generation
 * rotation so very long sessions cannot grow the log without bound.
 */
import { describe, expect, test, afterEach } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withFileSink, FILE_LOG_MAX_BYTES } from "../../src/core/telemetry/file-log.ts"
import type { Logger } from "../../src/runtime/ports.ts"

const dirs: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "goal-filelog-"))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true })
})

const recordingLogger = () => {
  const calls: Array<{ level: string; message: string; value?: Record<string, unknown> }> = []
  const logger: Logger = {
    info: (message, value) => calls.push({ level: "info", message, value }),
    warn: (message, value) => calls.push({ level: "warn", message, value }),
    error: (message, value) => calls.push({ level: "error", message, value }),
  }
  return { logger, calls }
}

describe("withFileSink", () => {
  test("returns the base logger unchanged when the file is unset or blank", () => {
    const { logger } = recordingLogger()
    expect(withFileSink(logger, undefined)).toBe(logger)
    expect(withFileSink(logger, "")).toBe(logger)
    expect(withFileSink(logger, "   ")).toBe(logger)
  })

  test("appends one JSONL line per call with ts, level, message and data", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const log = withFileSink(logger, file, { now: () => Date.UTC(2026, 10, 18, 12, 0, 0) })
    log.info("hello", { detail: 42 })
    log.error("boom")
    const lines = readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toEqual({ ts: "2026-11-18T12:00:00.000Z", level: "info", message: "hello", data: { detail: 42 } })
    expect(lines[1]).toEqual({ ts: "2026-11-18T12:00:00.000Z", level: "error", message: "boom" })
  })

  test("a revoked carrier in log data reads as absent instead of dropping the whole data payload", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const log = withFileSink(logger, file, { now: () => Date.UTC(2026, 10, 18, 12, 0, 0) })
    const handle = Proxy.revocable([], {})
    handle.revoke()
    expect(() => log.info("partial", { good: 1, bad: handle.proxy })).not.toThrow()
    const [line] = readFileSync(file, "utf8").trim().split("\n").map((entry) => JSON.parse(entry))
    expect(line.data).toEqual({ good: 1 })
  })

  test("always calls the base logger, even when the file write fails", () => {
    const dir = scratch()
    const { logger, calls } = recordingLogger()
    // A directory as the target path makes appendFileSync throw; the base logger must still see the line.
    const log = withFileSink(logger, dir)
    expect(() => log.warn("still logged", { a: 1 })).not.toThrow()
    expect(calls[0]).toEqual({ level: "warn", message: "still logged", value: { a: 1 } })
    // ...and the sink failure itself reaches the base logger instead of dropping lines silently.
    expect(calls.some((call) => call.level === "warn" && call.message.includes("goal log file write failed"))).toBe(true)
  })

  test("a persistently unwritable target warns once per distinct failure, and a successful write re-arms it", () => {
    const dir = scratch()
    const blocked = join(dir, "goal.log")
    mkdirSync(blocked) // a directory at the target makes every append fail (EISDIR)
    const { logger, calls } = recordingLogger()
    const log = withFileSink(logger, blocked)
    const failureWarnings = (): number => calls.filter((call) => call.message.includes("goal log file write failed")).length
    // The sink runs on every line: the same failure must not warn per line.
    log.info("one")
    log.info("two")
    expect(failureWarnings()).toBe(1)
    // Recovery clears the dedupe memory...
    rmSync(blocked, { recursive: true, force: true })
    log.info("recovered")
    expect(JSON.parse(readFileSync(blocked, "utf8").trim()).message).toBe("recovered")
    // ...so a later failure of the same kind is reported afresh.
    rmSync(blocked, { force: true })
    mkdirSync(blocked)
    log.info("three")
    expect(failureWarnings()).toBe(2)
  })

  test("a throwing base logger for the failure report never breaks the caller", () => {
    const dir = scratch()
    const blocked = join(dir, "goal.log")
    mkdirSync(blocked)
    const logger: Logger = {
      info: () => {},
      warn: () => {
        throw new Error("base logger failed")
      },
      error: () => {},
    }
    const log = withFileSink(logger, blocked)
    expect(() => log.info("still safe")).not.toThrow()
  })

  test("creates a missing parent directory on first write", () => {
    const file = join(scratch(), "nested", "deep", "goal.log")
    const { logger } = recordingLogger()
    withFileSink(logger, file).info("made it")
    expect(JSON.parse(readFileSync(file, "utf8").trim()).message).toBe("made it")
  })

  test("rotates to <file>.1 once the target exceeds maxBytes, replacing any previous .1", () => {
    const file = join(scratch(), "goal.log")
    writeFileSync(file, "x".repeat(2048))
    writeFileSync(`${file}.1`, "stale")
    const { logger } = recordingLogger()
    withFileSink(logger, file, { maxBytes: 1024 }).info("fresh")
    expect(readFileSync(`${file}.1`, "utf8")).toBe("x".repeat(2048))
    const lines = readFileSync(file, "utf8").trim().split("\n")
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] as string).message).toBe("fresh")
  })

  test("a write after a torn last line lands on its own parseable line", () => {
    const file = join(scratch(), "goal.log")
    writeFileSync(file, '{"ts":"2026-11-18T12:00:00.000Z","level":"info","mess')
    const { logger } = recordingLogger()
    withFileSink(logger, file).info("after torn tail")
    const lines = readFileSync(file, "utf8").split("\n")
    expect(lines[0]).toBe('{"ts":"2026-11-18T12:00:00.000Z","level":"info","mess')
    expect(JSON.parse(lines[1] as string).message).toBe("after torn tail")
  })

  test("a file at or under maxBytes is not rotated", () => {
    const file = join(scratch(), "goal.log")
    writeFileSync(file, "small")
    const { logger } = recordingLogger()
    withFileSink(logger, file, { maxBytes: 1024 }).info("appended")
    expect(existsSync(`${file}.1`)).toBe(false)
    expect(readFileSync(file, "utf8").startsWith("small")).toBe(true)
  })

  test("unserializable data (cycles, bigints, Errors) still yields a line and never throws", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const cyclic: Record<string, unknown> = { n: 1n }
    cyclic.self = cyclic
    expect(() => withFileSink(logger, file).error("weird", cyclic)).not.toThrow()
    const line = JSON.parse(readFileSync(file, "utf8").trim())
    expect(line.level).toBe("error")
    expect(line.data.n).toBe("1")
    expect(line.data.self).toBe("[circular]")
    expect(() => withFileSink(logger, file).error("err", { e: new Error("kablam") })).not.toThrow()
    const second = JSON.parse(readFileSync(file, "utf8").trim().split("\n").at(-1) as string)
    expect(second.data.e.message).toBe("kablam")
  })

  test("the default rotation threshold is 5 MiB", () => {
    expect(FILE_LOG_MAX_BYTES).toBe(5 * 1024 * 1024)
  })

  test("writes survive a large value without corrupting the line structure", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    withFileSink(logger, file).info("big", { blob: "y".repeat(100_000) })
    expect(statSync(file).size).toBeGreaterThan(100_000)
    const lines = readFileSync(file, "utf8").trim().split("\n")
    expect(lines).toHaveLength(1) // the 100k payload never cracked the JSONL record into extra lines
    const parsed = JSON.parse(lines[0]!) as { level: string; message: string; data: { blob: string } }
    expect(parsed.level).toBe("info")
    expect(parsed.message).toBe("big")
    expect(parsed.data.blob).toBe("y".repeat(100_000))
  })

  test("a throwing toJSON drops that key without cracking the line", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const partial = { kept: 1, boom: { toJSON: () => { throw new Error("no json form") } } }
    expect(() => withFileSink(logger, file).info("partial", partial)).not.toThrow()
    const line = JSON.parse(readFileSync(file, "utf8").trim()) as { data: Record<string, unknown> }
    expect(line.data).toEqual({ kept: 1 })
  })

  test("a cyclic array encodes its cycle as [circular]", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const arr: unknown[] = [1]
    arr.push(arr)
    withFileSink(logger, file).info("arr", { arr })
    const line = JSON.parse(readFileSync(file, "utf8").trim()) as { data: { arr: unknown[] } }
    expect(line.data.arr[0]).toBe(1)
    expect(line.data.arr[1]).toBe("[circular]")
  })

  test("a shared object at sibling keys encodes fully at each, not as a cycle", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const shared = { x: 1 }
    withFileSink(logger, file).info("shared", { a: shared, b: shared })
    const line = JSON.parse(readFileSync(file, "utf8").trim()) as { data: Record<string, unknown> }
    expect(line.data).toEqual({ a: { x: 1 }, b: { x: 1 } })
  })

  test("a value whose enumeration throws still yields the fallback line", () => {
    const file = join(scratch(), "goal.log")
    const { logger } = recordingLogger()
    const hostile = new Proxy({}, { ownKeys: () => { throw new Error("no keys") } })
    expect(() => withFileSink(logger, file).info("hostile", { hostile })).not.toThrow()
    const line = JSON.parse(readFileSync(file, "utf8").trim()) as { data: unknown }
    expect(line.data).toBe("[unserializable]")
  })

  test("debug lines reach the base logger and the file only when the base has debug", () => {
    const file = join(scratch(), "goal.log")
    const seen: string[] = []
    const debugLogger: Logger = {
      info: () => {},
      warn: () => {},
      error: () => {},
      debug: (message) => void seen.push(message),
    }
    withFileSink(debugLogger, file).debug?.("dbg", { k: 1 })
    expect(seen).toEqual(["dbg"])
    const line = JSON.parse(readFileSync(file, "utf8").trim()) as { level: string }
    expect(line.level).toBe("debug")
    // A base without debug keeps the wrapper without one.
    expect(withFileSink(recordingLogger().logger, file).debug).toBeUndefined()
  })
})
