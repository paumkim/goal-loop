/**
 * Retirement guard for the goal-era TUI glyphs and pills.
 *
 * `src/core/ui/hud.ts` used to render the goal pill and its breath wave (`breathGlyph`), the
 * waiting ring, the terminal acknowledgment (`terminalPill`) and the context menu
 * (`contextMenuRows`); SPEC.md's intro quoted those glyphs. The judge-driven goal runtime and
 * its TUI surfaces were retired when `/goal` became the host's native command, and the module
 * was trimmed to the work-loop text helpers only (`WORK_IDLE_TARGET_MS`, `workElapsedText`,
 * `workIdleText`, `motionDisabled`). This guard pins both sides: the retired exports must not
 * come back, and the surviving work helpers must still load, so the check is not satisfied by
 * an empty module.
 */
import { describe, expect, test } from "bun:test"

describe("goal-era TUI glyphs are retired", () => {
  test("hud keeps the work-loop text helpers and drops the goal pill surface", async () => {
    const hud = await import("../../src/core/ui/hud.ts")
    const exported = Object.keys(hud)
    for (const name of ["breathGlyph", "contextMenuRows", "pillModel", "terminalPill"]) {
      expect(exported).not.toContain(name)
    }
    expect(hud.WORK_IDLE_TARGET_MS).toBe(60_000)
    expect(typeof hud.workElapsedText).toBe("function")
    expect(typeof hud.workIdleText).toBe("function")
    expect(typeof hud.motionDisabled).toBe("function")
  })
})
