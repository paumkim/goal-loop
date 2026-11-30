/**
 * Source file size ratchet.
 *
 * The maintenance failure this guards against is slow: a file grows a few methods at a time until it
 * becomes a god class again. Caps alone would fail on the debt that already exists, so the three files
 * above the cap are recorded as tracked debt. They may not grow, and once a split drops one under the
 * cap its entry must be deleted — the ratchet only moves one way.
 */
import { describe, expect, test } from "bun:test"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "..", "..")
/** Any new source file must stay at or below this many lines. */
const CAP = 700
/** Tracked debt: split further, then delete the entry. Sizes are wc -l at the time of recording. */
const DEBT: Record<string, number> = {
  "src/tui/app.tsx": 1332,
  "src/runtime/controller/core.ts": 1136,
  "src/runtime/controller/evaluation.ts": 746,
}

const walk = (rel: string, out: string[] = []): string[] => {
  for (const name of readdirSync(join(ROOT, rel))) {
    const full = join(rel, name)
    if (statSync(join(ROOT, full)).isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(name)) out.push(full)
  }
  return out
}
const lines = (rel: string): number => (readFileSync(join(ROOT, rel), "utf8").match(/\n/g) ?? []).length

describe("source file size ratchet", () => {
  const files = walk("src")
  test(`no src file exceeds ${CAP} lines unless it is tracked debt`, () => {
    const over = files
      .map((f) => [f, lines(f)] as const)
      .filter(([f, n]) => n > CAP && !(f in DEBT))
      .map(([f, n]) => `${f}: ${n} lines`)
    expect(over).toEqual([])
  })
  test("no tracked debt file grows past its recorded size", () => {
    const grown = Object.entries(DEBT)
      .filter(([f, base]) => lines(f) > base)
      .map(([f, base]) => `${f}: ${lines(f)} > ${base}`)
    expect(grown).toEqual([])
  })
  test("a tracked debt entry is deleted once its file drops under the cap", () => {
    const stale = Object.keys(DEBT).filter((f) => lines(f) <= CAP)
    expect(stale).toEqual([])
  })
})