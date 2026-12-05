import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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
      writeFileSync(join(dir, "src", "worker.ts"), "// TODO: add retry logging\n")
      writeFileSync(join(dir, "SPEC.md"), "// TODO: Roman numeral XXXV\n")
      writeFileSync(join(dir, "binary.bin"), Buffer.from([0, 1, 2, 0, 3]))
      execFileSync("git", ["add", "."], { cwd: dir })

      const collected = collectTrackedTextFiles(dir)
      expect(collected.map((entry) => entry.path).sort()).toEqual(["src/worker.ts"])

      const result = triageTrackedFiles(dir)
      expect(result.beforeCount).toBe(1)
      expect(result.afterCount).toBe(1)
      expect(result.candidates[0]?.path).toBe("src/worker.ts")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
