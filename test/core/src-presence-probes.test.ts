/**
 * ENOTDIR proves absence beside ENOENT: a path under a regular file cannot exist, so
 * best-effort readers that stay silent for a missing file must stay silent there too
 * instead of reporting a spurious failure on every read. Genuinely unreadable paths
 * (ELOOP/EACCES/EISDIR) still report — repository code keeps that loud path pinned.
 */
import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readHostBackground } from "../../src/agents/config.ts"
import { readAdvancementLedger } from "../../src/core/coordinator/advancement-ledger.ts"
import { readCoordinatorState } from "../../src/core/coordinator/coordinator-wait.ts"
import { createGoalMirror } from "../../src/core/judging/mirror.ts"
import { readLoggedTerminalGoalIDs, readLearningEntriesTail, readRecentLearnings } from "../../src/core/telemetry/learning-log.ts"

const scratchDirs: string[] = []
afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A regular file used as a path component: reads beneath it fail with ENOTDIR on any uid. */
function pathUnderRegularFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-src-presence-"))
  scratchDirs.push(dir)
  const fileAsDir = join(dir, "not-a-dir")
  writeFileSync(fileAsDir, "")
  return join(fileAsDir, "child.json")
}

/** A self-referential symlink: reads through it fail with ELOOP, which never proves absence. */
function pathThroughSymlinkLoop(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-src-presence-"))
  scratchDirs.push(dir)
  symlinkSync("loop", join(dir, "loop"))
  return join(dir, "loop", "child.json")
}

describe("ENOTDIR proves absence for best-effort readers", () => {
  test("learning journal readers stay silent and empty", () => {
    const target = pathUnderRegularFile()
    const errors: unknown[] = []
    const onError = (error: unknown): void => {
      errors.push(error)
    }
    expect(readLoggedTerminalGoalIDs(target, onError).size).toBe(0)
    expect(readLearningEntriesTail(target, 1024, onError)).toEqual([])
    expect(readRecentLearnings(target, 6, onError)).toEqual([])
    expect(errors).toEqual([])
  })

  test("host background config reader stays silent and unset", () => {
    const errors: unknown[] = []
    const settings = readHostBackground({
      paths: [pathUnderRegularFile()],
      onError: (error) => errors.push(error),
    })
    expect(settings).toEqual({ subagent: undefined, shell: undefined })
    expect(errors).toEqual([])
  })

  test("advancement ledger reader stays silent and empty", async () => {
    const errors: unknown[] = []
    const records = await readAdvancementLedger(pathUnderRegularFile(), (error) => errors.push(error))
    expect(records).toEqual([])
    expect(errors).toEqual([])
  })

  test("coordinator state reader stays silent and undefined", async () => {
    const errors: unknown[] = []
    const state = await readCoordinatorState(pathUnderRegularFile(), (error) => errors.push(error))
    expect(state).toBeUndefined()
    expect(errors).toEqual([])
  })

  test("goal mirror read stays silent for a proved-absent mirror", () => {
    const originalWarn = console.warn
    const warnings: unknown[] = []
    console.warn = (...args: unknown[]): void => {
      warnings.push(args)
    }
    try {
      const mirror = createGoalMirror(join(pathUnderRegularFile(), "..", "mirror"))
      expect(mirror.read("ses_x")).toBeUndefined()
    } finally {
      console.warn = originalWarn
    }
    expect(warnings).toEqual([])
  })

  test("an unreadable path never reads as absent: ELOOP still reports", async () => {
    const target = pathThroughSymlinkLoop()
    const ledgerErrors: unknown[] = []
    expect(await readAdvancementLedger(target, (error) => ledgerErrors.push(error))).toEqual([])
    expect(ledgerErrors).toHaveLength(1)
    const stateErrors: unknown[] = []
    expect(await readCoordinatorState(target, (error) => stateErrors.push(error))).toBeUndefined()
    expect(stateErrors).toHaveLength(1)
    const configErrors: unknown[] = []
    expect(readHostBackground({ paths: [target], onError: (error) => configErrors.push(error) })).toEqual({ subagent: undefined, shell: undefined })
    expect(configErrors).toHaveLength(1)
  })
})
