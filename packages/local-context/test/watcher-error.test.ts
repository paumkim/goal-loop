import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startWatcher } from "../src/watcher.ts"

/**
 * Raise the watcher's async `error` event the way Node would on a failed watch.
 * `roots[0].watcher` is the live FSWatcher, so emitting on it reaches the real handler.
 */
const emitWatcherError = (watcher: unknown, error: Error): void => {
  ;(watcher as unknown as { emit(event: string, arg: unknown): boolean }).emit("error", error)
}

describe("watcher error reporting", () => {
  test("an async watcher error surfaces through onError with its root and cause", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-error-"))
    try {
      const reported: unknown[] = []
      const failure = new Error("EMFILE: too many open files, watch")
      const handle = startWatcher([root], () => undefined, [], 50, (error) => {
        reported.push(error)
      })
      try {
        emitWatcherError(handle.roots[0]?.watcher, failure)
        expect(reported).toHaveLength(1)
        expect(String(reported[0])).toContain(root)
        expect(String(reported[0])).toContain("EMFILE")
        // The reported error keeps the original failure reachable as its cause.
        expect((reported[0] as { cause?: unknown }).cause).toBe(failure)
      } finally {
        handle.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook does not break the watcher", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-error-"))
    try {
      const handle = startWatcher([root], () => undefined, [], 50, () => {
        throw new Error("hook failed")
      })
      try {
        expect(() => emitWatcherError(handle.roots[0]?.watcher, new Error("EACCES: watch failed"))).not.toThrow()
        expect(handle.roots).toHaveLength(1)
      } finally {
        handle.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("without onError, an async watcher error is written to stderr", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-error-"))
    const originalWrite = process.stderr.write.bind(process.stderr)
    const lines: string[] = []
    try {
      const handle = startWatcher([root], () => undefined, [], 50)
      try {
        process.stderr.write = ((chunk: unknown) => {
          lines.push(String(chunk))
          return true
        }) as typeof process.stderr.write
        emitWatcherError(handle.roots[0]?.watcher, new Error("ENOSPC: watch failed"))
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain("local-context:")
        expect(lines[0]).toContain(root)
        expect(lines[0]).toContain("ENOSPC")
      } finally {
        process.stderr.write = originalWrite
        handle.close()
      }
    } finally {
      process.stderr.write = originalWrite
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a hostile (null-prototype) watcher error still reaches onError as [unprintable value]", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-error-"))
    try {
      const reported: unknown[] = []
      const hostile: unknown = Object.create(null)
      const handle = startWatcher([root], () => undefined, [], 50, (error) => {
        reported.push(error)
      })
      try {
        // String(hostile) throws; rendering must not swallow the report entirely.
        emitWatcherError(handle.roots[0]?.watcher, hostile as Error)
        expect(reported).toHaveLength(1)
        expect(String(reported[0])).toContain(root)
        expect(String(reported[0])).toContain("[unprintable value]")
        expect((reported[0] as { cause?: unknown }).cause).toBe(hostile)
      } finally {
        handle.close()
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("without onError, a hostile watcher error still writes its stderr trace", () => {
    const root = mkdtempSync(join(tmpdir(), "lc-watch-error-"))
    const originalWrite = process.stderr.write.bind(process.stderr)
    const lines: string[] = []
    try {
      const handle = startWatcher([root], () => undefined, [], 50)
      try {
        process.stderr.write = ((chunk: unknown) => {
          lines.push(String(chunk))
          return true
        }) as typeof process.stderr.write
        emitWatcherError(handle.roots[0]?.watcher, Object.create(null) as Error)
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain("local-context: cannot watch")
        expect(lines[0]).toContain(root)
        expect(lines[0]).toContain("[unprintable value]")
      } finally {
        process.stderr.write = originalWrite
        handle.close()
      }
    } finally {
      process.stderr.write = originalWrite
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("a root whose watch throws synchronously is reported and skipped, and the other roots stay watched", () => {
    const base = mkdtempSync(join(tmpdir(), "lc-watch-partial-"))
    const missing = join(base, "does-not-exist")
    const reported: unknown[] = []
    const handle = startWatcher([missing, base], () => undefined, [], 50, (error) => {
      reported.push(error)
    })
    try {
      // The bad root was dropped before it could take the good one down with it.
      expect(handle.roots).toHaveLength(1)
      expect(handle.roots[0]?.root).toBe(base)
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain(missing)
      expect(String(reported[0])).toContain("ENOENT")
      // Nothing has been emitted yet; the counter reads through the getter.
      expect(handle.emitted).toBe(0)
    } finally {
      handle.close()
      rmSync(base, { recursive: true, force: true })
    }
  })

  test("without onError, a synchronously unwatchable root writes the stderr line and is skipped", () => {
    const base = mkdtempSync(join(tmpdir(), "lc-watch-partial-"))
    const missing = join(base, "does-not-exist")
    const originalWrite = process.stderr.write.bind(process.stderr)
    const lines: string[] = []
    try {
      process.stderr.write = ((chunk: unknown) => {
        lines.push(String(chunk))
        return true
      }) as typeof process.stderr.write
      const handle = startWatcher([missing], () => undefined, [], 50)
      try {
        expect(handle.roots).toHaveLength(0)
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain("local-context: cannot watch")
        expect(lines[0]).toContain(missing)
      } finally {
        handle.close()
      }
    } finally {
      process.stderr.write = originalWrite
      rmSync(base, { recursive: true, force: true })
    }
  })
})
