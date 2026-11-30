/**
 * Context-menu row model and keyboard selection arithmetic.
 */
import { describe, expect, test } from "bun:test"
import { contextMenuRows, nextMenuIndex, CONTEXT_MENU_CLEAR } from "../../src/core/ui/hud.ts"

describe("contextMenuRows + nextMenuIndex (the keyboard arm's pure model)", () => {
  test("the five rows paint in a fixed order; the payload rows follow their wiring, the clear row is the only danger and always last", () => {
    const rows = contextMenuRows({ hasReason: false, hasDossier: false })
    expect(rows.map((row) => row.id)).toEqual(["copy-condition", "copy-reason", "copy-dossier", "save-dossier", "clear"])
    expect(rows.map((row) => row.enabled)).toEqual([true, false, false, false, true])
    expect(rows.map((row) => row.danger)).toEqual([false, false, false, false, true])
    const wired = contextMenuRows({ hasReason: true, hasDossier: true })
    expect(wired.map((row) => row.enabled)).toEqual([true, true, true, true, true])
    expect(wired[4]!.id).toBe(CONTEXT_MENU_CLEAR) // the host's destructive row is always last
    const dossierOnly = contextMenuRows({ hasReason: false, hasDossier: true })
    expect(dossierOnly.map((row) => row.enabled)).toEqual([true, false, true, true, true])
  })

  test("arrow selection wraps at both ends and skips disabled rows", () => {
    const rows = contextMenuRows({ hasReason: false, hasDossier: false }) // 0 and 4 enabled
    expect(nextMenuIndex(0, 1, rows)).toBe(4) // straight past the three disabled rows
    expect(nextMenuIndex(4, 1, rows)).toBe(0) // wraps to the top
    expect(nextMenuIndex(0, -1, rows)).toBe(4) // backwards past the guard rail
    expect(nextMenuIndex(4, -1, rows)).toBe(0)
    const partial = contextMenuRows({ hasReason: false, hasDossier: true }) // 0, 2, 3, 4 enabled
    expect(nextMenuIndex(1, 1, partial)).toBe(2) // the first dossier row follows the reason row
    expect(nextMenuIndex(3, 1, partial)).toBe(4) // save dossier -> clear
    const wired = contextMenuRows({ hasReason: true, hasDossier: true })
    expect(nextMenuIndex(0, 1, wired)).toBe(1) // no rows skipped when everything is wired
    expect(nextMenuIndex(2, 1, wired)).toBe(3)
  })

  test("a delta that is a multiple of the row count still lands on an enabled row (never the resting one)", () => {
    // A two-row menu with the second row inert: stepping by ±2 used to walk in place on every pass and
    // fall back to the resting index — a disabled row — while row 0 was live.
    const rows = [{ enabled: true }, { enabled: false }]
    expect(nextMenuIndex(1, 2, rows)).toBe(0)
    expect(nextMenuIndex(1, -2, rows)).toBe(0)
    expect(nextMenuIndex(0, 3, rows)).toBe(0) // reduced to one step, forward past the inert row
    const five = contextMenuRows({ hasReason: false, hasDossier: false }) // 0 and 4 live
    expect(nextMenuIndex(0, 5, five)).toBe(4) // a full lap reduces to a single step
    expect(nextMenuIndex(4, 10, five)).toBe(0)
  })
  test("delta 0 is a no-move, not a silent advance", () => {
    const rows = [{ enabled: true }, { enabled: true }]
    expect(nextMenuIndex(0, 0, rows)).toBe(0)
    expect(nextMenuIndex(3, 0, rows)).toBe(1) // the resting index still normalizes
  })
  test("property: any non-zero delta lands in range on an enabled row whenever one exists", () => {
    for (let n = 1; n <= 5; n += 1) {
      for (let mask = 0; mask < 1 << n; mask += 1) {
        const rows = Array.from({ length: n }, (_, i) => ({ enabled: ((mask >> i) & 1) === 1 }))
        if (!rows.some((row) => row.enabled)) continue
        for (let index = -2; index <= n + 2; index += 1) {
          for (const delta of [-7, -2, -1, 1, 2, 7]) {
            const out = nextMenuIndex(index, delta, rows)
            expect(out).toBeGreaterThanOrEqual(0)
            expect(out).toBeLessThan(n)
            expect(rows[out]!.enabled).toBe(true)
          }
        }
      }
    }
  })
  test("all-disabled payload selection stays put — the loop terminates", () => {
    const disabled = [{ enabled: false }, { enabled: false }]
    expect(nextMenuIndex(0, 1, disabled)).toBe(0)
    expect(nextMenuIndex(1, -1, disabled)).toBe(1)
    expect(nextMenuIndex(7, 1, disabled)).toBe(1) // out-of-range resting index normalizes too
  })
})
