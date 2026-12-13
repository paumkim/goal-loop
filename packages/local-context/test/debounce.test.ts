import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startWatcher, FS_DEBOUNCE_MS } from "../src/watcher.ts"
import type { ContextEvent } from "../src/events.ts"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe("file watcher", () => {
  test("rapid saves are debounced to one event per path; no contents captured", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-"))
    try {
      mkdirSync(join(root, "sub"), { recursive: true })
      const events: ContextEvent[] = []
      const handle = startWatcher([root], (event) => events.push(event), [], FS_DEBOUNCE_MS)
      const file = join(root, "sub", "a.txt")
      // Burst of rapid saves.
      for (let i = 0; i < 8; i += 1) writeFileSync(file, `content-${i}`)
      await sleep(FS_DEBOUNCE_MS + 250)
      handle.close()
      const forFile = events.filter((e) => JSON.stringify(e.payload).includes("a.txt"))
      expect(forFile.length).toBe(1)
      // kind + metadata present; contents never present
      expect(["create", "change"]).toContain(forFile[0]!.kind)
      expect(forFile[0]!.source).toBe("fs")
      expect(JSON.stringify(forFile[0])).not.toContain("content-3")
      expect(forFile[0]!.ts).toBeGreaterThan(0)
      expect(forFile[0]!.cwd).toBeTruthy()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("create then write within the debounce window coalesces to a create, not a change", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-"))
    try {
      const events: ContextEvent[] = []
      const handle = startWatcher([root], (event) => events.push(event), [], FS_DEBOUNCE_MS)
      const file = join(root, "a.txt")
      writeFileSync(file, "one")
      await sleep(10)
      appendFileSync(file, "two")
      await sleep(FS_DEBOUNCE_MS + 250)
      handle.close()
      const forFile = events.filter((e) => JSON.stringify(e.payload).includes("a.txt"))
      expect(forFile.length).toBe(1)
      expect(forFile[0]!.kind).toBe("create")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("write then replace within the debounce window coalesces to a create, not a change", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-"))
    try {
      const file = join(root, "a.txt")
      writeFileSync(file, "before")
      const events: ContextEvent[] = []
      const handle = startWatcher([root], (event) => events.push(event), [], FS_DEBOUNCE_MS)
      appendFileSync(file, "-more")
      await sleep(10)
      rmSync(file)
      writeFileSync(file, "after")
      await sleep(FS_DEBOUNCE_MS + 250)
      handle.close()
      const forFile = events.filter((e) => JSON.stringify(e.payload).includes("a.txt"))
      expect(forFile.length).toBe(1)
      expect(forFile[0]!.kind).toBe("create")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a beyond-timer-range debounce clamps instead of emitting in ~1ms", async () => {
    // Above 2^31-1 the debounce timer overflows (Bun fires it in ~1ms), so a huge window must hold the event.
    const root = mkdtempSync(join(tmpdir(), "lc-watch-"))
    let handle: ReturnType<typeof startWatcher> | undefined
    try {
      const events: ContextEvent[] = []
      handle = startWatcher([root], (event) => events.push(event), [], Number.MAX_SAFE_INTEGER)
      writeFileSync(join(root, "a.txt"), "one")
      await sleep(300)
      expect(events).toHaveLength(0)
    } finally {
      handle?.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("noise + sensitive + generated paths produce no events", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-"))
    try {
      const events: ContextEvent[] = []
      const handle = startWatcher([root], (event) => events.push(event), [], 50)
      mkdirSync(join(root, "node_modules"), { recursive: true })
      mkdirSync(join(root, ".git"), { recursive: true })
      mkdirSync(join(root, "dist"), { recursive: true })
      writeFileSync(join(root, "node_modules", "x.js"), "x")
      writeFileSync(join(root, ".git", "HEAD"), "x")
      writeFileSync(join(root, "dist", "x.js"), "x")
      writeFileSync(join(root, ".env"), "SECRET=1")
      writeFileSync(join(root, "x.generated.ts"), "x")
      writeFileSync(join(root, "real.ts"), "x")
      await sleep(300)
      handle.close()
      const paths = events.map((e) => JSON.stringify(e.payload))
      expect(paths.some((p) => p.includes("real.ts"))).toBe(true)
      expect(paths.some((p) => p.includes("node_modules"))).toBe(false)
      expect(paths.some((p) => p.includes(".git"))).toBe(false)
      expect(paths.some((p) => p.includes("dist"))).toBe(false)
      expect(paths.some((p) => p.includes(".env"))).toBe(false)
      expect(paths.some((p) => p.includes("x.generated.ts"))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
