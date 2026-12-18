/**
 * Retirement guard for the goal TUI chrome.
 *
 * This file used to pin the TUI rubric fixes: the shared copy-acknowledgment constant, the
 * verdict-row identity helper, and the keymap's live-session gate. The goal status dialog,
 * history view and keymap were removed when `/goal` became the host's native command, so
 * `src/tui-history.tsx` and `src/tui/keymap.ts` no longer exist and `src/tui/constants.ts`
 * dropped the copy-ack constant. The guard keeps those retired surfaces from creeping back
 * while the surviving toast windows stay in place.
 */
import { describe, expect, test } from "bun:test"
import * as Constants from "../../src/tui/constants.ts"

const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("goal TUI chrome is retired", () => {
  test("the history view and global keymap modules are gone", async () => {
    await retired("../../src/tui-history.tsx")
    await retired("../../src/tui/keymap.ts")
  })

  test("the surviving constants carry the toast windows but no copy-ack window", () => {
    const exported = Constants as unknown as Record<string, unknown>
    expect(exported.COPY_ACK_MS).toBeUndefined()
    expect(typeof exported.TOAST_NOTICE_MS).toBe("number")
    expect(typeof exported.TOAST_WARNING_MS).toBe("number")
    expect(typeof exported.TOAST_ERROR_MS).toBe("number")
  })
})
