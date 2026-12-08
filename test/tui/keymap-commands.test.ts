/**
 * The palette command table in `src/tui/keymap.ts`: every command's `enabled` gate and `run`
 * closure.
 *
 * `test/rubric/rubric-tui.test.ts` pins the gates of clear and pin; the side effects a user
 * actually triggers from the palette (hud toggle, copies, dossier actions, status, clear, pin,
 * attest, index) are pinned here. Each case stubs the injected deps and asserts the exact calls
 * the closure makes, including the documented no-ops (status dialog owns the screen, no session,
 * no goal) and the `safeRun` posture (a throwing handler never escapes the key event). The gate
 * matrix is the semantic split: live-only commands ignore a cached goal, current-goal commands
 * accept one, and attest/index need no goal at all.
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

const enabledFor = (id: string, deps: KeymapDeps): boolean => commandFor(id, deps).enabled()

const cachedEntry = (snapshot: GoalSnapshot): GoalSnapshotCacheEntry => ({ goal: snapshot, receivedAt: 0 })

const session = () => "ses_1"
const liveGoal = goal({ condition: "live condition", reason: "live reason" })
const cachedGoal = goal({ condition: "cached condition", reason: "cached reason" })
const nothingDeps = (): KeymapDeps => makeDeps()
const cachedDeps = (): KeymapDeps => makeDeps({ currentSession: session, entries: () => ({ ses_1: cachedEntry(cachedGoal) }) })
const liveDeps = (): KeymapDeps => makeDeps({ currentSession: session, live: () => liveGoal, entries: () => ({ ses_1: cachedEntry(cachedGoal) }) })

describe("enabled gates", () => {
  test("the live-only commands ignore a cached goal", () => {
    for (const id of ["goal.clear", "goal.pin.toggle"]) {
      expect(enabledFor(id, liveDeps())).toBe(true)
      expect(enabledFor(id, cachedDeps())).toBe(false)
      expect(enabledFor(id, nothingDeps())).toBe(false)
    }
  })

  test("the current-goal commands accept a cached goal; the copies also need the field they copy", () => {
    const ids = [
      "goal.status",
      "goal.condition.copy",
      "goal.reason.copy",
      "goal.dossier.copy",
      "goal.dossier.export",
      "goal.dossier.verify",
      "goal.dossier.reach",
      "goal.dossier.sign",
      "goal.dossier.seal",
      "goal.dossier.review",
    ]
    for (const id of ids) {
      expect(enabledFor(id, liveDeps())).toBe(true)
      expect(enabledFor(id, cachedDeps())).toBe(true)
      expect(enabledFor(id, nothingDeps())).toBe(false)
    }
    // The reason is optional on a goal, so its copy needs the field; the condition is required,
    // so any goal enables its copy.
    const noReason = makeDeps({ currentSession: session, live: () => goal({}) })
    expect(enabledFor("goal.reason.copy", noReason)).toBe(false)
    expect(enabledFor("goal.condition.copy", noReason)).toBe(true)
  })

  test("attest and index are available with no goal at all", () => {
    for (const id of ["goal.dossier.attest", "goal.dossier.index"]) {
      expect(enabledFor(id, nothingDeps())).toBe(true)
    }
  })

  test("the hud toggle needs a live goal and a closed status dialog", () => {
    expect(enabledFor("goal.hud.toggle", liveDeps())).toBe(true)
    expect(enabledFor("goal.hud.toggle", cachedDeps())).toBe(false)
    expect(enabledFor("goal.hud.toggle", makeDeps({ currentSession: session, live: () => liveGoal, statusDialogOpen: () => true }))).toBe(false)
  })
})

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

describe("remaining palette runs", () => {
  test("status and clear reach the host with the current session", async () => {
    const calls: string[] = []
    const deps = makeDeps({
      currentSession: session,
      requestStatus: () => void calls.push("status"),
      requestClearGoal: (sessionID) => void calls.push(`clear:${String(sessionID)}`),
    })
    await runFor("goal.status", deps)
    await runFor("goal.clear", deps)
    expect(calls).toEqual(["status", "clear:ses_1"])
  })

  test("pin toggles the current session", async () => {
    const pins: Array<string | undefined> = []
    await runFor("goal.pin.toggle", makeDeps({ currentSession: session, togglePin: (sessionID) => void pins.push(sessionID) }))
    expect(pins).toEqual(["ses_1"])
  })

  test("each dossier command dispatches its own action, by identity", async () => {
    const dispatched: unknown[] = []
    const deps = makeDeps({ runDossierAction: (action) => void dispatched.push(action) })
    const table: Array<[string, unknown]> = [
      ["goal.dossier.export", deps.exportDossier],
      ["goal.dossier.verify", deps.verifyRecordAction],
      ["goal.dossier.reach", deps.reachRecordAction],
      ["goal.dossier.sign", deps.signRecordAction],
      ["goal.dossier.seal", deps.sealRecordAction],
      ["goal.dossier.review", deps.reviewRecordAction],
    ]
    for (const [id] of table) await runFor(id, deps)
    expect(dispatched).toEqual(table.map(([, action]) => action))
  })

  test("a dossier run reaches the runner without a session; the runner owns the guard", async () => {
    const dispatched: unknown[] = []
    await runFor("goal.dossier.review", makeDeps({ runDossierAction: (action) => void dispatched.push(action) }))
    expect(dispatched).toHaveLength(1)
  })
})
