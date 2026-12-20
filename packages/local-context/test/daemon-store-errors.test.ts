import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "node:net"
import { Database } from "bun:sqlite"
import { startDaemon } from "../src/daemon.ts"
import { SOCKET_LINE_MAX_BYTES } from "../src/limits.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const sendLine = (socketPath: string, line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => socket.write(`${line}\n`, () => socket.end()))
    socket.on("error", reject)
    socket.on("close", () => resolve())
  })

/** One open connection: write chunks in order, each flushed before the next, and close on demand. */
const openConnection = (socketPath: string): Promise<{ write: (chunk: string) => Promise<void>; end: () => Promise<void> }> =>
  new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => {
      resolve({
        write: (chunk) => new Promise((done) => { socket.write(chunk, () => done()) }),
        end: () =>
          new Promise((done) => {
            socket.on("close", () => done())
            socket.end()
          }),
      })
    })
    socket.on("error", reject)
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

  test("without onError, a hostile (null-prototype) rejected insert still writes its stderr trace", async () => {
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
      // String(Object.create(null)) throws; the fence must not swallow the trace entirely.
      daemon.store.enqueue = () => Promise.reject(Object.create(null))
      await sendLine(socketPath, shellLine("dropped-event"))
      await waitFor(() => stderrLines.some((line) => line.includes("[unprintable value]")))
      expect(stderrLines.some((line) => line.includes("local-context: event insert failed: [unprintable value]"))).toBe(true)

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

  test("an overlong line is dropped whole: its tail never parses as an event, and the next line lands", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-insert-"))
    const socketPath = join(dir, "shell.sock")
    const dbPath = join(dir, "context.db")
    const errors: unknown[] = []
    const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [], onError: (error) => { errors.push(error) } })
    let stopped = false
    try {
      const connection = await openConnection(socketPath)
      // One line, one connection: past the buffer cap, with no newline yet.
      await connection.write(" ".repeat(SOCKET_LINE_MAX_BYTES * 4 + 100))
      await waitFor(() => errors.length === 1)
      expect(String(errors[0])).toContain("exceeded")
      // Before the fix the retained tail parsed as an event, so the drop cleaned nothing.
      await connection.write(`${shellLine("tail-event")}\n`)
      await connection.write(`${shellLine("kept-event")}\n`)
      await connection.end()
      await sleep(150)
      // `accepted` counts only what the store took: the overlong tail and its line are both gone.
      expect(daemon.accepted).toBe(1)
      await daemon.stop()
      stopped = true
      expect(eventCount(dbPath)).toBe(1)
      expect(errors).toHaveLength(1)
    } finally {
      if (!stopped) await daemon.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("the socket line cap counts UTF-8 bytes instead of UTF-16 code units", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-insert-"))
    const socketPath = join(dir, "shell.sock")
    const dbPath = join(dir, "context.db")
    const errors: unknown[] = []
    const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [], onError: (error) => { errors.push(error) } })
    let stopped = false
    try {
      const overlong = JSON.stringify({ cmd: "dropped-event", pad: "é".repeat(40_000) })
      expect(overlong.length).toBeLessThan(SOCKET_LINE_MAX_BYTES)
      expect(Buffer.byteLength(overlong, "utf8")).toBeGreaterThan(SOCKET_LINE_MAX_BYTES)
      await sendLine(socketPath, overlong)
      await waitFor(() => errors.length === 1)
      expect(String(errors[0])).toContain("exceeded")
      expect(daemon.accepted).toBe(0)

      await sendLine(socketPath, shellLine("kept-event"))
      await waitFor(() => daemon.accepted === 1)
      await daemon.stop()
      stopped = true
      expect(eventCount(dbPath)).toBe(1)
      expect(errors).toHaveLength(1)
    } finally {
      if (!stopped) await daemon.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
