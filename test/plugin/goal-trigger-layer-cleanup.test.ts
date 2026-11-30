/**
 * Pin for goal-trigger-layer-cleanup: the harness arming layer has one dispatch owner (its sole
 * caller) and the published judge docs describe the live stream-idle judge trigger instead of the
 * retired wake-guard state machine that was removed from the event router.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

describe("goal trigger layer cleanup", () => {
  test("the harness has no dead controller dispatch fallback", () => {
    const harness = read("src/plugin/harness/index.ts")
    const shared = read("src/plugin/commands/shared.ts")
    // ArmInput.dispatch is required, so the only caller must inject it; there is no local fallback.
    expect(harness).toContain('readonly dispatch: (input: Parameters<GoalController["command"]>[0]) => Promise<void>')
    expect(harness).not.toContain("readonly dispatch?:")
    expect(harness).not.toContain("input.dispatch ??")
    expect(harness).not.toContain("controller().command(args)")
    expect(harness).toContain("const dispatch = input.dispatch")
    expect(harness).toContain("await dispatch({")
    // The sole /goal arming caller injects the controller dispatch.
    expect(shared).toContain("dispatch: async (input) => { await controller.command({ ...input }) }")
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
