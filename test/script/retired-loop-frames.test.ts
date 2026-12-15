/**
 * Retirement guard: the standalone render scripts are gone.
 *
 * This file used to scan `script/render/*` fixture sources for loop-rail fixtures (`loopEnabled`,
 * `loopHistory`, `LoopSection`, `onCopySummary`, `loopCompact`) that must not creep back after the loop
 * sections were retired. The render scripts and the goal HUD they painted were retired with the goal
 * machinery, so there is no fixture tree left to scan; the retired-symbol guard over surviving sources
 * lives in `script/gate/wiring-audit.ts`. What is left to pin here is that the render tree cannot
 * reappear unnoticed.
 */
import { describe, expect, test } from "bun:test"
import { readdirSync } from "node:fs"
import { join } from "node:path"

const RENDER_DIR = join(import.meta.dir, "..", "..", "script", "render")

describe("render fixture tree (retired)", () => {
  test("script/render is gone, so no loop fixture can be scanned there", () => {
    expect(() => readdirSync(RENDER_DIR)).toThrow(/ENOENT/)
  })
})
