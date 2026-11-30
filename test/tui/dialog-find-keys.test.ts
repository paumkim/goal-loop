/**
 * The dossier's find input owns its keystrokes. This suite drives the exact command array the host
 * spreads into its global keymap layer through a tiny dispatcher: an enabled bind consumes the key,
 * a disabled one lets the character fall through to the focused input. That pins the user-visible
 * contract — letters and digits land in the query while find is open, and the advertised chords
 * still fire the moment it closes.
 */
import { describe, expect, test } from "bun:test"
import { dialogStatusCommands, type DialogStatusDeps } from "../../src/core/ui/dialog-keys.ts"

/** Every single-letter or digit chord the dialog factory can emit. */
const CHARS = ["p", "x", "c", "r", "m", "t", "1", "2", "3", "4"] as const

interface Spy {
  pins: (string | undefined)[]
  expanded: number
  copies: [string, string | undefined, string | undefined][]
  reasons: number
  transcripts: string[]
  foreign: number
  views: number
}

const fullDeps = (findOpen?: () => boolean): { deps: DialogStatusDeps; spy: Spy } => {
  const spy: Spy = { pins: [], expanded: 0, copies: [], reasons: 0, transcripts: [], foreign: 0, views: 0 }
  const deps: DialogStatusDeps = {
    open: () => true,
    ...(findOpen ? { findOpen } : {}),
    session: () => "ses_1",
    togglePin: (sessionID) => {
      spy.pins.push(sessionID)
    },
    toggleExpanded: () => {
      spy.expanded += 1
    },
    condition: () => "make every iteration visible",
    reason: () => {
      spy.reasons += 1
      return "evaluator: not yet"
    },
    copy: (text, sessionID, what) => {
      spy.copies.push([text, sessionID, what])
      return true
    },
    flashCopied: () => {},
    scrollBy: () => {},
    scrollTo: () => {},
    transcriptFor: (row) => `ses_other_${row}`,
    openTranscript: (sessionID) => {
      spy.transcripts.push(sessionID)
    },
    foreignMoreVisible: () => true,
    toggleForeignMore: () => {
      spy.foreign += 1
    },
    toggleView: () => {
      spy.views += 1
    },
  }
  return { deps, spy }
}

/** The host's reachability rule: only an enabled bind consumes the key; otherwise the input gets it. */
const typeChar = (deps: DialogStatusDeps, char: string, query: string): { query: string; consumed: boolean } => {
  const command = dialogStatusCommands(deps).find((candidate) => candidate.bind === char)
  if (command?.enabled()) {
    command.run(char)
    return { query, consumed: true }
  }
  return { query: query + char, consumed: false }
}

const noChords = (spy: Spy) => {
  expect(spy.pins).toEqual([])
  expect(spy.expanded).toBe(0)
  expect(spy.copies).toEqual([])
  expect(spy.reasons).toBe(0)
  expect(spy.transcripts).toEqual([])
  expect(spy.foreign).toBe(0)
  expect(spy.views).toBe(0)
}

describe("dialog find field vs single-letter/digit chords", () => {
  test("find open: every hijacking character reaches the input and no chord fires", () => {
    const { deps, spy } = fullDeps(() => true)
    let query = ""
    for (const char of CHARS) {
      const outcome = typeChar(deps, char, query)
      expect(outcome.consumed).toBe(false)
      query = outcome.query
    }
    expect(query).toBe("pxcrmt1234")
    noChords(spy)
  })

  test("find open: a direct dispatch still yields to typing instead of running the chord", () => {
    const { deps, spy } = fullDeps(() => true)
    for (const command of dialogStatusCommands(deps).filter((candidate) => CHARS.includes(candidate.bind as (typeof CHARS)[number]))) {
      expect(command.enabled()).toBe(false)
      expect(command.run("typed")).toBe(false)
    }
    noChords(spy)
  })

  test("find closed: every advertised bind still consumes its character and fires", () => {
    const { deps, spy } = fullDeps(() => false)
    let query = ""
    for (const char of CHARS) {
      const outcome = typeChar(deps, char, query)
      expect(outcome.consumed).toBe(true)
      query = outcome.query
    }
    expect(query).toBe("")
    expect(spy.pins).toEqual(["ses_1"])
    expect(spy.expanded).toBe(1)
    expect(spy.copies).toEqual([
      ["make every iteration visible", "ses_1", undefined],
      ["evaluator: not yet", "ses_1", "reason"],
    ])
    expect(spy.reasons).toBe(1)
    expect(spy.transcripts).toEqual(["ses_other_1", "ses_other_2", "ses_other_3", "ses_other_4"])
    expect(spy.foreign).toBe(1)
    expect(spy.views).toBe(1)
  })

  test("opening and closing find re-arms the chords on the next frame; scroll keys never yield", () => {
    let findOpen = false
    const { deps } = fullDeps(() => findOpen)
    const byBind = () => Object.fromEntries(dialogStatusCommands(deps).map((command) => [command.bind, command]))
    const armed = () => CHARS.every((char) => byBind()[char]?.enabled() === true)
    const disarmed = () => CHARS.every((char) => byBind()[char]?.enabled() === false)
    expect(armed()).toBe(true)
    findOpen = true
    expect(disarmed()).toBe(true)
    for (const bind of ["up", "down", "pageup", "pagedown", "home", "end"]) expect(byBind()[bind]!.enabled()).toBe(true)
    findOpen = false
    expect(armed()).toBe(true)
  })

  test("unwired findOpen keeps the old always-armed behavior", () => {
    const { deps } = fullDeps()
    for (const char of CHARS) expect(dialogStatusCommands(deps).find((command) => command.bind === char)!.enabled()).toBe(true)
  })
})
