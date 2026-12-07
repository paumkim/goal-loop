import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "node:net"
import { Database } from "bun:sqlite"
import { startDaemon } from "../src/daemon.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const sendLine = (socketPath: string, line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => socket.write(`${line}\n`, () => socket.end()))
    socket.on("error", reject)
    socket.on("close", () => resolve())
  })

const waitFor = async (condition: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await sleep(10)
  if (!condition()) throw new Error("timed out waiting for condition")
}

const eventCount = (dbPath: string): number => {
  const db = new Database(dbPath)
  try {
    return (db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n
  } finally {
    db.close()
  }
}

const shellLine = (cmd: string): string => JSON.stringify({ cmd, cwd: "/tmp" })

describe("daemon event insert failures", () => {
  test("a rejected insert is reported via onError, drops only that event, and capture continues", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-insert-"))
    const socketPath = join(dir, "shell.sock")
    const dbPath = join(dir, "context.db")
    const errors: unknown[] = []
    const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [], onError: (error) => { errors.push(error) } })
    let stopped = false
    try {
      const realEnqueue = daemon.store.enqueue.bind(daemon.store)
      daemon.store.enqueue = () => Promise.reject(new Error("disk full (test)"))
      await sendLine(socketPath, shellLine("dropped-event"))
      await waitFor(() => errors.length === 1)
      expect(String(errors[0])).toContain("disk full (test)")

      // Only the failed event is lost: the next insert lands and the daemon keeps serving.
      daemon.store.enqueue = realEnqueue
      await sendLine(socketPath, shellLine("kept-event"))
      await sleep(150)
      await daemon.stop()
      stopped = true
      expect(eventCount(dbPath)).toBe(1)
      expect(errors).toHaveLength(1)
    } finally {
      if (!stopped) await daemon.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("without onError, a rejected insert writes the default stderr line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-insert-"))
    const socketPath = join(dir, "shell.sock")
    const dbPath = join(dir, "context.db")
    const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [] })
    let stopped = false
    const stderrLines: string[] = []
    const originalWrite = process.stderr.write.bind(process.stderr)
    const stderrTarget = process.stderr as unknown as { write: (chunk: unknown) => boolean }
    stderrTarget.write = (chunk: unknown) => {
      stderrLines.push(String(chunk))
      return true
    }
    try {
      daemon.store.enqueue = () => Promise.reject(new Error("disk full (test)"))
      await sendLine(socketPath, shellLine("dropped-event"))
      await waitFor(() => stderrLines.some((line) => line.includes("event insert failed")))
      expect(stderrLines.some((line) => line.includes("local-context: event insert failed: Error: disk full (test)"))).toBe(true)

      await daemon.stop()
      stopped = true
      expect(eventCount(dbPath)).toBe(0)
    } finally {
      stderrTarget.write = originalWrite as (chunk: unknown) => boolean
      if (!stopped) await daemon.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a throwing onError reporter does not take capture down", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-insert-"))
    const socketPath = join(dir, "shell.sock")
    const dbPath = join(dir, "context.db")
    let reports = 0
    const daemon = await startDaemon({
      socketPath,
      dbPath,
      watchRoots: [],
      onError: () => {
        reports += 1
        throw new Error("reporter exploded")
      },
    })
    let stopped = false
    try {
      const realEnqueue = daemon.store.enqueue.bind(daemon.store)
      daemon.store.enqueue = () => Promise.reject(new Error("disk full (test)"))
      await sendLine(socketPath, shellLine("dropped-event"))
      await waitFor(() => reports === 1)

      daemon.store.enqueue = realEnqueue
      await sendLine(socketPath, shellLine("kept-event"))
      await sleep(150)
      await daemon.stop()
      stopped = true
      expect(eventCount(dbPath)).toBe(1)
      expect(reports).toBe(1)
    } finally {
      if (!stopped) await daemon.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("invalid and overlong socket lines are dropped with one deduped trace each, never the raw line", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-insert-"))
    const socketPath = join(dir, "shell.sock")
    const dbPath = join(dir, "context.db")
    const errors: unknown[] = []
    const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [], onError: (error) => { errors.push(error) } })
    let stopped = false
    try {
      await sendLine(socketPath, "not json SECRET_TOKEN_XYZ")
      await waitFor(() => errors.length === 1)
      expect(String(errors[0])).toContain("did not normalize")
      expect(String(errors[0])).not.toContain("SECRET_TOKEN_XYZ")
      // A second garbage line is the same kind: dropped, but not reported again.
      await sendLine(socketPath, "still not json")
      await sleep(150)
      expect(errors).toHaveLength(1)

      await sendLine(socketPath, "x".repeat(70_000))
      await waitFor(() => errors.length === 2)
      expect(String(errors[1])).toContain("exceeded")

      // Capture continues: a valid event after the drops still lands.
      await sendLine(socketPath, shellLine("kept-event"))
      await sleep(150)
      await daemon.stop()
      stopped = true
      expect(eventCount(dbPath)).toBe(1)
      expect(errors).toHaveLength(2)
    } finally {
      if (!stopped) await daemon.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
