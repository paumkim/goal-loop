/**
 * A plain `/goal` must paint no chrome from the retired judge-driven loop: no loop rail/pips, no
 * `◎ loop` state word, no compaction marker. The status dialog that used to render that frame was
 * deleted with the goal HUD, so its absence is pinned as a retirement guard, while the pure HUD
 * helpers keep their live contract: the retired compact/menu exports are gone and the context
 * menu still has exactly its five surviving rows.
 */
import { describe, expect, test } from "bun:test"
import * as Hud from "../../src/core/ui/hud.ts"

/**
 * Assert that a module retired with the goal machinery can no longer be imported. The specifier is
 * held in a variable so neither the bundler nor the type checker resolves it at build time: the
 * check is the runtime resolution itself, so restoring the module turns the guard red.
 */
const retired = async (specifier: string): Promise<void> => {
  await expect(import(specifier)).rejects.toThrow()
}

describe("plain /goal dialog has no loop chrome", () => {
  test("the status dialog module is retired", async () => {
    await retired("../../src/status-dialog.tsx")
  })
})

describe("HUD helper surface after loop-chrome removal", () => {
  test("the retired compact/menu helpers are not exported", () => {
    const exported = Object.keys(Hud)
    expect(exported.length, "the HUD facade must still export live helpers").toBeGreaterThan(10)
    for (const name of ["isCompactHot", "compactMarker", "landingSuffix"]) {
      expect(exported, `hud exports ${name}`).not.toContain(name)
    }
  })

  test("contextMenuRows still returns exactly the five plain-goal rows", () => {
    expect(Hud.contextMenuRows({ hasReason: true, hasDossier: true }).map((row) => row.text)).toEqual([
      "copy condition",
      "copy evaluator reason",
      "copy dossier",
      "save dossier file",
      "clear goal",
    ])
    // With both affordances present, no row is inert — the retired "copy summary" slot is gone.
    expect(Hud.contextMenuRows({ hasReason: true, hasDossier: true }).every((row) => row.enabled)).toBe(true)
  })
})
