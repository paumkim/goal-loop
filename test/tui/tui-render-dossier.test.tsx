/**
 * Dossier outline rail, verify/reach/sign/seal rows, and find-in-the-record.
 */
import { dialogTheme as theme, now, snapshotGoal, findIn } from "./render-fixtures.tsx"
import { describe, expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { testRender } from "@opentui/solid"
import { RGBA, TextAttributes } from "@opentui/core"
import { StatusDialogBody } from "../../src/status-dialog.tsx"

/** Locate the first occurrence of `needle` in the painted frame — row index is the y cell, column is the x cell. */
const findRow = (frame: string, needle: string): { x: number; y: number } | undefined => {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y++) {
    const x = lines[y]!.indexOf(needle)
    if (x !== -1) return { x, y }
  }
  return undefined
}

describe("dossier outline rail (mouse — quote any section, one click)", () => {
  const chipAt = (frame: string, needle: string): { x: number; y: number } | undefined => findIn(frame, needle)

  test("the rail paints the expected labels in order, and the document still paints whole beside it", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "dossier"} onCopyDossierSection={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    for (const label of ["condition", "status", "verdicts", "verify"]) {
      expect(frame).toContain(label)
    }
    expect(frame.indexOf("condition")).toBeLessThan(frame.indexOf("status"))
    expect(frame.indexOf("status")).toBeLessThan(frame.indexOf("verdicts"))
    expect(frame.indexOf("verdicts")).toBeLessThan(frame.indexOf("verify"))
    expect(frame).toContain("Goal dossier") // the document still paints, line for line
    expect(frame).toContain("Verdict trail (")
    await setup.renderer.destroy()
  })

  test("hovering a chip changes nothing — the resting frame is byte-identical under the mouse; no span ever underlines", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "dossier"} onCopyDossierSection={() => {}} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const restFrame = setup.captureCharFrame()
    const rest = setup.captureSpans().lines.flatMap((line) => line.spans)
    expect(rest.some((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(false)
    const at = chipAt(restFrame, "verdicts")
    expect(at).toBeDefined()
    await setup.mockMouse.moveTo(at!.x, at!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toBe(restFrame)
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    expect(spans.some((span) => (span.attributes & TextAttributes.UNDERLINE) !== 0)).toBe(false)
    const chip = spans.find((span) => span.text === "verdicts")
    expect(chip).toBeDefined()
    expect(chip!.attributes & TextAttributes.BOLD).toBe(0)
    await setup.renderer.destroy()
  })

  test("left-clicking a chip copies that section verbatim — heading included, next section excluded", async () => {
    const copied: { label: string; raw: string }[] = []
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "dossier"} onCopyDossierSection={(label, raw) => copied.push({ label, raw })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const at = chipAt(setup.captureCharFrame(), "verdicts")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x, at!.y)
    await setup.renderOnce()
    expect(copied.length).toBe(1)
    expect(copied[0]!.label).toBe("verdicts")
    expect(copied[0]!.raw.startsWith("## Verdict trail (")).toBe(true)
    expect(copied[0]!.raw).toContain("Tallies:")
    expect(copied[0]!.raw).not.toContain("## Boundary compaction")
    expect(setup.captureCharFrame()).toContain("✓ copied") // the in-modal acknowledgment, painted on the chip
    await setup.renderer.destroy()
  })

  test("the copied acknowledgment demotes to `+ copied` under NO_COLOR — words, not hue", async () => {
    const previous = process.env.NO_COLOR
    process.env.NO_COLOR = "1"
    try {
      const copied: string[] = []
      const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "dossier"} onCopyDossierSection={(_label, raw) => copied.push(raw)} />, { width: 112, height: 44 })
      await setup.renderOnce()
      const at = chipAt(setup.captureCharFrame(), "verify")
      expect(at).toBeDefined()
      await setup.mockMouse.click(at!.x, at!.y)
      await setup.renderOnce()
      const frame = setup.captureCharFrame()
      expect(frame).toContain("+ copied")
      expect(frame).not.toContain("✓ copied")
      expect(copied.length).toBe(1)
      await setup.renderer.destroy()
    } finally {
      if (previous === undefined) delete process.env.NO_COLOR
      else process.env.NO_COLOR = previous
    }
  })

  test("right click on a chip is inert — no copy, no acknowledgment", async () => {
    const copied: string[] = []
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "dossier"} onCopyDossierSection={(_label, raw) => copied.push(raw)} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const at = chipAt(setup.captureCharFrame(), "verdicts")
    expect(at).toBeDefined()
    await setup.mockMouse.click(at!.x, at!.y, 2)
    await setup.renderOnce()
    expect(copied.length).toBe(0)
    expect(setup.captureCharFrame()).not.toContain("✓ copied")
    await setup.renderer.destroy()
  })

  test("unwired, the rail does not paint — the document renders exactly as before", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => "dossier"} />, { width: 112, height: 44 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Goal dossier") // the document still paints
    expect(findIn(frame, "verdicts")).toBeUndefined() // no chip labels
    expect(findIn(frame, "iterations")).toBeUndefined()
    await setup.renderer.destroy()
  })
})

describe("StatusDialogBody — the record, on trial (the verify row)", () => {
  const dossierAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "dossier")
  const verifyRowAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "the shas the record quotes, checked")

  test("the dossier tab paints a verify row; one click runs the host sweep and paints the outcome in place", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} onVerifyDossier={() => { sweeps += 1; return { unique: 2, present: 2, missing: 0, unknown: 0 } }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const row = verifyRowAt(frame)
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(sweeps).toBe(1)
    expect(setup.captureCharFrame()).toContain("✓ 2/2 resolve")
    await setup.renderer.destroy()
  })

  test("mono demotes the pass glyph to + — the counts never demote", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} onVerifyDossier={() => ({ unique: 6, present: 6, missing: 0, unknown: 0 })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = verifyRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("+ 6/6 resolve")
    await setup.renderer.destroy()
  })

  test("a missing sha paints the unresolvable arm, not the pass", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onVerifyDossier={() => ({ unique: 4, present: 2, missing: 2, unknown: 0 })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = verifyRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("✗ 2 of 4 unresolvable")
    await setup.renderer.destroy()
  })

  test("right click on the verify row is inert — the power button runs nothing", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onVerifyDossier={() => { sweeps += 1; return { unique: 2, present: 2, missing: 0, unknown: 0 } }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = verifyRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y, 2)
    await setup.renderOnce()
    expect(sweeps).toBe(0)
    await setup.renderer.destroy()
  })

  test("the verify row does not paint when the host leaves it unwired — the document renders exactly as before", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Goal dossier")
    expect(frame).not.toContain("the shas the record quotes, checked")
    await setup.renderer.destroy()
  })

  test("a host that returns undefined runs the click but paints no ack — the row never claims a sweep that did not happen", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onVerifyDossier={() => { sweeps += 1; return undefined }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = verifyRowAt(setup.captureCharFrame())
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(sweeps).toBe(1)
    expect(setup.captureCharFrame()).not.toContain("resolve")
    await setup.renderer.destroy()
  })
})

describe("StatusDialogBody — the record, in reach (the reach row)", () => {
  const dossierAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "dossier")
  const reachRowAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "the shas the record quotes, on this line")

  test("the dossier tab paints a reach row; one click runs the host sweep and paints the outcome in place", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} onReachDossier={() => { sweeps += 1; return { unique: 2, ancestors: 2, unreached: 0, unknown: 0 } }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const row = reachRowAt(frame)
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(sweeps).toBe(1)
    expect(setup.captureCharFrame()).toContain("✓ 2/2 on this line")
    await setup.renderer.destroy()
  })

  test("mono demotes the pass glyph to + — the counts never demote", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} onReachDossier={() => ({ unique: 6, ancestors: 6, unreached: 0, unknown: 0 })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = reachRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("+ 6/6 on this line")
    await setup.renderer.destroy()
  })

  test("a sha not on this line paints the unreached arm, not the pass", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onReachDossier={() => ({ unique: 4, ancestors: 2, unreached: 2, unknown: 0 })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = reachRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("✗ 2 of 4 not on this line")
    await setup.renderer.destroy()
  })

  test("right click on the reach row is inert — the power button runs nothing", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onReachDossier={() => { sweeps += 1; return { unique: 2, ancestors: 2, unreached: 0, unknown: 0 } }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = reachRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y, 2)
    await setup.renderOnce()
    expect(sweeps).toBe(0)
    await setup.renderer.destroy()
  })

  test("the reach row does not paint when the host leaves it unwired — the document renders exactly as before", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Goal dossier")
    expect(frame).not.toContain("the shas the record quotes, on this line")
    await setup.renderer.destroy()
  })

  test("a host that returns undefined runs the click but paints no ack — the row never claims a sweep that did not happen", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onReachDossier={() => { sweeps += 1; return undefined }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = reachRowAt(setup.captureCharFrame())
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(sweeps).toBe(1)
    expect(setup.captureCharFrame()).not.toContain("2/2 on this line")
    await setup.renderer.destroy()
  })
})

describe("StatusDialogBody — the record, under seal (the sign row)", () => {
  const dossierAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "dossier")
  const signRowAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "the shas the record quotes, signed")

  test("the dossier tab paints a sign row; one click runs the host sweep and paints the outcome in place", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} onSignDossier={() => { sweeps += 1; return { unique: 2, verified: 2, unverified: 0, unknown: 0 } }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const row = signRowAt(frame)
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(sweeps).toBe(1)
    expect(setup.captureCharFrame()).toContain("✓ 2/2 signed")
    await setup.renderer.destroy()
  })

  test("mono demotes the pass glyph to + — the counts never demote", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} onSignDossier={() => ({ unique: 6, verified: 6, unverified: 0, unknown: 0 })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = signRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("+ 6/6 signed")
    await setup.renderer.destroy()
  })

  test("a sha that does not verify paints the unverified arm, not the pass", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSignDossier={() => ({ unique: 4, verified: 2, unverified: 2, unknown: 0 })} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = signRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("✗ 2 of 4 unsigned")
    await setup.renderer.destroy()
  })

  test("right click on the sign row is inert — the power button runs nothing", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSignDossier={() => { sweeps += 1; return { unique: 2, verified: 2, unverified: 0, unknown: 0 } }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = signRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y, 2)
    await setup.renderOnce()
    expect(sweeps).toBe(0)
    await setup.renderer.destroy()
  })

  test("the sign row does not paint when the host leaves it unwired — the document renders exactly as before", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Goal dossier")
    expect(frame).not.toContain("the shas the record quotes, signed")
    await setup.renderer.destroy()
  })

  test("a host that returns undefined runs the click but paints no ack — the row never claims a sweep that did not happen", async () => {
    let sweeps = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSignDossier={() => { sweeps += 1; return undefined }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = signRowAt(setup.captureCharFrame())
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(sweeps).toBe(1)
    expect(setup.captureCharFrame()).not.toContain("2/2 signed")
    await setup.renderer.destroy()
  })
})

describe("StatusDialogBody — the sealed dossier (the seal row)", () => {
  const dossierAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "dossier")
  const sealRowAt = (frame: string): { x: number; y: number } | undefined => findIn(frame, "the record, sealed into a file")
  const allClean = (unique: number) => ({
    unique,
    clean: unique,
    verification: { checks: [], unique, mentions: unique, present: unique, missing: 0, unknown: 0 },
    reach: { checks: [], unique, mentions: unique, ancestors: unique, unreached: 0, unknown: 0 },
    sign: { checks: [], unique, mentions: unique, verified: unique, unverified: 0, unknown: 0 },
  })

  test("the dossier tab paints a seal row; one click runs the host seal and paints the outcome in place", async () => {
    let seals = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onCopyDossier={() => {}} onSealDossier={() => { seals += 1; return allClean(2) }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const row = sealRowAt(frame)
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(seals).toBe(1)
    expect(setup.captureCharFrame()).toContain("✓ 2/2 sealed")
    await setup.renderer.destroy()
  })

  test("mono demotes the pass glyph to + — the counts never demote", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} mono={true} onSealDossier={() => allClean(6)} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = sealRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("+ 6/6 sealed")
    await setup.renderer.destroy()
  })

  test("a hard failure paints the cross arm, not the pass — gaps are not a sealed record", async () => {
    const gap = {
      unique: 4,
      clean: 2,
      verification: { checks: [], unique: 4, mentions: 4, present: 3, missing: 1, unknown: 0 },
      reach: { checks: [], unique: 4, mentions: 4, ancestors: 3, unreached: 1, unknown: 0 },
      sign: { checks: [], unique: 4, mentions: 4, verified: 3, unverified: 1, unknown: 0 },
    }
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSealDossier={() => gap} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = sealRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("✗ 2 of 4 sealed")
    await setup.renderer.destroy()
  })

  test("unknowns only paint the bang arm — git could not answer is never folded into gaps", async () => {
    const unknownOnly = {
      unique: 3,
      clean: 2,
      verification: { checks: [], unique: 3, mentions: 3, present: 2, missing: 0, unknown: 1 },
      reach: { checks: [], unique: 3, mentions: 3, ancestors: 3, unreached: 0, unknown: 0 },
      sign: { checks: [], unique: 3, mentions: 3, verified: 3, unverified: 0, unknown: 0 },
    }
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSealDossier={() => unknownOnly} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = sealRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("! 2 of 3 sealed")
    await setup.renderer.destroy()
  })

  test("right click on the seal row is inert — the power button runs nothing", async () => {
    let seals = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSealDossier={() => { seals += 1; return allClean(2) }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = sealRowAt(setup.captureCharFrame())
    await setup.mockMouse.click(row!.x, row!.y, 2)
    await setup.renderOnce()
    expect(seals).toBe(0)
    await setup.renderer.destroy()
  })

  test("the seal row does not paint when the host leaves it unwired — the document renders exactly as before", async () => {
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("Goal dossier")
    expect(frame).not.toContain("the record, sealed into a file")
    await setup.renderer.destroy()
  })

  test("a host that returns undefined runs the click but paints no ack — the row never claims a seal that did not happen", async () => {
    let seals = 0
    const setup = await testRender(() => <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} onSealDossier={() => { seals += 1; return undefined }} />, { width: 112, height: 44 })
    await setup.renderOnce()
    await setup.mockMouse.click(dossierAt(setup.captureCharFrame())!.x, dossierAt(setup.captureCharFrame())!.y)
    await setup.renderOnce()
    const row = sealRowAt(setup.captureCharFrame())
    expect(row).toBeDefined()
    await setup.mockMouse.click(row!.x, row!.y)
    await setup.renderOnce()
    expect(seals).toBe(1)
    expect(setup.captureCharFrame()).not.toContain("2/2 sealed")
    await setup.renderer.destroy()
  })
})

describe("StatusDialogBody — find in the record (the dossier spotlight)", () => {
  const dossierProps = () => ({ goal: snapshotGoal(), fallback: "fb", theme, elapsedMs: () => 1000 * 60 * 12, nowMs: () => now, view: () => "dossier" as const })

  test("the dossier tab paints a find row; the bar is closed and resets on toggle", async () => {
    const setup = await testRender(() => <StatusDialogBody {...dossierProps()} />, { width: 112, height: 40 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("find in the record")
    expect(frame).not.toContain("type to find")
    const at = findRow(frame, "find in the record")!
    await setup.mockMouse.click(at.x + 2, at.y)
    await setup.renderOnce()
    const opened = setup.captureCharFrame()
    expect(opened).toContain("hide find")
    expect(opened).toContain("type to find...")
    expect(opened).toContain("no matches")
    // one click while open hides the bar and clears the query
    const hideAt = findRow(opened, "hide find")!
    await setup.mockMouse.click(hideAt.x + 2, hideAt.y)
    await setup.renderOnce()
    const closed = setup.captureCharFrame()
    expect(closed).toContain("find in the record")
    expect(closed).not.toContain("type to find")
    expect(closed).not.toContain("no matches")
    await setup.renderer.destroy()
  })

  test("typing into the open bar filters the document and boldens the matches (count rides the same query)", async () => {
    const setup = await testRender(() => <StatusDialogBody {...dossierProps()} />, { width: 112, height: 40 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findRow(frame, "find in the record")!
    await setup.mockMouse.click(at.x + 2, at.y)
    await setup.renderOnce()
    await setup.mockInput.typeText("evaluated", 5)
    await setup.renderOnce()
    const filtered = setup.captureCharFrame()
    expect(filtered).not.toContain("type to find")
    expect(filtered).toMatch(/[1-9]\d* matches/)
    // the matches paint bold; weight is the NO_COLOR contract for the highlight
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const emphatized = spans.filter((span) => span.text === "evaluated" && (span.attributes & TextAttributes.BOLD) !== 0)
    expect(emphatized.length).toBeGreaterThan(0)
    await setup.renderer.destroy()
  })

  test("a query with no occurrences demotes the whole document to faint and says so", async () => {
    const setup = await testRender(() => <StatusDialogBody {...dossierProps()} />, { width: 112, height: 40 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findRow(frame, "find in the record")!
    await setup.mockMouse.click(at.x + 2, at.y)
    await setup.renderOnce()
    await setup.mockInput.typeText("zzz-no-such-token", 5)
    await setup.renderOnce()
    const filtered = setup.captureCharFrame()
    expect(filtered).toContain("no matches")
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const title = spans.find((span) => span.text === "Goal dossier")
    expect(title).toBeDefined()
    expect((title!.fg as RGBA).equals(RGBA.fromHex("#6f6f6f"))).toBe(true)
    await setup.renderer.destroy()
  })

  test("the close button clears the query and unmounts the bar", async () => {
    const setup = await testRender(() => <StatusDialogBody {...dossierProps()} />, { width: 112, height: 40 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findRow(frame, "find in the record")!
    await setup.mockMouse.click(at.x + 2, at.y)
    await setup.renderOnce()
    await setup.mockInput.typeText("evaluated", 5)
    await setup.renderOnce()
    const opened = setup.captureCharFrame()
    expect(opened).toMatch(/[1-9]\d* matches/)
    const closeAt = findRow(opened, "close")!
    await setup.mockMouse.click(closeAt.x + 1, closeAt.y)
    await setup.renderOnce()
    const closed = setup.captureCharFrame()
    expect(closed).toContain("find in the record")
    expect(closed).not.toContain("no matches")
    expect(closed).not.toMatch(/[1-9]\d* matches/)
    await setup.renderer.destroy()
  })

  test("leaving the dossier tab unmounts and resets the bar; coming back greets a fresh row", async () => {
    const Stateful = () => {
      const [view, setView] = createSignal<"overview" | "ledger" | "dossier">("dossier")
      return <StatusDialogBody goal={snapshotGoal()} fallback="fb" theme={theme} elapsedMs={() => 1000 * 60 * 12} nowMs={() => now} view={() => view()} onViewChange={(v) => setView(v)} />
    }
    const setup = await testRender(() => <Stateful />, { width: 112, height: 40 })
    await setup.renderOnce()
    let frame = setup.captureCharFrame()
    const at = findRow(frame, "find in the record")!
    await setup.mockMouse.click(at.x + 2, at.y)
    await setup.renderOnce()
    await setup.mockInput.typeText("evaluated", 5)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toMatch(/[1-9]\d* matches/)
    // leave to the ledger tab — the find bar must not ride the record over there
    const ledgerAt = findRow(setup.captureCharFrame(), "ledger")!
    await setup.mockMouse.click(ledgerAt.x + 1, ledgerAt.y)
    await setup.renderOnce()
    frame = setup.captureCharFrame()
    expect(frame).not.toContain("type to find")
    expect(frame).not.toContain("no matches")
    // back to the dossier — the row is there, closed, query reset
    const dossierAt = findRow(frame, "dossier")!
    await setup.mockMouse.click(dossierAt.x + 1, dossierAt.y)
    await setup.renderOnce()
    frame = setup.captureCharFrame()
    expect(frame).toContain("find in the record")
    expect(frame).not.toContain("type to find")
    await setup.renderer.destroy()
  })

  test("the find arm holds under mono (weight alone carries the highlight)", async () => {
    const setup = await testRender(() => <StatusDialogBody {...dossierProps()} mono={true} />, { width: 112, height: 40 })
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    const at = findRow(frame, "find in the record")!
    await setup.mockMouse.click(at.x + 2, at.y)
    await setup.renderOnce()
    await setup.mockInput.typeText("evaluated", 5)
    await setup.renderOnce()
    const filtered = setup.captureCharFrame()
    expect(filtered).toMatch(/[1-9]\d* matches/)
    const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
    const emphatized = spans.filter((span) => span.text === "evaluated" && (span.attributes & TextAttributes.BOLD) !== 0)
    expect(emphatized.length).toBeGreaterThan(0)
    await setup.renderer.destroy()
  })
})
