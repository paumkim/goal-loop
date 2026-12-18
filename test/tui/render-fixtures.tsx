/**
 * Shared fixtures for the HUD-side TUI suites in `test/tui/`: the theme the surviving HUD
 * tests render against. Goal snapshots, verdict history helpers, clock constants and render
 * helpers were removed once the goal chrome, dialog and card that consumed them were retired.
 */
import { RGBA } from "@opentui/core"

export const hudTheme = {
  text: {
    base: RGBA.fromHex("#e8e8e8"),
    muted: RGBA.fromHex("#a0a0a0"),
    faint: RGBA.fromHex("#6f6f6f"),
    feedback: {
      info: { base: RGBA.fromHex("#6cb6ff") },
      warning: { base: RGBA.fromHex("#e0af3c") },
      error: { base: RGBA.fromHex("#ff6c6c") },
    },
  },
  border: { base: RGBA.fromHex("#3f3f3f") },
  background: { raised: { high: RGBA.fromHex("#161616") } },
}
