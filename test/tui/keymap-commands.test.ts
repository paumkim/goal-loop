/**
 * Behavior of the palette command `run` closures in `src/tui/keymap.ts`.
 *
 * `test/rubric/rubric-tui.test.ts` pins the `enabled` gates of two commands; the side effects a
 * user actually triggers from the palette (hud toggle, copy condition/reason/dossier, attest,
 * index) had no test at all. Each case here stubs the injected deps and asserts the exact calls
 * the closure makes, including the documented no-ops (status dialog owns the screen, no session,
 * no goal) and the `safeRun` posture (a throwing handler never escapes the key event).
 */
import { describe, expect, test } from "bun:test"
import { registerGlobalKeymap } from "../../src/tui/keymap.ts"
import type { GoalSnapshot } from "../../src/core/foundation/types.ts"
import type { GoalSnapshotCacheEntry } from "../../src/core/telemetry/entries.ts"

type KeymapDeps = Parameters<typeof registerGlobalKeymap>[0]
type Command = { readonly id: string; readonly enabled: () => boolean; readonly run: () => void | Promise<void> | false }

const goal = (fields: Partial<GoalSnapshot>): GoalSnapshot => ({ condition: "a goal", status: "active", ...fields }) as unknown as GoalSnapshot

const makeDeps = (overrides: Partial<KeymapDeps> = {}): KeymapDeps => ({
  addLayer: () => {},
  live: () => undefined,
  currentSession: () => undefined,
  entries: () => ({}),
  statusDialogOpen: () => false,
  setContextOpen: () => {},
  setHudSession: () => {},
  togglePin: () => {},
  copyToClipboard: () => {},
  requestStatus: () => {},
  requestClearGoal: () => {},
  runDossierAction: () => {},
  exportDossier: () => {},
  verifyRecordAction: () => {},
  reachRecordAction: () => {},
  signRecordAction: () => {},
  sealRecordAction: () => {},
  attestSealedDossierAction: () => {},
  reviewRecordAction: () => {},
  dossierIndexAction: () => {},
  ...overrides,
})

const commandsFor = (deps: KeymapDeps): Command[] => {
  let commands: Command[] = []
  registerGlobalKeymap({
    ...deps,
    addLayer: (factory) => {
      commands = factory().commands as unknown as Command[]
    },
  })
  return commands
}

const commandFor = (id: string, deps: KeymapDeps): Command => {
  const command = commandsFor(deps).find((candidate) => candidate.id === id)
  expect(command).toBeDefined()
  return command!
}

const runFor = async (id: string, deps: KeymapDeps): Promise<void> => {
  await commandFor(id, deps).run()
}

const cachedEntry = (snapshot: GoalSnapshot): GoalSnapshotCacheEntry => ({ goal: snapshot, receivedAt: 0 })

describe("goal.hud.toggle run", () => {
  test("arms the hud for the current session and closes the context view", async () => {
    const calls: string[] = []
    let hud: string | undefined | ((prev: string | undefined) => string | undefined)
    await runFor("goal.hud.toggle", makeDeps({
      currentSession: () => "ses_1",
      live: () => goal({ condition: "live" }),
      setContextOpen: (value) => void calls.push(`context:${value}`),
      setHudSession: (value) => { hud = value },
    }))
    expect(calls).toEqual(["context:false"])
    expect(typeof hud).toBe("function")
    expect((hud as (prev: string | undefined) => string | undefined)(undefined)).toBe("ses_1")
  })

  test("toggles the hud off when it already shows the current session", async () => {
    let hud: string | undefined | ((prev: string | undefined) => string | undefined)
    await runFor("goal.hud.toggle", makeDeps({
      currentSession: () => "ses_1",
      setHudSession: (value) => { hud = value },
    }))
    expect((hud as (prev: string | undefined) => string | undefined)("ses_1")).toBeUndefined()
    // A different session's card stays armed: the updater only clears a match.
    expect((hud as (prev: string | undefined) => string | undefined)("ses_2")).toBe("ses_1")
  })

  test("is a no-op while the status dialog owns the screen", async () => {
    const calls: string[] = []
    await runFor("goal.hud.toggle", makeDeps({
      currentSession: () => "ses_1",
      statusDialogOpen: () => true,
      setContextOpen: () => void calls.push("context"),
      setHudSession: () => void calls.push("hud"),
    }))
    expect(calls).toEqual([])
  })
})

describe("copy runs", () => {
  test("goal.condition.copy prefers the live goal and copies its condition", async () => {
    const copies: unknown[][] = []
    await runFor("goal.condition.copy", makeDeps({
      currentSession: () => "ses_1",
      live: () => goal({ condition: "live condition" }),
      entries: () => ({ ses_1: cachedEntry(goal({ condition: "cached condition" })) }),
      copyToClipboard: (...args) => void copies.push(args),
    }))
    expect(copies).toEqual([["live condition", "ses_1"]])
  })

  test("goal.condition.copy falls back to the cached goal", async () => {
    const copies: unknown[][] = []
    await runFor("goal.condition.copy", makeDeps({
      currentSession: () => "ses_1",
      entries: () => ({ ses_1: cachedEntry(goal({ condition: "cached condition" })) }),
      copyToClipboard: (...args) => void copies.push(args),
    }))
    expect(copies).toEqual([["cached condition", "ses_1"]])
  })

  test("goal.condition.copy copies nothing without a goal or without a session", async () => {
    const copies: unknown[][] = []
    await runFor("goal.condition.copy", makeDeps({ copyToClipboard: (...args) => void copies.push(args) }))
    await runFor("goal.condition.copy", makeDeps({
      live: () => goal({ condition: "orphan" }),
      copyToClipboard: (...args) => void copies.push(args),
    }))
    expect(copies).toEqual([])
  })

  test("goal.reason.copy copies the reason with its kind, and skips a missing reason", async () => {
    const copies: unknown[][] = []
    await runFor("goal.reason.copy", makeDeps({
      currentSession: () => "ses_1",
      live: () => goal({ reason: "because" }),
      copyToClipboard: (...args) => void copies.push(args),
    }))
    await runFor("goal.reason.copy", makeDeps({
      currentSession: () => "ses_1",
      live: () => goal({}),
      copyToClipboard: (...args) => void copies.push(args),
    }))
    expect(copies).toEqual([["because", "ses_1", "reason"]])
  })

  test("goal.dossier.copy renders the dossier with the dossier kind and skips without a goal", async () => {
    const copies: unknown[][] = []
    await runFor("goal.dossier.copy", makeDeps({
      currentSession: () => "ses_1",
      live: () => goal({ condition: "dossier condition" }),
      copyToClipboard: (...args) => void copies.push(args),
    }))
    await runFor("goal.dossier.copy", makeDeps({ currentSession: () => "ses_1", copyToClipboard: (...args) => void copies.push(args) }))
    expect(copies).toHaveLength(1)
    expect(copies[0]![1]).toBe("ses_1")
    expect(copies[0]![2]).toBe("dossier")
    expect(String(copies[0]![0])).toContain("dossier condition")
  })

  test("a throwing copy handler is swallowed by safeRun, never escaping the key event", async () => {
    const original = console.error
    console.error = () => {}
    try {
      await expect(runFor("goal.condition.copy", makeDeps({
        currentSession: () => "ses_1",
        live: () => goal({ condition: "boom" }),
        copyToClipboard: () => { throw new Error("clipboard broke") },
      }))).resolves.toBeUndefined()
    } finally {
      console.error = original
    }
  })
})

describe("session-scoped dossier runs", () => {
  test("goal.dossier.attest passes the current session", async () => {
    const sessions: Array<string | undefined> = []
    await runFor("goal.dossier.attest", makeDeps({
      currentSession: () => "ses_7",
      attestSealedDossierAction: (sessionID) => void sessions.push(sessionID),
    }))
    expect(sessions).toEqual(["ses_7"])
  })

  test("goal.dossier.index passes the current session", async () => {
    const sessions: Array<string | undefined> = []
    await runFor("goal.dossier.index", makeDeps({
      currentSession: () => "ses_8",
      dossierIndexAction: (sessionID) => void sessions.push(sessionID),
    }))
    expect(sessions).toEqual(["ses_8"])
  })
})
