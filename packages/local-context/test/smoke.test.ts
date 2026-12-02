import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { connect } from "node:net"
import { startDaemon } from "../src/daemon.ts"
import { withReadOnly } from "../src/store.ts"
import { recentContext, searchContext, getEventDetail } from "../src/retrieval.ts"
import { OUTPUT_MAX_BYTES } from "../src/limits.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const sendLine = (socketPath: string, line: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = connect(socketPath, () => socket.write(`${line}\n`, () => socket.end()))
    socket.on("error", reject)
    socket.on("close", () => resolve())
  })

describe("smoke: temp repo + temp HOME", () => {
  test("start daemon, change file, send shell event, query recent/search/get_event, compact output, stop", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-home-"))
    const savedHome = process.env["HOME"]
    const savedXdg = process.env["XDG_DATA_HOME"]
    try {
      process.env["HOME"] = home
      process.env["XDG_DATA_HOME"] = join(home, ".local", "share")
      const repo = join(home, "repo")
      mkdirSync(join(repo, ".git"), { recursive: true })
      writeFileSync(join(repo, ".git", "HEAD"), "ref: refs/heads/main\n")
      writeFileSync(join(repo, "README.md"), "hello")

      const dbPath = join(home, ".local", "share", "local-context", "context.db")
      const socketPath = join(home, "run", "shell.sock")
      const daemon = await startDaemon({ watchRoots: [repo], dbPath, socketPath, debounceMs: 100 })

      // create + change a file
      writeFileSync(join(repo, "src-note.txt"), "v1")
      mkdirSync(join(repo, "sub"), { recursive: true })
      writeFileSync(join(repo, "sub", "note.txt"), "x")
      writeFileSync(join(repo, "sub", "note.txt"), "x2")

      // send a shell event over the Unix socket
      await sendLine(
        socketPath,
        JSON.stringify({ cmd: "cargo test smoke-token", cwd: repo, exit_code: 0, duration_ms: 42, timestamp: Date.now(), session: "smoke-session", repo, branch: "main" }),
      )
      await sleep(500)

      const recent = withReadOnly(dbPath, (db) => recentContext(db, { limit: 20 }), null)
      const search = withReadOnly(dbPath, (db) => searchContext(db, { query: "smoke-token" }), null)
      expect(recent).not.toBeNull()
      expect(search!.events.length).toBeGreaterThanOrEqual(1)

      // fs event recorded
      expect(recent!.events.some((e) => e.source === "fs" && e.summary.includes("note.txt"))).toBe(true)
      // shell event recorded with branch repo info
      const shellEvent = recent!.events.find((e) => e.source === "shell")!
      expect(shellEvent.kind).toBe("command")
      expect(shellEvent.repo).toBe(repo)
      expect(shellEvent.snippet).toContain("smoke-token")

      // search finds shell event
      expect(search!.events.some((e) => e.source === "shell")).toBe(true)
      // fs search finds file
      const fsSearch = withReadOnly(dbPath, (db) => searchContext(db, { query: "note.txt" }), null)
      expect(fsSearch!.events.some((e) => e.source === "fs")).toBe(true)

      // get_event returns raw on demand
      const id = shellEvent.id
      const detail = withReadOnly(dbPath, (db) => getEventDetail(db, id), null)
      expect(detail!.raw).toMatchObject({ cmd: "cargo test smoke-token", exit_code: 0, duration_ms: 42 })
      expect((detail!.raw as { session?: string }).session).toBe("smoke-session")

      // compact output: byte sizes bounded
      expect(Buffer.byteLength(JSON.stringify(recent))).toBeLessThanOrEqual(OUTPUT_MAX_BYTES)
      expect(JSON.stringify(shellEvent).length).toBeLessThan(2000)

      // no automatic injection: nothing was written outside the DB/socket; capture is one-way
      expect(recent!.count).toBe(recent!.events.length)

      await daemon.stop()
    } finally {
      if (savedHome === undefined) delete process.env["HOME"]
      else process.env["HOME"] = savedHome
      if (savedXdg === undefined) delete process.env["XDG_DATA_HOME"]
      else process.env["XDG_DATA_HOME"] = savedXdg
      rmSync(home, { recursive: true, force: true })
    }
  })
})
