/**
 * Docs pin for the retired judge trigger: the goal-era judge, its stream-idle trigger and the
 * wake-guard state machine are gone. The published judge page must read as a retirement record
 * that points at the surviving runtime page, and neither page may present a retired term as live.
 *
 * The surviving event router is behavioral (its own tests red if background tracking breaks) and
 * the retired wake-guard vocabulary is checked mechanically by `script/gate/wiring-audit.ts`
 * (`retired-wake-guard-absent`). What remains here is docs text only: retired terms in prose
 * execute nothing, so no behavioral test can red them.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("goal trigger layer cleanup", () => {
  test("the judge docs are a retirement record, not a live trigger description", () => {
    const docs: Readonly<Record<string, string>> = {
      "judge-flow.md": read("docs/judge-flow.md"),
      "runtime.html": read("docs/runtime.html"),
    }
    for (const [name, text] of Object.entries(docs)) {
      for (const retired of ["childParents", "wakePending", "wakeRunning"]) {
        expect(text.includes(retired), `${name} still presents retired wake guard ${retired}`).toBe(false)
      }
    }
    expect(docs["judge-flow.md"]).toContain("retired")
    expect(docs["judge-flow.md"]).toContain("runtime.html")
    // The stream-idle judge trigger is gone: neither page may describe it as live.
    expect(docs["judge-flow.md"]).not.toContain("STREAM_IDLE_MS")
    expect(docs["runtime.html"]).not.toContain("STREAM_IDLE_MS")
  })
})
