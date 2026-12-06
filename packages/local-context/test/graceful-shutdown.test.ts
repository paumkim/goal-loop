import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs"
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

describe("graceful shutdown + safe recreation", () => {
  test("stop drains writer, closes db, removes socket; restart re-binds safely", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-"))
    try {
      const socketPath = join(dir, "run", "shell.sock")
      const dbPath = join(dir, "data", "context.db")
      const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [] })
      await sendLine(socketPath, JSON.stringify({ cmd: "ls", cwd: "/tmp" }))
      await sleep(150)
      await daemon.stop()
      expect(existsSync(socketPath)).toBe(false)
      expect(daemon.store.pendingWrites).toBe(0)

      // DB is closed but complete on disk.
      const db = new Database(dbPath)
      const count = (db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n
      db.close()
      expect(count).toBe(1)

      // Stale socket handling: start again at the same path.
      writeFileSync(socketPath, "stale") // simulate crash leftover... will be replaced
      const restarted = await startDaemon({ socketPath, dbPath, watchRoots: [] })
      await sendLine(socketPath, JSON.stringify({ cmd: "pwd", cwd: "/tmp" }))
      await sleep(150)
      await restarted.stop()
      const db2 = new Database(dbPath)
      expect((db2.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(2)
      db2.close()
      expect(existsSync(socketPath)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("invalid socket lines are ignored; daemon keeps working", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-"))
    try {
      const socketPath = join(dir, "shell.sock")
      const dbPath = join(dir, "context.db")
      const daemon = await startDaemon({ socketPath, dbPath, watchRoots: [] })
      await sendLine(socketPath, "not json at all")
      await sendLine(socketPath, JSON.stringify({ no_cmd: true }))
      await sendLine(socketPath, "")
      await sendLine(socketPath, JSON.stringify({ cmd: "ls", cwd: "/tmp" }))
      await sleep(150)
      await daemon.stop()
      const db = new Database(dbPath)
      expect((db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(1)
      db.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a live daemon is not replaced: a second start refuses and the running socket keeps serving", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lc-daemon-"))
    try {
      const socketPath = join(dir, "shell.sock")
      const dbPath = join(dir, "context.db")
      const first = await startDaemon({ socketPath, dbPath, watchRoots: [] })

      // The old behavior unlinked the live socket here and silently took over the path.
      await expect(startDaemon({ socketPath, dbPath, watchRoots: [] })).rejects.toThrow(/already running/)

      // The refused start must not have unlinked the live socket: telemetry still lands.
      await sendLine(socketPath, JSON.stringify({ cmd: "still-live", cwd: "/tmp" }))
      await sleep(150)
      await first.stop()
      expect(existsSync(socketPath)).toBe(false)

      const db = new Database(dbPath)
      expect((db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n).toBe(1)
      db.close()

      // A clean stop still allows safe recreation at the same path.
      const second = await startDaemon({ socketPath, dbPath, watchRoots: [] })
      await second.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
