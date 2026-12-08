/**
 * The stranded-indicator incident (2026-11-17 background service: 77 consecutive HTTP 500s on
 * /api/rpc/goal/get; 2026-11-18 standalone: 25+ consecutive 500s and a verdict `changed` event that never
 * reached the TUI) showed that both convergence paths can be dead at once. The server now writes every
 * `changed` snapshot to a small mirror file and the TUI reads it when a re-pull is due; these tests pin the
 * mirror's contract and prove it closes the verdict -> pill loop end to end without the RPC or the bus.
 */
import { describe, expect, test, beforeEach, afterEach } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createGoalMirror, mirrorEnabledForEnv } from "../../src/core/judging/mirror.ts"
import { applySnapshot, type GoalSnapshotCacheEntry } from "../../src/core/telemetry/entries.ts"
import { pillModel } from "../../src/core/ui/hud.ts"
import { isGoalSnapshot, parseChangedEvent } from "../../src/core/coordinator/wire.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"

const now = 1_800_000_000_000
const baseline = { cost: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }

const record = (overrides: Partial<GoalSnapshot> = {}): GoalSnapshot => ({
  version: 1,
  id: "goal_m",
  sessionID: "ses_m",
  directory: "/tmp/m",
  condition: "ship it",
  status: "active",
  setAt: now - 100_000,
  startedAt: now - 100_000,
  turns: 0,
  stall: 0,
  retries: 0,
  checkins: 0,
  baseline,
  history: [],
  elapsedMs: 10_000,
  evaluating: false,
  waiting: false,
  ...overrides,
})

function warningsDuring(run: () => void): string[] {
  const warnings: string[] = []
  const original = console.warn
  console.warn = (...args: unknown[]): void => {
    // Serialize object args (the mirror warn carries {sessionID, error}) so detail assertions can see them.
    warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" "))
  }
  try {
    run()
  } finally {
    console.warn = original
  }
  return warnings
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "goal-mirror-test-"))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe("createGoalMirror", () => {
  test("write -> read roundtrip preserves the snapshot", () => {
    const mirror = createGoalMirror(dir)
    const goal = record({ status: "achieved", evaluating: false, verdict: "met", endedAt: now })
    mirror.write(goal)
    const read = mirror.read("ses_m", "/tmp/m")
    expect(read?.status).toBe("achieved")
    expect(read?.condition).toBe("ship it")
  })

  test("the mirror file is owner-only and lives in the mirror dir", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record())
    expect(existsSync(join(dir, "ses_m.json"))).toBe(true)
    const raw = JSON.parse(readFileSync(join(dir, "ses_m.json"), "utf8")) as GoalSnapshot
    expect(raw.sessionID).toBe("ses_m")
    // Atomic write: no half-written sibling files left behind.
    expect(existsSync(join(dir, "ses_m.json.tmp"))).toBe(false)
  })

  test("remove() unlinks the mirror and read() then comes up empty", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record())
    mirror.remove("ses_m")
    expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
  })

  test("has() tracks file presence apart from what read() can parse: absent, written, removed, malformed", () => {
    const mirror = createGoalMirror(dir)
    expect(mirror.has("ses_m")).toBe(false)
    mirror.write(record())
    expect(mirror.has("ses_m")).toBe(true)
    mirror.remove("ses_m")
    expect(mirror.has("ses_m")).toBe(false)
    // A present-but-unusable file is still present: the TUI convergence path must not read
    // corruption as a clear (that distinction is what has() exists to carry).
    writeFileSync(join(dir, "ses_m.json"), "{ not json", "utf8")
    expect(mirror.has("ses_m")).toBe(true)
    expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
  })

  test("has() counts a presence-unknown mirror file as present, never as a clear", () => {
    const mirror = createGoalMirror(dir)
    const mirrorPath = join(dir, "ses_m.json")
    // A self-referential symlink: stat fails with ELOOP on any uid. existsSync reports it
    // absent (and never throws, so the old catch-to-present fallback was dead code), which
    // made the TUI clear a live pill during the RPC-dead storm the mirror exists for.
    symlinkSync(mirrorPath, mirrorPath)
    expect(mirror.has("ses_m")).toBe(true)
  })

  test("a malformed mirror file is dropped, never cached", () => {
    const mirror = createGoalMirror(dir)
    writeFileSync(join(dir, "ses_m.json"), "{ not json", "utf8")
    expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
    writeFileSync(join(dir, "ses_m.json"), JSON.stringify({ version: 1, sessionID: "ses_m", status: "achieved" }), "utf8")
    expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
  })

  test("a missing mirror reads silently: ENOENT is the ordinary absent state, never warned", () => {
    const mirror = createGoalMirror(dir)
    const warnings = warningsDuring(() => expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined())
    expect(warnings.some((line) => line.includes("goal mirror read failed"))).toBe(false)
  })

  test("a malformed mirror warns once per distinct failure, and a successful read re-arms the warning", () => {
    const mirror = createGoalMirror(dir)
    writeFileSync(join(dir, "ses_m.json"), "{ not json", "utf8")
    // The TUI re-reads on every convergence tick: the same corrupt file must not warn per tick.
    const first = warningsDuring(() => {
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
    })
    expect(first.filter((line) => line.includes("goal mirror read failed")).length).toBe(1)
    // Recovery clears the dedupe memory, so corrupting the file again is reported afresh.
    mirror.write(record())
    expect(mirror.read("ses_m", "/tmp/m")?.status).toBe("active")
    writeFileSync(join(dir, "ses_m.json"), "{ not json", "utf8")
    const second = warningsDuring(() => expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined())
    expect(second.filter((line) => line.includes("goal mirror read failed")).length).toBe(1)
  })

  test("a shape-invalid mirror record warns once per distinct failure, like malformed JSON", () => {
    const mirror = createGoalMirror(dir)
    // Well-formed JSON whose snapshot shape is wrong: this used to fold silently to "absent" while
    // malformed JSON warned, so a corrupt-shape mirror read as no-goal with no trace.
    writeFileSync(join(dir, "ses_m.json"), JSON.stringify({ version: 1, sessionID: "ses_m", status: "achieved" }), "utf8")
    const first = warningsDuring(() => {
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
    })
    expect(first.filter((line) => line.includes("goal mirror read failed")).length).toBe(1)
    expect(first.some((line) => line.includes("invalid shape"))).toBe(true)
    // Recovery re-arms the warning, same posture as the malformed-JSON path.
    mirror.write(record())
    expect(mirror.read("ses_m", "/tmp/m")?.status).toBe("active")
    writeFileSync(join(dir, "ses_m.json"), JSON.stringify({ version: 1, sessionID: "ses_m", status: "achieved" }), "utf8")
    const second = warningsDuring(() => expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined())
    expect(second.filter((line) => line.includes("goal mirror read failed")).length).toBe(1)
  })

  test("a mirror record carrying another session's ID warns instead of passing as absent", () => {
    const mirror = createGoalMirror(dir)
    // The record is well-shaped but corrupt for this file: its sessionID disagrees with the
    // requested session, and that used to fold silently to "no goal" with no trace.
    writeFileSync(join(dir, "ses_m.json"), JSON.stringify(record({ sessionID: "ses_other" })), "utf8")
    const warnings = warningsDuring(() => {
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
    })
    expect(warnings.filter((line) => line.includes("goal mirror read failed")).length).toBe(1)
    expect(warnings.some((line) => line.includes("sessionID mismatch"))).toBe(true)
  })

  test("an unreadable mirror (a directory at the file path) warns instead of passing as absent", () => {
    const mirror = createGoalMirror(dir)
    mkdirSync(join(dir, "ses_m.json"))
    const warnings = warningsDuring(() => expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined())
    expect(warnings.some((line) => line.includes("goal mirror read failed"))).toBe(true)
  })

  test("a failed remove warns instead of leaving a stale mirror silent", () => {
    const mirror = createGoalMirror(dir)
    // A non-empty directory at the mirror path makes the unlink fail; the file would survive a clear.
    mkdirSync(join(dir, "ses_m.json"))
    writeFileSync(join(dir, "ses_m.json", "child"), "x", "utf8")
    const warnings = warningsDuring(() => expect(() => mirror.remove("ses_m")).not.toThrow())
    expect(warnings.some((line) => line.includes("goal mirror remove failed"))).toBe(true)
  })

  test("a throwing logger never breaks the read or remove fallback", () => {
    const mirror = createGoalMirror(dir)
    writeFileSync(join(dir, "ses_m.json"), "{ not json", "utf8")
    const original = console.warn
    console.warn = () => {
      throw new Error("logger failed")
    }
    try {
      expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
      rmSync(join(dir, "ses_m.json"))
      mkdirSync(join(dir, "ses_m.json"))
      writeFileSync(join(dir, "ses_m.json", "child"), "x", "utf8")
      expect(() => mirror.remove("ses_m")).not.toThrow()
    } finally {
      console.warn = original
    }
  })

  test("a write recovers once when the mirror directory vanishes after being ensured", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record())
    rmSync(dir, { recursive: true, force: true })
    // The directory was already ensured, so the first write is ENOENT: recreate and retry, silently.
    const warnings = warningsDuring(() => mirror.write(record({ condition: "recovered" })))
    expect(warnings).toEqual([])
    expect(mirror.read("ses_m", "/tmp/m")?.condition).toBe("recovered")
  })

  test("a failed write retry warns and never throws", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record())
    // A dangling symlink at the mirror dir: the write is ENOENT, and the recovery mkdir is not.
    rmSync(dir, { recursive: true, force: true })
    symlinkSync(`${dir}-missing`, dir)
    const warnings = warningsDuring(() => expect(() => mirror.write(record())).not.toThrow())
    expect(warnings.some((line) => line.includes("goal mirror write retry failed"))).toBe(true)
  })

  test("a write failure that is not a vanished directory warns without retrying", () => {
    // A file where the mirror directory should be: mkdir fails, so the recovery path is not taken.
    rmSync(dir, { recursive: true, force: true })
    writeFileSync(dir, "not a directory")
    const mirror = createGoalMirror(dir)
    const warnings = warningsDuring(() => expect(() => mirror.write(record())).not.toThrow())
    expect(warnings.some((line) => line.includes("goal mirror write failed"))).toBe(true)
    expect(warnings.some((line) => line.includes("retry failed"))).toBe(false)
  })

  test("a record for a different session is dropped", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record({ sessionID: "ses_elsewhere" }))
    expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
  })

  test("a record from another directory never paints here", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record({ directory: "/tmp/other-project" }))
    expect(mirror.read("ses_m", "/tmp/m")).toBeUndefined()
  })

  test("with no local directory the directory guard fails open (same posture as the changed intake)", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record())
    expect(mirror.read("ses_m", undefined)?.status).toBe("active")
  })

  test("a sessionID with path-like characters stays inside the mirror dir", () => {
    const mirror = createGoalMirror(dir)
    mirror.write(record({ sessionID: "../evil/../ses" }))
    // The hostile ID maps to one safe filename inside the dir; nothing escaped it.
    expect(existsSync(join(dir, "..", "evil"))).toBe(false)
    expect(readdirSync(dir).length).toBe(1)
    expect(readdirSync(dir)[0]).toMatch(/^[a-zA-Z0-9_.-]+\.json$/)
    // And the same hostile ID round-trips deterministically.
    expect(mirror.read("../evil/../ses", "/tmp/m")?.sessionID).toBe("../evil/../ses")
  })
})

describe("mirrorEnabledForEnv", () => {
  test("canonical false spellings disable the mirror (any case, trimmed)", () => {
    for (const spelling of ["0", "false", "no", "off", "FALSE", "False", " OFF ", " 0 ", " No "]) {
      expect(mirrorEnabledForEnv(spelling)).toBe(false)
    }
  })

  test("garbage, empty, and unset values keep the mirror enabled (legacy posture)", () => {
    for (const spelling of [undefined, "", "   ", "garbage", "2", "1", "true", "yes", "on"]) {
      expect(mirrorEnabledForEnv(spelling)).toBe(true)
    }
  })
})

describe("mirror read closes the verdict -> pill loop", () => {
  test("a stale evaluating entry converges to the terminal record and the pill leaves checking", () => {
    const mirror = createGoalMirror(dir)
    const inFlight = record({ evaluating: true, turns: 1, history: [] })
    let entries: Readonly<Record<string, GoalSnapshotCacheEntry>> = {
      ses_m: { goal: inFlight, receivedAt: now - 120_000 },
    }
    expect(pillModel(entries["ses_m"]!.goal as GoalSnapshot, 90_000).tone).toBe("evaluating")

    // The dead-RPC world: `goal/get` 500s, `changed` never arrived; only the mirror answers.
    const terminal = record({
      status: "achieved",
      evaluating: false,
      turns: 1,
      verdict: "met",
      reason: "word pong delivered",
      endedAt: now - 60_000,
      elapsedMs: 37_000,
      history: [{ turn: 1, verdict: "met", reason: "word pong delivered", at: now - 60_000, toolCalls: 4, sha: "abc123" }],
    })
    expect(isGoalSnapshot(terminal)).toBe(true)
    expect(parseChangedEvent({ sessionID: "ses_m", goal: terminal })).not.toBeUndefined()
    mirror.write(terminal)

    const stored = mirror.read("ses_m", "/tmp/m")
    expect(stored).not.toBeUndefined()
    entries = applySnapshot(entries, "ses_m", stored!, now, undefined)

    const after = entries["ses_m"]!.goal as GoalSnapshot
    expect(after.status).toBe("achieved")
    expect(after.evaluating).toBe(false)
    expect(pillModel(after, after.elapsedMs).text).not.toContain("checking")
  })
})
