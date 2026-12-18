/**
 * Retirement guard: the standalone render scripts are gone.
 *
 * `script/render/*` (`render-card.tsx`, `render-dialog.tsx`, `render-history.tsx`, `render-pill.tsx`,
 * `render-slot.tsx`, `render-fixtures.ts`, `render-theme.ts` and the shared `width-flag.ts`) mounted the
 * goal HUD/dialog components in @opentui/solid's test renderer and printed the captured character grid.
 * The goal HUD, the status dialog and the render scripts were retired together with the goal runtime, so
 * there is no grid left to smoke-test. The surviving TUI surfaces are covered by `test/tui/`. What is left
 * to pin here is that the retired render tree cannot come back unnoticed.
 */
import { describe, expect, test } from "bun:test"

describe("render scripts (retired)", () => {
  test("the deleted render scripts cannot be imported any more", async () => {
    // Computed so TypeScript does not try to resolve a deliberately missing module at compile time.
    for (const name of ["width-flag.ts", "render-card.tsx", "render-dialog.tsx", "render-history.tsx", "render-pill.tsx", "render-slot.tsx"]) {
      const specifier = ["..", "..", "script", "render", name].join("/")
      await expect(import(specifier)).rejects.toThrow()
    }
  })
})
