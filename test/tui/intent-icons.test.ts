/**
 * Pins the live activity-icon contract: the nine nerd codepoints from the design snippet, the ASCII arm
 * that stands in under reduced color, the tool-name → intent fold, and the one-cell swap into the pill
 * that keeps the HUD's width budget intact. Headless: no host, no RPC (one short real-timer case).
 */
import { describe, expect, test } from "bun:test"
import stringWidth from "string-width"
import { AGENT_ICONS, INTENT_TTL_MS, NO_ACTIVITY, NOTICE_SIGNALS, activityBadgeCells, intentWord, applyIntentSignal, fadeNotice, intentAccent, intentForActivity, intentGlyph, pruneActivityMapToKnownSessions, resolveToolIntent, withIntentGlyph, type AgentIntent, type ActivityMap, type IntentSignal } from "../../src/tui/intent.ts"
import { createTimerBookkeeping } from "../../src/tui/app-helpers.ts"

const INTENTS: readonly AgentIntent[] = ["thinking", "reading", "writing", "executing", "web", "memory", "waiting", "done", "error", "delegating"]

describe("AGENT_ICONS", () => {
  test("the nine design glyphs plus the delegation glyph are exact one-cell codepoints", () => {
    const codepoints: Record<AgentIntent, string> = {
      thinking: "f06a9",
      reading: "f021e",
      writing: "f03eb",
      executing: "f489",
      web: "f059f",
      memory: "f02da",
      waiting: "f03e4",
      done: "f012c",
      error: "f0156",
      delegating: "f0c0",
    }
    for (const intent of INTENTS) {
      const glyph = AGENT_ICONS[intent].nerd
      expect([...glyph].length).toBe(1)
      expect(glyph.codePointAt(0)!.toString(16)).toBe(codepoints[intent])
    }
  })

  test("every nerd glyph is one terminal cell and every ascii glyph is one printable ASCII char", () => {
    for (const intent of INTENTS) {
      expect(stringWidth(AGENT_ICONS[intent].nerd)).toBe(1)
      expect(stringWidth(intentGlyph(intent))).toBe(1)
      expect(AGENT_ICONS[intent].ascii).toMatch(/^[\x21-\x7e]$/)
    }
  })

  test("the ascii arm demotes done/error to the HUD's + / x spelling, not ✓ / ✗", () => {
    expect(AGENT_ICONS.done.ascii).toBe("+")
    expect(AGENT_ICONS.error.ascii).toBe("x")
    expect(AGENT_ICONS.thinking.ascii).toBe("*") // same face as the breath's ascii arm
  })

  test("every intent carries a label that paints as its budgeted activity word", () => {
    for (const intent of INTENTS) {
      expect(AGENT_ICONS[intent].label.length).toBeGreaterThan(0)
      // The word is the lowercased label so the glyph and the word can never drift, and the badge
      // reserves exactly that word plus its two padding spaces from the pill's cell budget.
      expect(intentWord(intent)).toBe(AGENT_ICONS[intent].label.toLowerCase())
      expect(activityBadgeCells(intent)).toBe(stringWidth(` ${intentWord(intent)} `))
    }
    // Background delegation must read as a word, never as a silent thinking face.
    expect(intentWord(resolveToolIntent("task"))).toBe("delegating")
    expect(intentWord(resolveToolIntent("subagent"))).toBe("delegating")
  })
})

describe("resolveToolIntent", () => {
  test("each tool family folds to its intent", () => {
    const cases: ReadonlyArray<readonly [string, AgentIntent]> = [
      ["read", "reading"], ["grep", "reading"], ["glob", "reading"], ["ls", "reading"],
      ["write", "writing"], ["edit", "writing"], ["patch", "writing"], ["create", "writing"],
      ["bash", "executing"], ["exec", "executing"], ["shell", "executing"], ["test", "executing"],
      ["webfetch", "web"], ["websearch", "web"], ["fetch", "web"], ["curl", "web"],
      ["memory", "memory"], ["compact", "memory"], ["history", "memory"], ["rag", "memory"],
      ["task", "delegating"], ["subagent", "delegating"], ["delegate", "delegating"],
      ["spawn", "delegating"], ["agent", "delegating"],
    ]
    for (const [tool, intent] of cases) expect(resolveToolIntent(tool)).toBe(intent)
  })

  test("unknown and malformed names think rather than throwing or painting a wrong icon", () => {
    for (const tool of ["todo", "unknown", "", "   "]) expect(resolveToolIntent(tool)).toBe("thinking")
    expect(resolveToolIntent(undefined as unknown as string)).toBe("thinking")
  })

  test("tool names are folded case-insensitively", () => {
    expect(resolveToolIntent("WebFetch")).toBe("web")
    expect(resolveToolIntent("BASH")).toBe("executing")
  })

  test("first matching family wins", () => {
    // "websearch" matches both the web and search regexes of the same family; no cross-family tool wins twice.
    expect(resolveToolIntent("websearch")).toBe("web")
    expect(resolveToolIntent("memory-read")).toBe("reading")
  })
})

describe("withIntentGlyph", () => {
  // A representative stripe line: one leading glyph cell, then plain text.
  const text = "\u25CE work idle 0:37 / 1:00 · work · up 2m 09s"

  test("swaps only the leading cell of a stripe line and leaves the rest byte-identical", () => {
    const swapped = withIntentGlyph(text, "writing")
    expect(swapped.glyph).toBe(AGENT_ICONS.writing.nerd)
    expect(swapped.rest).toBe(text.slice(1))
    expect(stringWidth(swapped.glyph + swapped.rest)).toBe(stringWidth(text))
  })

  test("the ascii swap keeps the same width", () => {
    const swapped = withIntentGlyph(text, "executing", true)
    expect(swapped.glyph).toBe("$")
    expect(stringWidth(swapped.glyph + swapped.rest)).toBe(stringWidth(text))
  })

  test("an unknown intent falls back to the thinking cell instead of an empty glyph", () => {
    expect(intentGlyph("bogus" as AgentIntent)).toBe(AGENT_ICONS.thinking.nerd)
  })
})

describe("intentAccent", () => {
  test("maps every intent onto an available theme-token key", () => {
    expect(intentAccent("reading")).toBe("info")
    expect(intentAccent("web")).toBe("info")
    expect(intentAccent("writing")).toBe("warning")
    expect(intentAccent("executing")).toBe("warning")
    expect(intentAccent("waiting")).toBe("warning")
    expect(intentAccent("delegating")).toBe("info")
    expect(intentAccent("done")).toBe("success")
    expect(intentAccent("error")).toBe("error")
    expect(intentAccent("thinking")).toBe("muted")
    expect(intentAccent("memory")).toBe("muted")
  })

  test("the expiry window is short enough to feel live but long enough to read the icon", () => {
    expect(INTENT_TTL_MS).toBeGreaterThan(0)
    expect(INTENT_TTL_MS).toBeLessThanOrEqual(10_000)
  })
})

describe("live tool-use lifecycle", () => {
  const SID = "ses_live"
  const fold = (signals: readonly IntentSignal[]): ActivityMap =>
    signals.reduce<ActivityMap>((state, signal) => applyIntentSignal(state, signal), {})
  const input = (callID: string, name: string): IntentSignal => ({ type: "tool-input", sessionID: SID, callID, name })

  test("a tool's name sets the icon when its input starts, not on a timer", () => {
    const state = fold([input("c1", "read"), input("c2", "bash")])
    expect(intentForActivity(state[SID])).toBe("executing") // newest call wins
    expect(state[SID]?.calls).toEqual({ c1: "reading", c2: "executing" })
  })

  test("a progress beat keeps a long-running tool visible and marks an unknown in-flight call as executing", () => {
    const started = fold([input("c1", "read")])
    expect(applyIntentSignal(started, { type: "tool-progress", sessionID: SID, callID: "c1" })).toBe(started)
    // Mounted mid-call: no name was ever seen, but progress is still live activity.
    const resumed = fold([{ type: "tool-progress", sessionID: SID, callID: "c9" }])
    expect(intentForActivity(resumed[SID])).toBe("executing")
  })

  test("a finished tool falls back to the next still-running tool, then to the breath", () => {
    const two = fold([input("c1", "read"), input("c2", "bash")])
    const afterBash = applyIntentSignal(two, { type: "tool-success", sessionID: SID, callID: "c2" })
    expect(intentForActivity(afterBash[SID])).toBe("reading")
    const afterRead = applyIntentSignal(afterBash, { type: "tool-success", sessionID: SID, callID: "c1" })
    expect(intentForActivity(afterRead[SID])).toBeUndefined()
  })

  test("failure flips to the error face and removes the failed call", () => {
    const failed = fold([input("c1", "bash"), { type: "tool-failed", sessionID: SID, callID: "c1" }])
    expect(intentForActivity(failed[SID])).toBe("error")
    expect(failed[SID]?.calls).toEqual({})
  })

  test("a permission prompt shows approval until the human replies", () => {
    const asked = fold([input("c1", "read"), { type: "permission-asked", sessionID: SID }])
    expect(intentForActivity(asked[SID])).toBe("waiting")
    const replied = applyIntentSignal(asked, { type: "permission-replied", sessionID: SID })
    expect(intentForActivity(replied[SID])).toBe("reading")
  })

  test("execution boundaries clear stale tools and report the turn's outcome", () => {
    const started = fold([input("c1", "read"), { type: "execution-started", sessionID: SID }])
    expect(started[SID]).toEqual({ calls: {}, notice: "thinking" })
    expect(intentForActivity(applyIntentSignal(started, { type: "execution-succeeded", sessionID: SID })[SID])).toBe("done")
    expect(intentForActivity(applyIntentSignal(started, { type: "execution-failed", sessionID: SID })[SID])).toBe("error")
    expect(intentForActivity(applyIntentSignal(started, { type: "execution-interrupted", sessionID: SID })[SID])).toBeUndefined()
  })

  test("sessions stay isolated — another session's tool never steals this pill's icon", () => {
    const state = applyIntentSignal({ [SID]: NO_ACTIVITY }, { type: "tool-input", sessionID: "ses_other", callID: "c1", name: "bash" })
    expect(intentForActivity(state[SID])).toBeUndefined()
    expect(intentForActivity(state["ses_other"])).toBe("executing")
  })

  test("an interrupted turn drops the session's entry instead of leaving an empty one behind", () => {
    const started = fold([input("c1", "read")])
    const interrupted = applyIntentSignal(started, { type: "execution-interrupted", sessionID: SID })
    expect(SID in interrupted).toBe(false)
  })

  test("clearing the last call or the last notice prunes the entry, so the map cannot grow per session", () => {
    const oneCall = fold([input("c1", "read")])
    expect(SID in applyIntentSignal(oneCall, { type: "tool-success", sessionID: SID, callID: "c1" })).toBe(false)
    const askedOnly = fold([{ type: "permission-asked", sessionID: SID }])
    expect(SID in applyIntentSignal(askedOnly, { type: "permission-replied", sessionID: SID })).toBe(false)
    // A notice with no calls is still shown, so its entry stays until the fade.
    const failed = fold([input("c1", "bash"), { type: "tool-failed", sessionID: SID, callID: "c1" }])
    expect(failed[SID]?.notice).toBe("error")
  })

  test("irrelevant completion signals do not mutate the map", () => {
    const state = fold([input("c1", "read")])
    const staleSuccess = applyIntentSignal(state, { type: "tool-success", sessionID: SID, callID: "never-started" })
    expect(staleSuccess).toBe(state)
  })
})

describe("tool-result-timed icons", () => {
  const SID = "ses_preparing"
  const fold = (signals: readonly IntentSignal[]): ActivityMap =>
    signals.reduce<ActivityMap>((state, signal) => applyIntentSignal(state, signal), {})

  test("only notices arm the fade timer — an in-flight tool has no local expiry", () => {
    for (const type of ["permission-asked", "execution-started", "execution-succeeded", "execution-failed", "tool-failed"]) {
      expect(NOTICE_SIGNALS.has(type as IntentSignal["type"])).toBe(true)
    }
    for (const type of ["tool-input", "tool-progress", "tool-success", "permission-replied", "execution-interrupted"]) {
      expect(NOTICE_SIGNALS.has(type as IntentSignal["type"])).toBe(false)
    }
  })

  test("a delegated task keeps its icon across expiry beats while the child prepares", () => {
    let activity = fold([
      { type: "execution-started", sessionID: SID },
      { type: "tool-input", sessionID: SID, callID: "task-1", name: "task" },
    ])
    expect(intentForActivity(activity[SID])).toBe("delegating")
    // Every TTL beat is a no-op: no tool result has been emitted yet, so the pill must not fall back
    // to the goal-active breath. This is the screenshot case — a still-preparing delegated child.
    for (let beat = 0; beat < 100; beat++) {
      const faded = fadeNotice(activity, SID)
      expect(faded).toBe(activity)
      expect(intentForActivity(faded[SID])).toBe("delegating")
    }
    // The host's tool result is what retires the icon, not the clock.
    activity = applyIntentSignal(activity, { type: "tool-success", sessionID: SID, callID: "task-1" })
    expect(intentForActivity(activity[SID])).toBeUndefined()
  })

  test("an expiry beat fades a notice but leaves other tools visible", () => {
    const withNotice = fold([
      { type: "tool-input", sessionID: SID, callID: "c1", name: "read" },
      { type: "tool-input", sessionID: SID, callID: "c2", name: "write" },
      { type: "tool-failed", sessionID: SID, callID: "c1" },
    ])
    expect(intentForActivity(withNotice[SID])).toBe("error") // notice outranks the running tool
    const faded = fadeNotice(withNotice, SID)
    expect(faded[SID]?.notice).toBeUndefined()
    expect(faded[SID]?.calls).toEqual({ c2: "writing" })
    expect(intentForActivity(faded[SID])).toBe("writing")
    expect(fadeNotice(faded, SID)).toBe(faded) // idempotent
  })

  test("fading the only notice of a call-free session drops its entry", () => {
    const withNotice = fold([{ type: "execution-succeeded", sessionID: SID }])
    const faded = fadeNotice(withNotice, SID)
    expect(SID in faded).toBe(false)
  })

  test("no session or no notice means the expiry beat does not allocate a map", () => {
    const calls = fold([{ type: "tool-input", sessionID: SID, callID: "c1", name: "bash" }])
    expect(fadeNotice(calls, SID)).toBe(calls)
    expect(fadeNotice(calls, "ses_other")).toBe(calls)
  })

})

describe("activity-map sweep for orphaned in-flight entries", () => {
  test("drops an in-flight-only entry whose session is no longer known, keeps known sessions untouched", () => {
    const known = "ses_known"
    const orphaned = "ses_orphaned"
    const activity: ActivityMap = {
      [known]: { calls: { "task-1": "delegating" }, notice: undefined },
      [orphaned]: { calls: { "bash-1": "executing" }, notice: undefined },
    }
    const swept = pruneActivityMapToKnownSessions(activity, { [known]: {} })
    expect(Object.keys(swept)).toEqual([known])
    expect(swept[known]).toBe(activity[known]) // the surviving entry is not copied or altered
    expect(intentForActivity(swept[known])).toBe("delegating")
  })

  test("returns the same map reference when every activity session is known (no re-render)", () => {
    const activity: ActivityMap = { ses_a: { calls: { c1: "reading" }, notice: undefined } }
    expect(pruneActivityMapToKnownSessions(activity, { ses_a: {} })).toBe(activity)
    const empty: ActivityMap = {}
    expect(pruneActivityMapToKnownSessions(empty, {})).toBe(empty)
  })

  test("an empty known-session set drops every entry — nothing can paint without a known goal entry", () => {
    const activity: ActivityMap = {
      ses_a: { calls: { c1: "reading" }, notice: undefined },
      ses_b: { calls: {}, notice: "done" },
    }
    expect(pruneActivityMapToKnownSessions(activity, {})).toEqual({})
  })
})

describe("intent fade timer bookkeeping", () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  test("clearIntent cancels a pending fade so an interrupted turn's stale timer never fires", async () => {
    const timers = createTimerBookkeeping()
    let fired = 0
    timers.noteIntent("ses_a", 10, () => { fired += 1 })
    timers.clearIntent("ses_a")
    timers.noteIntent("ses_b", 10, () => { fired += 10 })
    await wait(40)
    expect(fired).toBe(10) // only the un-cleared session's timer fired
    timers.dispose()
  })
})
