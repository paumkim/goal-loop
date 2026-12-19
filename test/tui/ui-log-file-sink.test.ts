/**
 * The TUI log line honors the same opt-in file sink as the server logger (`GOAL_LOOP_LOG_FILE`):
 * the host swallows console output, so a UI error must still leave a JSONL record when the
 * variable is set, while the console line itself keeps the raw error object.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { logUiError } from "../../src/tui/app-helpers.ts"

describe("logUiError file sink", () => {
  const originalFile = process.env.GOAL_LOOP_LOG_FILE
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "goal-loop-ui-log-"))
    process.env.GOAL_LOOP_LOG_FILE = join(dir, "plugin.jsonl")
  })

  afterEach(() => {
    if (originalFile === undefined) delete process.env.GOAL_LOOP_LOG_FILE
    else process.env.GOAL_LOOP_LOG_FILE = originalFile
    rmSync(dir, { recursive: true, force: true })
  })

  /** console.error's arguments; captured inside the mock because a restore clears the spy's own calls. */
  const captureConsoleError = (where: string, error: unknown): unknown[][] => {
    const calls: unknown[][] = []
    const consoleError = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      calls.push(args)
    })
    try {
      logUiError(where, error)
    } finally {
      consoleError.mockRestore()
    }
    return calls
  }

  test("an error line is mirrored as JSONL and the console keeps the raw error", () => {
    const error = new Error("boom")
    const [call] = captureConsoleError("open tab failed", error)
    expect(call?.[0]).toBe("goal-loop: open tab failed")
    expect(call?.[1]).toBe(error)

    const file = process.env.GOAL_LOOP_LOG_FILE!
    const [line] = readFileSync(file, "utf8").trim().split("\n")
    const record = JSON.parse(line!) as { ts: string; level: string; message: string; data: { error: string } }
    expect(record.level).toBe("error")
    expect(record.message).toBe("open tab failed")
    expect(record.data.error).toBe("Error: boom")
    expect(Number.isNaN(Date.parse(record.ts))).toBe(false)
  })

  test("a blank or unset variable writes nothing and the console still gets the line", () => {
    for (const logFile of [undefined, "   "]) {
      if (logFile === undefined) delete process.env.GOAL_LOOP_LOG_FILE
      else process.env.GOAL_LOOP_LOG_FILE = logFile
      expect(captureConsoleError("poll failed", new Error("nope"))).toHaveLength(1)
      expect(existsSync(join(dir, "plugin.jsonl"))).toBe(false)
    }
  })
})
