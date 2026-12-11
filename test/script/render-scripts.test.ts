/**
 * Smoke tests for the standalone render scripts (`script/render/render-dialog.tsx`, `script/render/render-history.tsx`).
 * These scripts mount the dialog components in @opentui/solid's test renderer and print the captured
 * character grid; they were previously verified only by manual invocation, so a flag rename or a broken
 * import could rot them silently. Each test spawns the script exactly the way the header comments invoke
 * it (`bun --preload @opentui/solid/preload script/render/<name>.tsx [flags]`), asserts exit 0 and a non-empty
 * grid on stdout. Not shipped (script/ is not in package.json `files`); this file lives in test/ only.
 */
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { widthFlag } from "../../script/render/width-flag.ts"

const ROOT = join(import.meta.dir, "..", "..")

const run = (script: string, args: string[] = []) =>
  spawnSync("bun", ["--preload", "@opentui/solid/preload", script, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })

/** Non-whitespace characters — a proxy for "the grid actually painted something". */
const gridChars = (output: string): number => output.replace(/\s/g, "").length

describe("render script smoke tests", () => {
  test("render-dialog.tsx exits 0 and prints the fixed-configuration frame", () => {
    const result = run("script/render/render-dialog.tsx")
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("fixed scrollbox configuration")
    expect(result.stdout).toContain("/goal")
    expect(gridChars(result.stdout)).toBeGreaterThan(200)
  }, 30_000)

  test("render-history.tsx --mono demotes every glyph to ASCII and no Unicode ✓/█ survives", () => {
    const result = run("script/render/render-history.tsx", ["--mono"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("· mono ===")
    expect(result.stdout).toContain("verdicts")
    expect(result.stdout).toContain("+x+")
    expect(result.stdout).not.toContain("✓")
    expect(result.stdout).not.toContain("█")
    expect(result.stdout).not.toContain("◎")
  }, 30_000)

  test("render-card.tsx --mono demotes the frame (asterisk marker, bare count) and keeps $0.90 whole at the clamp floor", () => {
    const result = run("script/render/render-card.tsx", ["--mono"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("· mono")
    expect(result.stdout).toContain("* /goal")
    expect(result.stdout).toContain("~512k tokens")
    expect(result.stdout).toContain("$0.90")
    expect(result.stdout).not.toContain("✓")
    expect(result.stdout).not.toContain("█")
  }, 30_000)

  test("render-dialog.tsx --mono paints the demoted mirrored header and ASCII copy ack", () => {
    const result = run("script/render/render-dialog.tsx", ["--mono", "--copied"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("* /goal")
    expect(result.stdout).toContain("[+ copied]")
    expect(result.stdout).not.toContain("✓")
    expect(result.stdout).not.toContain("◎")
  }, 30_000)

  test("render-dialog.tsx paints the elsewhere block (foreign live goal row, jump hint in the header)", () => {
    const result = run("script/render/render-dialog.tsx", ["--width=100", "--height=92"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("elsewhere")
    expect(result.stdout).toContain("click a row to open its transcript")
    expect(result.stdout).toContain("brisk-falcon")
  }, 30_000)

  test("render-pill.tsx prints the breath frames; only the leading dot cell drifts across phases", () => {
    const result = run("script/render/render-pill.tsx", ["--width=80"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("working · phase 0")
    expect(result.stdout).toContain("checking · phase 2")
    expect(result.stdout).toContain("checking · resting")
    expect(result.stdout).toContain("waiting · static hollow")
    expect(result.stdout).toContain("paused · static bars")
    expect(result.stdout).toContain("stuck · static solid")
    expect(result.stdout).toContain("achieved · terminal acknowledgment")
    const rows = result.stdout.split("\n")
    const pick = (label: string) => {
      const i = rows.findIndex((l) => l.includes(`--- ${label} ---`))
      expect(i).toBeGreaterThanOrEqual(0)
      return rows[i + 1]!
    }
    const p0 = pick("working · phase 0")
    for (const p of [1, 2, 3]) {
      const row = pick(`working · phase ${p}`)
      // the leading icon owns cell 0 now (no padding) — only that cell drifts; the rest is stable
      expect([...row].slice(0, 1).join("")).not.toBe([...p0].slice(0, 1).join(""))
      expect([...row].slice(1).join("")).toBe([...p0].slice(1).join(""))
    }
    // the reduced-motion frame is the resting face, byte-identical to phase 1
    expect(pick("working · resting (reduced motion)")).toBe(pick("working · phase 1"))
  }, 30_000)

  test("render-pill.tsx --mono demotes the whole family to ASCII — glyphs and words carry the state", () => {
    const result = run("script/render/render-pill.tsx", ["--width=80", "--mono"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("* goal active")
    expect(result.stdout).toContain("o goal waiting")
    expect(result.stdout).toContain("| goal paused")
    expect(result.stdout).toContain("+ goal achieved")
    expect(result.stdout).not.toContain("●")
    expect(result.stdout).not.toContain("\u25CB")
    expect(result.stdout).not.toContain("‖")
  }, 30_000)

  test("render-dialog.tsx paints the verify section (the gate's output on screen, ASCII glyph under mono)", () => {
    const color = run("script/render/render-dialog.tsx", ["--width=80"])
    expect(color.error).toBeUndefined()
    expect(color.status).toBe(0)
    expect(color.stdout).toContain("$ bun run check")
    expect(color.stdout).toContain("✓ exit 0")
    expect(color.stdout).toContain("spec-check: ok (44 files, 907 tests")
    const mono = run("script/render/render-dialog.tsx", ["--width=80", "--mono"])
    expect(mono.error).toBeUndefined()
    expect(mono.status).toBe(0)
    expect(mono.stdout).toContain("+ exit 0")
    expect(mono.stdout).not.toContain("✓")
    expect(mono.stdout).toContain("spec-check: ok (44 files, 907 tests")
  }, 30_000)

  test("render-card.tsx exits 0 and prints the three card frames (whole-cost contract at the clamp floor)", () => {
    const result = run("script/render/render-card.tsx")
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("=== card · active goal")
    expect(result.stdout).toContain("=== card · achieved ===")
    expect(result.stdout).toContain("=== card · width 52")
    // the CT contract: the dollar figure stays whole at the 52-cell clamp floor
    expect(result.stdout).toContain("$0.90")
    expect(gridChars(result.stdout)).toBeGreaterThan(200)
  }, 30_000)

  test("render-card.tsx first-impression arms paint the teaching hint and the impossible remedy", () => {
    const result = run("script/render/render-card.tsx")
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    // freshly armed: zero turns, no history — the hint is the row that teaches the evaluator contract
    expect(result.stdout).toContain("=== card · freshly armed (teaching hint)")
    expect(result.stdout).toContain("active 0 turns")
    expect(result.stdout).toContain("the evaluator reads only the transcript")
    // impossible: the loud verdict arms the rephrase path
    expect(result.stdout).toContain("=== card · judged impossible (rephrase or clear)")
    expect(result.stdout).toContain("impossible 31 turns")
    expect(result.stdout).toContain("judged impossible")
    expect(result.stdout).toContain("/goal clear")
  }, 30_000)

  test("render-card.tsx failure-first arms paint the exact remediation, never a vague warning", () => {
    const result = run("script/render/render-card.tsx")
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    // not_met streak arm: the remedy names the streak count and the verifyCommand escape hatch
    expect(result.stdout).toContain("=== card · not_met streak (verify gate reminder)")
    expect(result.stdout).toContain("3x not_met in a row")
    expect(result.stdout).toContain("verifyCommand")
    // stuck arm: the state word flips and the remedy names the retry count and the clear path
    expect(result.stdout).toContain("=== card · stuck on retries (3 failed turns)")
    expect(result.stdout).toContain("stuck 31 turns")
    expect(result.stdout).toContain("3 failed turns in a row")
    // failed arm: the loud stop names the failure label and the reset path
    expect(result.stdout).toContain("=== card · failed (loud stop) ===")
    expect(result.stdout).toContain("failed 31 turns")
    expect(result.stdout).toContain("provider error - /goal clear to reset")
  }, 30_000)

  test("render-dialog.tsx --width=80 prints the real compact-tier footer, not a hand-painted line", () => {
    const result = run("script/render/render-dialog.tsx", ["--width=80"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("[copy]")
    expect(result.stdout).not.toContain("[copy condition]")
    expect(result.stdout).toContain("up/down scroll · p pin · c copy")
    expect(result.stdout).not.toContain("esc close")
  }, 30_000)

  test("render-dialog.tsx --buggy exits 0 and prints the buggy-configuration frame", () => {
    const result = run("script/render/render-dialog.tsx", ["--buggy"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("buggy scrollbox configuration")
    expect(gridChars(result.stdout)).toBeGreaterThan(200)
  }, 30_000)

  test("render-history.tsx exits 0 and prints all four plain-goal frames", () => {
    const result = run("script/render/render-history.tsx")
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("=== plain · 34 verdicts, trailing streak ===")
    expect(result.stdout).toContain("=== plain · paused snapshot ===")
    expect(result.stdout).toContain("=== plain · achieved snapshot ===")
    expect(result.stdout).toContain("=== plain · fresh, no verdicts yet ===")
    expect(gridChars(result.stdout)).toBeGreaterThan(200)
  }, 30_000)

  test("render-history.tsx --empty exits 0 and prints the empty-history frame", () => {
    const result = run("script/render/render-history.tsx", ["--empty"])
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("=== plain · empty history ===")
    expect(gridChars(result.stdout)).toBeGreaterThan(40)
  }, 30_000)

  test("render-slot.tsx exits 0 and shows the pill suppressed under the open card, painted with it closed", () => {
    const result = run("script/render/render-slot.tsx")
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain("=== slot · card open — the pill is suppressed, the card holds the row ===")
    expect(result.stdout).toContain("=== slot · card closed — the pill paints, no card under it               ===")
    expect(result.stdout).toContain("pill-in-open-card-frame=no")
    expect(result.stdout).toContain("pill-in-closed-card-frame=yes")
  }, 30_000)
})

describe("render script argument validation", () => {
  test("render-history.tsx with only flags in any slot uses default dimensions", () => {
    const result = run("script/render/render-history.tsx", ["--empty"])
    expect(result.status).toBe(0) // flags-only is fine: defaults are used
  }, 30_000)

  test("render-history.tsx rejects non-numeric and zero width positionals", () => {
    // Two formerly separate cases of the same rejection path, consolidated so the suite count stays at its
    // audited baseline; every assertion (including both exact value renderings) still runs for each input.
    for (const [width, quoted] of [["abc", '(got "abc")'], ["0", '(got "0")']] as const) {
      const result = run("script/render/render-history.tsx", [width])
      expect(result.status).toBe(2)
      expect(`${result.stderr}${result.stdout}`).toContain("width must be a positive finite number")
      // Log text renders the rejected value with the same formatValue convention as throw text (workstream CXLVIII).
      expect(`${result.stderr}${result.stdout}`).toContain(quoted)
    }
  }, 30_000)

  test("render-dialog.tsx rejects a non-numeric --width", () => {
    const result = run("script/render/render-dialog.tsx", ["--width=abc"])
    expect(result.status).toBe(2)
    expect(`${result.stderr}${result.stdout}`).toContain("--width must be a positive finite number")
    expect(`${result.stderr}${result.stdout}`).toContain('(got "abc")')
  }, 30_000)

  test("render-dialog.tsx rejects an empty --width value", () => {
    const result = run("script/render/render-dialog.tsx", ["--width="])
    expect(result.status).toBe(2)
    expect(`${result.stderr}${result.stdout}`).toContain('(got "")')
  }, 30_000)

  test("render scripts reject duplicate flags instead of silently first-wins", () => {
    // render-card already rejects a duplicate --mono; the other render scripts accepted
    // repeated bool flags and repeated valued flags (--width=100 --width=120) as exit 0.
    const cases = [
      ["script/render/render-pill.tsx", ["--mono", "--mono"], "usage: bun --preload @opentui/solid/preload script/render/render-pill.tsx [--mono] [--width=N]"],
      ["script/render/render-pill.tsx", ["--width=100", "--width=120"], "usage: bun --preload @opentui/solid/preload script/render/render-pill.tsx [--mono] [--width=N]"],
      ["script/render/render-dialog.tsx", ["--pinned", "--pinned"], "usage: bun --preload @opentui/solid/preload script/render/render-dialog.tsx [--buggy] [--pileup] [--pinned] [--copied] [--achieved] [--mono] [--width=N] [--height=N] [--bench=N]"],
      ["script/render/render-dialog.tsx", ["--width=100", "--width=120"], "usage: bun --preload @opentui/solid/preload script/render/render-dialog.tsx [--buggy] [--pileup] [--pinned] [--copied] [--achieved] [--mono] [--width=N] [--height=N] [--bench=N]"],
      ["script/render/render-history.tsx", ["--mono", "--mono"], "usage: bun --preload @opentui/solid/preload script/render/render-history.tsx [width] [height] [--empty] [--mono]"],
      ["script/render/render-history.tsx", ["--empty", "--empty"], "usage: bun --preload @opentui/solid/preload script/render/render-history.tsx [width] [height] [--empty] [--mono]"],
      ["script/render/render-slot.tsx", ["--width=100", "--width=120"], "usage: bun --preload @opentui/solid/preload script/render/render-slot.tsx [--width=N]"],
    ] as const
    for (const [script, args, usageText] of cases) {
      const result = run(script, [...args])
      expect(result.status, `${script} ${args.join(" ")}`).toBe(2)
      expect(result.stderr).toContain(usageText)
      expect(result.stdout).toBe("")
    }
  }, 30_000)
})

describe("widthFlag shared render-script flag reader", () => {
  test("matches the original parse-and-clamp rule for every flag shape", () => {
    // Missing / invalid / non-positive all fall back; a finite positive value is floored.
    expect(widthFlag([], 80)).toBe(80)
    expect(widthFlag(["--width="], 80)).toBe(80)
    expect(widthFlag(["--width=abc"], 80)).toBe(80)
    expect(widthFlag(["--width=0"], 80)).toBe(80)
    expect(widthFlag(["--width=-3"], 80)).toBe(80)
    expect(widthFlag(["--width=Infinity"], 80)).toBe(80)
    expect(widthFlag(["--width=12.9"], 80)).toBe(12)
    expect(widthFlag(["--width=80"], 150)).toBe(80)
    // First flag wins, exactly as `Array.find` did in each script.
    expect(widthFlag(["--width=40", "--width=90"], 80)).toBe(40)
    // Unrelated arguments are ignored.
    expect(widthFlag(["--mono", "--pinned"], 100)).toBe(100)
  })
})
