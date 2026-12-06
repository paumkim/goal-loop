/**
 * Pin for goal-trigger-layer-cleanup: the harness arming layer has one dispatch owner (its sole
 * caller) and the published judge docs describe the live stream-idle judge trigger instead of the
 * retired wake-guard state machine that was removed from the event router.
 *
 * The live injection path is behavioral (the /goal end-to-end arming tests red if the sole caller
 * stops injecting dispatch, or if the harness stops awaiting it) and is not re-pinned as source
 * text here. What remains is only what no behavioral test can red: a dead fallback would be
 * behavior-preserving today because the sole caller always injects, and retired wake-guard terms
 * in docs/comments execute nothing.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("goal trigger layer cleanup", () => {
  test("the harness has no dead controller dispatch fallback", () => {
    const harness = read("src/plugin/harness/index.ts")
    expect(harness).not.toContain("input.dispatch ??")
    expect(harness).not.toContain("controller().command(args)")
  })

  test("current judge docs describe the stream-idle trigger, not the retired wake guard", () => {
    const docs: Readonly<Record<string, string>> = {
      "judge-flow.md": read("docs/judge-flow.md"),
      "runtime.html": read("docs/runtime.html"),
      "harness/index.ts": read("src/plugin/harness/index.ts"),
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
