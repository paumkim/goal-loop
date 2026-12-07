import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadConfig } from "../src/config.ts"
import { startDaemon } from "../src/daemon.ts"

const tempDir = (): string => mkdtempSync(join(tmpdir(), "lc-config-errors-"))

describe("loadConfig failures", () => {
  test("malformed JSON config falls back to defaults but reports through onError", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "config.json")
      writeFileSync(path, "{ not json")
      const errors: unknown[] = []
      expect(loadConfig(path, (error) => errors.push(error))).toEqual({})
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain("JSON")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a parseable config with a non-object root falls back to defaults but reports through onError", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "config.json")
      for (const raw of ['["/tmp"]', '"/tmp"', "42", "null"]) {
        writeFileSync(path, raw)
        const errors: unknown[] = []
        expect(loadConfig(path, (error) => errors.push(error))).toEqual({})
        expect(errors).toHaveLength(1)
        expect(String(errors[0])).toContain("local-context config has invalid shape")
      }
      // A throwing hook is fenced off for the shape branch too.
      writeFileSync(path, '["/tmp"]')
      expect(loadConfig(path, () => { throw new Error("reporter exploded") })).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a missing config file stays silent, like an absent config always has", () => {
    const dir = tempDir()
    try {
      const errors: unknown[] = []
      expect(loadConfig(join(dir, "absent.json"), (error) => errors.push(error))).toEqual({})
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a config path under a regular file proves absence (ENOTDIR) and stays silent", () => {
    const dir = tempDir()
    try {
      const fileAsDir = join(dir, "not-a-dir")
      writeFileSync(fileAsDir, "")
      const errors: unknown[] = []
      expect(loadConfig(join(fileAsDir, "config.json"), (error) => errors.push(error))).toEqual({})
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an unreadable config (non-ENOENT) falls back to defaults but reports through onError", () => {
    const dir = tempDir()
    try {
      // A directory where the config file should be: readFileSync fails with EISDIR, not ENOENT.
      const errors: unknown[] = []
      expect(loadConfig(dir, (error) => errors.push(error))).toEqual({})
      expect(errors).toHaveLength(1)
      expect((errors[0] as { code?: unknown }).code).toBe("EISDIR")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook cannot break the config read", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "config.json")
      writeFileSync(path, "{ not json")
      const config = loadConfig(path, () => {
        throw new Error("reporter exploded")
      })
      expect(config).toEqual({})
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an invalid redactPatterns entry reports but keeps watchRoots and valid patterns", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "config.json")
      writeFileSync(path, JSON.stringify({ watchRoots: ["/tmp/watched"], redactPatterns: ["(", "secret-\\d+"] }))
      const errors: unknown[] = []
      const config = loadConfig(path, (error) => errors.push(error))
      expect(config.watchRoots).toEqual(["/tmp/watched"])
      expect(config.redactPatterns).toHaveLength(1)
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain("Invalid regular expression")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("wrong-shaped fields report once per field and valid siblings still apply", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "config.json")
      // Non-array fields previously read as unset: no roots watched, no redaction, no trace.
      writeFileSync(path, JSON.stringify({ watchRoots: "/tmp/watched", redactPatterns: "secret-\\d+" }))
      const errors: unknown[] = []
      const config = loadConfig(path, (error) => errors.push(error))
      expect(config.watchRoots).toBeUndefined()
      expect(config.redactPatterns).toEqual([])
      expect(errors).toHaveLength(2)
      expect(String(errors[0])).toContain("watchRoots must be an array")
      expect(String(errors[1])).toContain("redactPatterns must be an array")
      // Non-string/empty entries inside arrays salvage-filter behind one report per field.
      writeFileSync(path, JSON.stringify({ watchRoots: ["/tmp/watched", 42, ""], redactPatterns: [42, "secret-\\d+", null] }))
      const salvaged = loadConfig(path, (error) => errors.push(error))
      expect(salvaged.watchRoots).toEqual(["/tmp/watched"])
      expect(salvaged.redactPatterns).toHaveLength(1)
      expect(errors).toHaveLength(4)
      expect(String(errors[2])).toContain("watchRoots has 2 invalid entries dropped")
      expect(String(errors[3])).toContain("redactPatterns has 2 invalid entries dropped")
      // Absent fields stay silent; a throwing hook is fenced off for the field branch too.
      writeFileSync(path, "{}")
      expect(loadConfig(path, (error) => errors.push(error)).watchRoots).toBeUndefined()
      expect(errors).toHaveLength(4)
      writeFileSync(path, JSON.stringify({ watchRoots: "/tmp" }))
      expect(loadConfig(path, () => { throw new Error("reporter exploded") }).watchRoots).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a valid config parses watchRoots and redactPatterns without reporting", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "config.json")
      writeFileSync(path, JSON.stringify({ watchRoots: ["/tmp/watched"], redactPatterns: ["secret-\\d+"] }))
      const errors: unknown[] = []
      const config = loadConfig(path, (error) => errors.push(error))
      expect(config.watchRoots).toEqual(["/tmp/watched"])
      expect(config.redactPatterns).toHaveLength(1)
      expect(errors).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("daemon config load failures", () => {
  test("a malformed config at startup is reported via onError and the daemon still starts", async () => {
    const dir = tempDir()
    const configFile = join(dir, "config.json")
    writeFileSync(configFile, "{ not json")
    const previous = process.env.LOCAL_CONTEXT_CONFIG
    process.env.LOCAL_CONTEXT_CONFIG = configFile
    let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined
    try {
      const errors: unknown[] = []
      daemon = await startDaemon({
        socketPath: join(dir, "shell.sock"),
        dbPath: join(dir, "context.db"),
        watchRoots: [],
        onError: (error) => errors.push(error),
      })
      expect(errors).toHaveLength(1)
      expect(String(errors[0])).toContain("JSON")
    } finally {
      if (daemon) await daemon.stop()
      if (previous === undefined) delete process.env.LOCAL_CONTEXT_CONFIG
      else process.env.LOCAL_CONTEXT_CONFIG = previous
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
