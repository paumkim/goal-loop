/**
 * Docs pin for goal-trigger-layer-cleanup: the published judge docs describe the live stream-idle
 * judge trigger instead of the retired wake-guard state machine that was removed from the event
 * router.
 *
 * The live injection path is behavioral (the /goal end-to-end arming tests red if the sole caller
 * stops injecting dispatch, or if the harness stops awaiting it) and is not re-pinned as source
 * text here. The harness's single dispatch owner is checked mechanically by
 * `script/gate/wiring-audit.ts` (`harness-dispatch-single-owner`) and the retired wake-guard
 * vocabulary by `retired-wake-guard-absent`. What remains is docs text only: retired terms in
 * prose execute nothing, so no behavioral test can red them.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("goal trigger layer cleanup", () => {
  test("current judge docs describe the stream-idle trigger, not the retired wake guard", () => {
    const docs: Readonly<Record<string, string>> = {
      "judge-flow.md": read("docs/judge-flow.md"),
      "runtime.html": read("docs/runtime.html"),
    }
    for (const [name, text] of Object.entries(docs)) {
      for (const retired of ["childParents", "wakePending", "wakeRunning"]) {
        expect(text.includes(retired), `${name} still presents retired wake guard ${retired}`).toBe(false)
      }
    }
    expect(docs["judge-flow.md"]).toContain("STREAM_IDLE_MS")
    expect(docs["runtime.html"]).toContain("STREAM_IDLE_MS")
  })
})
