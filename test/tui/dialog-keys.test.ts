/**
 * Retirement guard: the `/goal` status dialog and its pure keymap factory
 * (`src/core/ui/dialog-keys.ts`) were removed with the goal HUD. The TUI now keeps only the
 * work-loop stripe, agent-activity icons and notice toasts, so there is no dialog keymap to pin.
 * The module must not come back as a leftover surface.
 */
import { describe, expect, test } from "bun:test"

const retired = (specifier: string): Promise<unknown> => import(specifier)

describe("the status-dialog keymap is retired", () => {
  test("dialog-keys cannot be imported back", async () => {
    const path = ["..", "..", "src", "core", "ui", "dialog-keys.ts"].join("/")
    await expect(retired(path)).rejects.toThrow()
  })
})
