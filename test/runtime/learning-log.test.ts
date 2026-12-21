import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { parseLearningEntries, readLearningEntriesTail } from "../../src/core/telemetry/learning-log.ts"

/** One well-formed journal line of the on-disk schema. */
const entryLine = (goalID: string): string =>
  JSON.stringify({ version: 1, kind: "goal_terminal", ts: "2026-01-01T00:00:00.000Z", sessionID: "s", goalID, condition: "c", lesson: "l" })

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe("learning-log readers", () => {
  test("parseLearningEntries reports malformed/non-object lines once and fences a throwing hook", () => {
    const valid = entryLine("done")
    const text = [valid, "{bad", "42", "[]", JSON.stringify({ kind: "future_kind", ts: "2026-01-01T00:00:00.000Z" })].join("\n")
    const reported: unknown[] = []
    const entries = parseLearningEntries(text, (error) => {
      reported.push(error)
    })
    expect(entries).toHaveLength(1)
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("learning journal has invalid shape: 3 malformed line(s)")
    expect(parseLearningEntries(text, () => {
      throw new Error("hook failed")
    })).toHaveLength(1)
    expect(parseLearningEntries(text)).toHaveLength(1) // no callback: silent as before
  })

  test("the tail reader traces malformed lines once through onError", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-shape-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    await Bun.write(file, [entryLine("done"), "{bad", "42"].join("\n") + "\n")
    const tailReported: unknown[] = []
    expect(readLearningEntriesTail(file, undefined, (error) => {
      tailReported.push(error)
    })).toHaveLength(1)
    expect(tailReported).toHaveLength(1)
    expect(String(tailReported[0])).toContain("learning journal has invalid shape: 2 malformed line(s)")
  })

  test("readLearningEntriesTail reads only complete tail lines and falls back for small files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-tail-"))
    dirs.push(dir)
    const file = join(dir, "learnings.jsonl")
    const { writeFile } = await import("node:fs/promises")
    const line = (i: number) => `${JSON.stringify({ version: 1, kind: "turn_verdict", ts: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`, sessionID: "s", goalID: "g", condition: "c", lesson: `lesson-${i}` })}\n`
    let text = ""
    for (let i = 0; i < 100; i++) text += line(i)
    await writeFile(file, text)
    // File smaller than the window → full read, all entries.
    expect(readLearningEntriesTail(file).length).toBe(100)
    expect(readLearningEntriesTail(file)[0]).toMatchObject({ lesson: "lesson-0" })
    // Tiny window → only complete lines inside it; the partial first line is dropped, the last line survives.
    const tail = readLearningEntriesTail(file, 400)
    expect(tail.length).toBeGreaterThan(0)
    expect(tail.length).toBeLessThan(100)
    expect(tail.at(-1)).toMatchObject({ lesson: "lesson-99" })
    for (const entry of tail) expect((entry as { lesson?: string }).lesson).toMatch(/^lesson-\d+$/)
    // A complete final JSON record is valid JSONL even without a terminating newline.
    await writeFile(file, text.slice(0, -1))
    expect(readLearningEntriesTail(file, 400).at(-1)).toMatchObject({ lesson: "lesson-99" })
    // A partial trailing line from a concurrent append is ignored.
    await writeFile(file, text + '{"version":1,"kind":"turn_verdict"')
    const tail2 = readLearningEntriesTail(file, 400)
    for (const entry of tail2) expect((entry as { lesson?: string }).lesson).toMatch(/^lesson-\d+$/)
    // Bad paths fail closed.
    expect(readLearningEntriesTail(undefined)).toEqual([])
    expect(readLearningEntriesTail(join(dir, "missing.jsonl"))).toEqual([])
  })

  test("a non-missing tail-read failure is reported through onError; a missing journal stays silent", async () => {
    // A directory where the journal file belongs fails stat/read with EISDIR, not ENOENT. Folding that
    // to [] silently read as "no learnings", stripping the digest of its lessons with no trace.
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-tail-err-"))
    dirs.push(dir)
    const reported: unknown[] = []
    const onError = (error: unknown) => {
      reported.push(error)
    }
    expect(readLearningEntriesTail(join(dir, "missing.jsonl"), undefined, onError)).toEqual([])
    expect(reported).toEqual([])

    mkdirSync(join(dir, "learnings.jsonl"))
    expect(readLearningEntriesTail(join(dir, "learnings.jsonl"), undefined, onError)).toEqual([])
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("EISDIR")
  })

  test("a throwing onError hook does not break the tail read", async () => {
    const dir = await mkdtemp(join(tmpdir(), "goal-learning-tail-err-"))
    dirs.push(dir)
    mkdirSync(join(dir, "learnings.jsonl"))
    const entries = readLearningEntriesTail(join(dir, "learnings.jsonl"), undefined, () => {
      throw new Error("hook failed")
    })
    expect(entries).toEqual([])
  })
})
