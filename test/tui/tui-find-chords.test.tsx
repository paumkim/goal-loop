/**
 * Retirement guard: the `/goal` status-dialog find bar and the TUI-side find-open factory were
 * deleted with the goal HUD, together with the pure keymap factory they drove
 * (`src/core/ui/dialog-keys.ts`). There is no find chord left to yield, so this pins the absence.
 */
import { describe, expect, test } from "bun:test"

const retired = (specifier: string): Promise<unknown> => import(specifier)

describe("the status-dialog find chords are retired", () => {
  test("dialog-keys cannot be imported back", async () => {
    const path = ["..", "..", "src", "core", "ui", "dialog-keys.ts"].join("/")
    await expect(retired(path)).rejects.toThrow()
  })
})
