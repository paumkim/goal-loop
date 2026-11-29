/**
 * Focused regressions for the TUI rubric fixes. Only behavior that is practical to test in
 * isolation is pinned here: the shared copy-ack constant, the verdict-row identity helper, and
 * the keymap's extracted live-session gate (exercised through the registered command table).
 * The refresh error path (flaw 14) lives inside the mounted plugin component and has no small
 * pure seam, so it is deliberately not duplicated with a brittle source-text assertion.
 */
import { describe, expect, test } from "bun:test"
import { COPY_ACK_MS } from "../../src/tui-constants.ts"
import { verdictRowKey } from "../../src/tui-history.tsx"
import { registerGlobalKeymap } from "../../src/tui-keymap.ts"
import type { GoalSnapshot } from "../../src/core/types.ts"

type KeymapDeps = Parameters<typeof registerGlobalKeymap>[0]
type Command = { readonly id: string; readonly enabled: () => boolean }

const goal = (condition: string): GoalSnapshot =>
  ({ condition, status: "armed", loopEnabled: false }) as unknown as GoalSnapshot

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
  spendLedgerAction: () => {},
  dossierIndexAction: () => {},
  ...overrides,
})

const commandsFor = (deps: KeymapDeps): Command[] => {
  let commands: Command[] = []
  registerGlobalKeymap({
    ...deps,
    addLayer: (factory) => {
      commands = factory().commands
    },
  })
  return commands
}

const enabledFor = (id: string, deps: KeymapDeps): boolean => {
  const command = commandsFor(deps).find((candidate) => candidate.id === id)
  expect(command).toBeDefined()
  return command!.enabled()
}

describe("rubric 16: one shared copy-acknowledgment constant", () => {
  test("the shared value is the 1600ms window", () => {
    expect(COPY_ACK_MS).toBe(1600)
  })
})

describe("rubric 15: verdict row identity", () => {
  test("two verdicts at the same timestamp get distinct keys", () => {
    expect(verdictRowKey({ at: 1000 }, 0)).not.toBe(verdictRowKey({ at: 1000 }, 1))
  })

  test("a key is stable for the same entry and index, and differs across timestamps", () => {
    expect(verdictRowKey({ at: 1000 }, 2)).toBe(verdictRowKey({ at: 1000 }, 2))
    expect(verdictRowKey({ at: 1000 }, 2)).not.toBe(verdictRowKey({ at: 1001 }, 2))
  })
})

describe("rubric 17: extracted live-session keymap gate", () => {
  const ids = ["goal.clear", "goal.pin.toggle"]

  test("both commands are enabled only when the current session has a live goal", () => {
    const liveDeps = makeDeps({ live: () => goal("live"), currentSession: () => "ses_1" })
    // A cached goal alone must NOT enable either command: both gates use the live session only.
    const cachedDeps = makeDeps({
      live: () => undefined,
      currentSession: () => "ses_1",
      entries: () => ({ ses_1: { goal: goal("cached"), receivedAt: 0 } }),
    })
    for (const id of ids) {
      expect(enabledFor(id, liveDeps)).toBe(true)
      expect(enabledFor(id, cachedDeps)).toBe(false)
    }
  })
})
