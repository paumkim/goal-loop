/**
 * Retirement guard: the find bar and the dialog key commands it disarmed
 * (`src/core/ui/dialog-keys.ts`) were removed with the `/goal` status dialog. The TUI has no
 * find-open state any more, so the chord-yield contract has no subject; the module must stay gone.
 */
import { describe, expect, test } from "bun:test"

const retired = (specifier: string): Promise<unknown> => import(specifier)

describe("the dossier find bar is retired", () => {
  test("dialog-keys cannot be imported back", async () => {
    const path = ["..", "..", "src", "core", "ui", "dialog-keys.ts"].join("/")
    await expect(retired(path)).rejects.toThrow()
  })
})
