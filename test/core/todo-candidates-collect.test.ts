import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  collectTrackedTextFiles,
  triageTrackedFiles,
} from "../../src/core/telemetry/todo-candidates.ts"

describe("collectTrackedTextFiles / triageTrackedFiles", () => {
  test("skips binary and excluded tracked paths", () => {
    const dir = mkdtempSync(join(tmpdir(), "todo-triage-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      mkdirSync(join(dir, "src"), { recursive: true })
      mkdirSync(join(dir, "script", "diag"), { recursive: true })
      writeFileSync(join(dir, "src", "worker.ts"), "// TODO: add retry logging\n")
      writeFileSync(join(dir, "SPEC.md"), "// TODO: Roman numeral XXXV\n")
      writeFileSync(join(dir, "script", "diag", "check.ts"), "// TODO: widen the tracked-file scan\n")
      writeFileSync(join(dir, "script", "diag", "backlog-harvest.ts"), "// TODO: the triage definition is not debt\n")
      writeFileSync(join(dir, "binary.bin"), Buffer.from([0, 1, 2, 0, 3]))
      execFileSync("git", ["add", "."], { cwd: dir })

      const collected = collectTrackedTextFiles(dir)
      expect(collected.map((entry) => entry.path).sort()).toEqual(["script/diag/check.ts", "src/worker.ts"])

      const result = triageTrackedFiles(dir)
      expect(result.beforeCount).toBe(2)
      expect(result.afterCount).toBe(2)
      expect(result.candidates.map((candidate) => candidate.path).sort()).toEqual(["script/diag/check.ts", "src/worker.ts"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("an unreadable tracked file is reported through onError and skipped; the rest still collect", () => {
    // A directory in place of a tracked file (EISDIR) previously folded to a silent skip, so the
    // audit/harvest undercounted with no trace. Tracked files are enumerated by git, so a missing
    // one (deleted from the worktree) is reported too — unlike a journal/config that may not exist yet.
    const dir = mkdtempSync(join(tmpdir(), "todo-triage-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(join(dir, "src", "worker.ts"), "// TODO: add retry logging for transient failures\n")
      writeFileSync(join(dir, "src", "other.ts"), "// TODO: surface the queue depth in status output\n")
      execFileSync("git", ["add", "."], { cwd: dir })

      rmSync(join(dir, "src", "worker.ts"))
      mkdirSync(join(dir, "src", "worker.ts"))

      const reported: unknown[] = []
      const onError = (error: unknown) => {
        reported.push(error)
      }
      const collected = collectTrackedTextFiles(dir, onError)
      expect(collected.map((entry) => entry.path)).toEqual(["src/other.ts"])
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("EISDIR")
      expect(String(reported[0])).toContain(join("src", "worker.ts"))

      const result = triageTrackedFiles(dir, onError)
      expect(result.afterCount).toBe(1)
      expect(result.candidates[0]?.path).toBe("src/other.ts")
      expect(reported).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a tracked file deleted from the worktree is reported through onError", () => {
    const dir = mkdtempSync(join(tmpdir(), "todo-triage-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(join(dir, "src", "worker.ts"), "// TODO: add retry logging for transient failures\n")
      execFileSync("git", ["add", "."], { cwd: dir })

      rmSync(join(dir, "src", "worker.ts"))

      const reported: unknown[] = []
      const collected = collectTrackedTextFiles(dir, (error) => {
        reported.push(error)
      })
      expect(collected).toEqual([])
      expect(reported).toHaveLength(1)
      expect(String(reported[0])).toContain("ENOENT")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("a throwing onError hook does not break the collect", () => {
    const dir = mkdtempSync(join(tmpdir(), "todo-triage-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      mkdirSync(join(dir, "src"), { recursive: true })
      writeFileSync(join(dir, "src", "worker.ts"), "// TODO: add retry logging for transient failures\n")
      writeFileSync(join(dir, "src", "other.ts"), "// TODO: surface the queue depth in status output\n")
      execFileSync("git", ["add", "."], { cwd: dir })

      rmSync(join(dir, "src", "worker.ts"))
      mkdirSync(join(dir, "src", "worker.ts"))

      const collected = collectTrackedTextFiles(dir, () => {
        throw new Error("hook failed")
      })
      expect(collected.map((entry) => entry.path)).toEqual(["src/other.ts"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("never reads a tracked symlink out of the repository", () => {
    const outside = mkdtempSync(join(tmpdir(), "todo-outside-"))
    const dir = mkdtempSync(join(tmpdir(), "todo-triage-"))
    try {
      execFileSync("git", ["init", "-q"], { cwd: dir })
      writeFileSync(join(outside, "secret.ts"), "// TODO: leak the host secret value\n")
      symlinkSync(join(outside, "secret.ts"), join(dir, "leak.ts"))
      writeFileSync(join(dir, "src.ts"), "// TODO: keep the in-tree marker\n")
      execFileSync("git", ["add", "."], { cwd: dir })

      const collected = collectTrackedTextFiles(dir)
      expect(collected.map((entry) => entry.path)).toEqual(["src.ts"])
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })
})
