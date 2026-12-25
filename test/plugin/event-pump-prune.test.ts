/**
 * The event pump's session-keyed dedupe history (`recentSessionReports`) must not outlive its session:
 * on `session.deleted` the pump forgets the history and notifies the wiring callback (which drops the
 * setup-owned session maps), so a long-lived plugin does not accumulate one entry per deleted
 * session. Replay protection remains bounded for sessions that still exist.
 *
 * The same harness pins the pump's failure paths: model-selection forwarding and its shape
 * filtering, execution-started forwarding, a throwing wiring callback, a failed context read
 * or save (both leave the turn capturable on replay), shape-invalid stored reports, and
 * reconnect after a dropped event stream. Every failure must leave a log line and never stop
 * the pump.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { startEventPump } from "../../src/plugin/hooks/events.ts"
import { handoffPathForSession } from "../../src/plugin/goal-loop/work-directive.ts"
import { createResearchModeStore, type ResearchModeStore } from "../../src/runtime/research-mode.ts"
import { RESEARCH_FINDING_PREFIX } from "../../src/runtime/research-backlog.ts"

type ScriptedEvent = {
  readonly id: string
  readonly type: string
  readonly data: Record<string, unknown>
  readonly location?: { readonly directory?: string }
}

const started = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.started", data: { sessionID } })
const succeeded = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.succeeded", data: { sessionID } })
const failed = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.failed", data: { sessionID } })
const interrupted = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.interrupted", data: { sessionID } })
const deleted = (sessionID: string): ScriptedEvent => ({ id: `deleted-${sessionID}`, type: "session.deleted", data: { sessionID } })
const modelSelected = (id: string, data: Record<string, unknown>): ScriptedEvent => ({ id, type: "session.model.selected", data })

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 3_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until && !(await predicate())) await new Promise((resolve) => setTimeout(resolve, 10))
  if (!(await predicate())) throw new Error("timed out waiting for the event pump")
}

interface PumpOptions {
  readonly onSessionModelSelected?: (sessionID: string, model: { id: string; providerID: string; variant?: string }, previous?: { id: string; providerID: string; variant?: string }) => void
  readonly onSessionActive?: (sessionID: string) => void
  /** Make the session context read reject. */
  readonly contextError?: Error
  /** Make the report save reject. */
  readonly saveError?: Error
  /** Reports already in storage before the pump starts. */
  readonly initialStored?: ReadonlyArray<readonly [string, unknown]>
  /** Session project directory used when an event has no location. */
  readonly directory?: string
  /** Transcript the context read returns. */
  readonly messages?: readonly unknown[]
  /** Mutate research mode while the terminal turn's context is being read. */
  readonly onContextRead?: () => void | Promise<void>
  readonly researchMode?: ResearchModeStore
  readonly onResearchReport?: (sessionID: string, text: string) => Promise<void>
  /** Replace the default scripted subscription (used to script reconnects). */
  readonly subscribe?: (signal?: AbortSignal) => AsyncIterable<ScriptedEvent>
}

function runPump(
  events: readonly ScriptedEvent[],
  onSessionDeleted: (sessionID: string) => void,
  onSessionReport?: (sessionID: string, text?: string, turnKey?: string) => void,
  options: PumpOptions = {},
) {
  const lifetime = new AbortController()
  let contextReads = 0
  const warnings: string[] = []
  const stored = new Map<string, unknown>(options.initialStored)
  const storage = {
    get: async (key: string) => stored.get(key),
    set: async (key: string, value: unknown) => {
      if (options.saveError) throw options.saveError
      stored.set(key, value)
    },
    remove: async (key: string) => void stored.delete(key),
    scan: async ({ prefix }: { prefix: string }) => ({
      entries: [...stored].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    }),
  }
  const messages = options.messages ?? [{ type: "assistant", content: [{ type: "text", text: "session report body" }] }]
  const noop = () => {}
  const ctx = {
    storage,
    location: { directory: options.directory ?? "" },
    session: {
      context: async () => {
        contextReads += 1
        await options.onContextRead?.()
        if (options.contextError) throw options.contextError
        return messages
      },
    },
    event: {
      subscribe: ({ signal }: { signal?: AbortSignal }) =>
        options.subscribe?.(signal) ??
        (async function* () {
          for (const event of events) yield event
          await new Promise<void>((resolve) => {
            if (signal?.aborted) resolve()
            else signal?.addEventListener("abort", () => resolve(), { once: true })
          })
        })(),
    },
  }
  const log = {
    info: noop,
    error: noop,
    warn: (message: string) => void warnings.push(message),
  }
  const stub = new Proxy({}, { get: () => noop })
  startEventPump({
    ctx: ctx as never,
    log: log as never,
    probe: false,
    lifetime,
    background: stub as never,
    compactor: stub as never,
    onSessionDeleted,
    onSessionReport,
    researchMode: options.researchMode,
    onResearchReport: options.onResearchReport,
    onSessionActive: options.onSessionActive,
    onSessionModelSelected: options.onSessionModelSelected,
  })
  return {
    get contextReads() {
      return contextReads
    },
    warnings,
    stored,
    stop: () => lifetime.abort(),
  }
}

describe("event pump session-map prune", () => {
  test("a succeeded turn forwards its captured report text to the work watcher", async () => {
    const reports: Array<{ sessionID: string; text?: string; turnKey?: string }> = []
    const pump = runPump(
      [succeeded("turn-exhausted", "ses_a")],
      () => {},
      (sessionID, text, turnKey) => void reports.push({ sessionID, text, turnKey }),
      { messages: [{ type: "assistant", content: [{ type: "text", text: "`sha` exhausted: 1 short line, hash+why; nothing to fix." }] }] },
    )
    try {
      await waitFor(() => reports.length === 1)
      expect(reports[0]!.sessionID).toBe("ses_a")
      expect(reports[0]!.text).toContain("exhausted: 1 short line")
      expect(reports[0]!.turnKey).toBe("turn-exhausted")
    } finally {
      pump.stop()
    }
  })

  test("a successful research-first turn files its marked report and leaves cleanup to the next wake", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research", "research-first")
    const filed: Array<{ sessionID: string; text: string }> = []
    const finding = { id: "research-one", title: "Title", finding: "Finding", improvement: "Improve", evidence: ["evidence"] }
    const pump = runPump(
      [succeeded("turn-research", "ses_research")],
      () => {},
      undefined,
      {
        researchMode,
        onResearchReport: async (sessionID, text) => { filed.push({ sessionID, text }) },
        messages: [{ type: "assistant", content: [{ type: "text", text: `Research report\n${RESEARCH_FINDING_PREFIX}${JSON.stringify(finding)}` }] }],
      },
    )
    try {
      await waitFor(() => filed.length === 1)
      expect(filed[0]!.sessionID).toBe("ses_research")
      expect(filed[0]!.text).toContain(RESEARCH_FINDING_PREFIX)
      expect(await researchMode.isActive("ses_research")).toBe(true)
    } finally {
      pump.stop()
    }
  })

  test("a same-mode research restart through another store invalidates a stale turn", async () => {
    const stored = new Map<string, unknown>()
    const storage = {
      get: async (key: string) => stored.get(key),
      set: async (key: string, value: unknown) => { stored.set(key, value) },
      remove: async (key: string) => { stored.delete(key) },
      scan: async () => ({ entries: [] }),
    }
    const captureMode = createResearchModeStore(storage)
    const wakeMode = createResearchModeStore(storage)
    const sessionID = "ses_research_restart"
    await captureMode.activate(sessionID, "research-first")
    let contextMutated = false
    let finalEvent = 0
    let filed = 0
    const finding = { id: "research-one", title: "Title", finding: "Finding", improvement: "Improve", evidence: ["evidence"] }
    const pump = runPump(
      [succeeded("turn-research", sessionID), modelSelected("final", { sessionID, model: { id: "m", providerID: "p" } })],
      () => {},
      undefined,
      {
        researchMode: captureMode,
        onResearchReport: async () => { filed += 1 },
        onContextRead: async () => {
          await wakeMode.deactivate(sessionID)
          await wakeMode.activate(sessionID, "research-first")
          contextMutated = true
        },
        onSessionModelSelected: () => { finalEvent += 1 },
        messages: [{ type: "assistant", content: [{ type: "text", text: `${RESEARCH_FINDING_PREFIX}${JSON.stringify(finding)}` }] }],
      },
    )
    try {
      await waitFor(() => finalEvent === 1)
      expect(contextMutated).toBe(true)
      expect(filed).toBe(0)
    } finally {
      pump.stop()
    }
  })

  test("a filed research finding still reaches the watcher when research mode clears mid-capture", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research", "research-first")
    const reports: Array<{ sessionID: string; text?: string; turnKey?: string }> = []
    const finding = { id: "research-one", title: "Title", finding: "Finding", improvement: "Improve", evidence: ["evidence"] }
    const pump = runPump(
      [succeeded("turn-research", "ses_research")],
      () => {},
      (sessionID, text, turnKey) => void reports.push({ sessionID, text, turnKey }),
      {
        researchMode,
        onResearchReport: async () => {
          // Simulate a wake prompt clearing research mode during the async file operation.
          await researchMode.deactivate("ses_research")
        },
        messages: [{ type: "assistant", content: [{ type: "text", text: `${RESEARCH_FINDING_PREFIX}${JSON.stringify(finding)}` }] }],
      },
    )
    try {
      await waitFor(() => reports.length === 1)
      expect(reports[0]!.sessionID).toBe("ses_research")
      expect(reports[0]!.turnKey).toBe("turn-research")
    } finally {
      pump.stop()
    }
  })


  test("plain research ends without filing a backlog finding", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research")
    let filed = 0
    let reports = 0
    const pump = runPump(
      [succeeded("turn-research", "ses_research")],
      () => {},
      () => { reports += 1 },
      { researchMode, onResearchReport: async () => { filed += 1 } },
    )
    try {
      await waitFor(() => reports === 1)
      expect(filed).toBe(0)
    } finally {
      pump.stop()
    }
  })

  test("an unmarked actionable research response still reaches the watcher so the cycle advances", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research", "research-first")
    let reports = 0
    const pump = runPump(
      [succeeded("turn-research", "ses_research")],
      () => {},
      () => { reports += 1 },
      {
        researchMode,
        onResearchReport: async () => {},
        messages: [{ type: "assistant", content: [{ type: "text", text: "Actionable but unmarked" }] }],
      },
    )
    try {
      await waitFor(() => reports === 1)
      expect(pump.warnings.some((w) => w.includes("no finding marker"))).toBe(true)
      expect(await researchMode.isActive("ses_research")).toBe(true)
    } finally {
      pump.stop()
    }
  })

  test("the exact no-finding sentinel finishes without a backlog write", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research", "research-first")
    let reports = 0
    const pump = runPump(
      [succeeded("turn-research", "ses_research")],
      () => {},
      () => { reports += 1 },
      {
        researchMode,
        onResearchReport: async () => {},
        messages: [{ type: "assistant", content: [{ type: "text", text: "No research finding." }] }],
      },
    )
    try {
      await waitFor(() => reports === 1)
    } finally {
      pump.stop()
    }
  })

  test("a filing failure still reaches the watcher once; the replayed turn is not re-filed", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research", "research-first")
    const reports: string[] = []
    let attempts = 0
    const pump = runPump(
      [succeeded("turn-research", "ses_research"), succeeded("turn-research", "ses_research")],
      () => {},
      (_sessionID, text) => { reports.push(text ?? "") },
      {
        researchMode,
        onResearchReport: async () => {
          attempts += 1
          if (attempts === 1) throw new Error("backlog write failed")
        },
        messages: [{ type: "assistant", content: [{ type: "text", text: `${RESEARCH_FINDING_PREFIX}${JSON.stringify({ id: "research-one", title: "Title", finding: "Finding", improvement: "Improve", evidence: ["evidence"] })}` }] }],
      },
    )
    try {
      await waitFor(() => attempts === 1 && reports.length === 1)
      expect(reports).toHaveLength(1)
      expect(pump.warnings.some((w) => w.includes("research finding capture failed"))).toBe(true)
    } finally {
      pump.stop()
    }
  })

  test("a failed research turn does not file or end research mode", async () => {
    const researchMode = createResearchModeStore()
    await researchMode.activate("ses_research", "research-first")
    let filed = 0
    const pump = runPump(
      [failed("turn-failed", "ses_research")],
      () => {},
      undefined,
      { researchMode, onResearchReport: async () => { filed += 1 } },
    )
    try {
      await waitFor(() => pump.contextReads === 1)
      expect(filed).toBe(0)
      expect(await researchMode.isActive("ses_research")).toBe(true)
    } finally {
      pump.stop()
    }
  })

  test("recent turn keys suppress replays in original order", async () => {
    const reports: Array<{ sessionID: string; text?: string; turnKey?: string }> = []
    let observedFinalEvent = 0
    const pump = runPump(
      [
        succeeded("turn-1", "ses_a"),
        succeeded("turn-2", "ses_a"),
        succeeded("turn-1", "ses_a"),
        succeeded("turn-2", "ses_a"),
        succeeded("turn-3", "ses_a"),
        succeeded("turn-1", "ses_a"),
        modelSelected("final", { sessionID: "ses_a", model: { id: "m", providerID: "p" } }),
      ],
      () => {},
      (sessionID, text, turnKey) => void reports.push({ sessionID, text, turnKey }),
      { onSessionModelSelected: () => { observedFinalEvent += 1 } },
    )
    try {
      await waitFor(() => observedFinalEvent === 1)
      expect(reports.map((report) => report.turnKey)).toEqual(["turn-1", "turn-2", "turn-3"])
      expect(pump.contextReads).toBe(3)
    } finally {
      pump.stop()
    }
  })

  test("session.deleted forgets the dedupe mark and notifies the wiring callback once, keyed by session", async () => {
    const forgotten: string[] = []
    const pump = runPump(
      [
        succeeded("turn-1", "ses_a"),
        succeeded("turn-1", "ses_a"), // replayed terminal event: still deduped while ses_a exists
        deleted("ses_a"),
        succeeded("turn-1", "ses_a"), // same turn id after the prune: captured again
      ],
      (sessionID) => void forgotten.push(sessionID),
    )
    try {
      // Exactly two context reads: the first capture and the post-prune re-capture. The replay
      // between them was deduped, which is what makes the second read proof of the prune.
      await waitFor(() => pump.contextReads === 2)
      expect(forgotten).toEqual(["ses_a"])
    } finally {
      pump.stop()
    }
  })

  test("a replayed session deletion notifies cleanup once", async () => {
    const forgotten: string[] = []
    const pump = runPump(
      [deleted("ses_a"), deleted("ses_a"), succeeded("turn-1", "ses_a")],
      (sessionID) => void forgotten.push(sessionID),
    )
    try {
      await waitFor(() => pump.contextReads === 1)
      expect(forgotten).toEqual(["ses_a"])
    } finally {
      pump.stop()
    }
  })

  test("session.deleted removes only the deleted session's handoff in its project directory", async () => {
    const root = mkdtempSync(join(tmpdir(), "goal-loop-handoff-delete-"))
    mkdirSync(join(root, ".goal-loop"), { recursive: true })
    const deletedFile = join(root, handoffPathForSession("ses_a"))
    const otherFile = join(root, handoffPathForSession("ses_other"))
    const legacyFile = join(root, ".goal-loop", "handoff.md")
    writeFileSync(deletedFile, "deleted session note")
    writeFileSync(otherFile, "other session note")
    writeFileSync(legacyFile, "legacy shared note")

    const pump = runPump(
      [{ ...deleted("ses_a"), location: { directory: root } }],
      () => {},
      undefined,
      { directory: root },
    )
    try {
      await waitFor(() => !existsSync(deletedFile))
      expect(readFileSync(otherFile, "utf8")).toBe("other session note")
      expect(readFileSync(legacyFile, "utf8")).toBe("legacy shared note")
    } finally {
      pump.stop()
      rmSync(root, { recursive: true, force: true })
    }
  })

  test("deleting a different session leaves this session's dedupe mark intact", async () => {
    const forgotten: string[] = []
    const pump = runPump(
      [succeeded("turn-1", "ses_a"), deleted("ses_other"), succeeded("turn-1", "ses_a"), succeeded("turn-2", "ses_a")],
      (sessionID) => void forgotten.push(sessionID),
    )
    try {
      // turn-1 replay stays deduped (one read); only the fresh turn-2 reads context.
      await waitFor(() => pump.contextReads === 2)
      expect(forgotten).toEqual(["ses_other"])
      expect(pump.contextReads).toBe(2)
    } finally {
      pump.stop()
    }
  })

  test("only a succeeded terminal turn notifies the work-loop report callback", async () => {
    const reported: string[] = []
    const pump = runPump(
      [failed("turn-1", "ses_a"), interrupted("turn-2", "ses_a"), succeeded("turn-3", "ses_a")],
      () => {},
      (sessionID) => void reported.push(sessionID),
    )
    try {
      // All three terminal turns carry text and are captured; only the succeeded one is a report.
      await waitFor(() => pump.contextReads === 3)
      expect(reported).toEqual(["ses_a"])
    } finally {
      pump.stop()
    }
  })

  test("a throwing wiring callback is logged and does not stop the pump", async () => {
    const pump = runPump(
      [succeeded("turn-1", "ses_a"), deleted("ses_a"), succeeded("turn-2", "ses_a")],
      () => {
        throw new Error("wiring callback broke")
      },
    )
    try {
      await waitFor(() => pump.contextReads === 2)
      expect(pump.warnings.some((warning) => warning.includes("session cleanup"))).toBe(true)
    } finally {
      pump.stop()
    }
  })
})

describe("event pump model-selection forwarding", () => {
  test("a replayed model selection is forwarded once", async () => {
    const seen: string[] = []
    const event = modelSelected("ms-1", { sessionID: "ses_a", model: { id: "m1", providerID: "p1" } })
    const pump = runPump(
      [event, event, succeeded("turn-1", "ses_a")],
      () => {},
      undefined,
      { onSessionModelSelected: (sessionID) => void seen.push(sessionID) },
    )
    try {
      await waitFor(() => pump.contextReads === 1)
      expect(seen).toEqual(["ses_a"])
    } finally {
      pump.stop()
    }
  })

  test("a valid model selection is forwarded with id, provider and variant", async () => {
    const seen: Array<{ sessionID: string; model: unknown }> = []
    const pump = runPump(
      [modelSelected("ms-1", { sessionID: "ses_a", model: { id: "m1", providerID: "p1", variant: "fast" } })],
      () => {},
      undefined,
      { onSessionModelSelected: (sessionID, model) => void seen.push({ sessionID, model }) },
    )
    try {
      await waitFor(() => seen.length === 1)
      expect(seen[0]?.sessionID).toBe("ses_a")
      expect(seen[0]?.model).toEqual({ id: "m1", providerID: "p1", variant: "fast" })
    } finally {
      pump.stop()
    }
  })

  test("the previous selection is forwarded so a switch can be told from a re-select", async () => {
    const seen: Array<{ sessionID: string; model: unknown; previous: unknown }> = []
    const pump = runPump(
      [
        modelSelected("ms-1", { sessionID: "ses_a", model: { id: "m2", providerID: "p2", variant: "high" }, previous: { id: "m1", providerID: "p1" } }),
        modelSelected("ms-2", { sessionID: "ses_a", model: { id: "m3", providerID: "p3" }, previous: { id: "m2" } }), // previous without a provider: dropped, not fatal
        modelSelected("ms-3", { sessionID: "ses_a", model: { id: "m4", providerID: "p4" } }), // no previous at all
      ],
      () => {},
      undefined,
      { onSessionModelSelected: (sessionID, model, previous) => void seen.push({ sessionID, model, previous }) },
    )
    try {
      await waitFor(() => seen.length === 3)
      expect(seen[0]?.model).toEqual({ id: "m2", providerID: "p2", variant: "high" })
      expect(seen[0]?.previous).toEqual({ variant: undefined, id: "m1", providerID: "p1" })
      expect(seen[1]?.previous).toBeUndefined()
      expect(seen[2]?.previous).toBeUndefined()
    } finally {
      pump.stop()
    }
  })

  test("a model selection missing its session or model identity is ignored", async () => {
    const seen: Array<{ sessionID: string; model: unknown }> = []
    const pump = runPump(
      [
        modelSelected("ms-1", { model: { id: "m1", providerID: "p1" } }), // no sessionID
        modelSelected("ms-2", { sessionID: "ses_a", model: { providerID: "p1" } }), // no model id
        modelSelected("ms-3", { sessionID: "ses_a", model: { id: "m1" } }), // no provider
        modelSelected("ms-4", { sessionID: "ses_a", model: { id: "m2", providerID: "p2" } }),
      ],
      () => {},
      undefined,
      { onSessionModelSelected: (sessionID, model) => void seen.push({ sessionID, model }) },
    )
    try {
      await waitFor(() => seen.length === 1)
      expect(seen[0]?.sessionID).toBe("ses_a")
      expect(seen[0]?.model).toEqual({ id: "m2", providerID: "p2", variant: undefined })
    } finally {
      pump.stop()
    }
  })

  test("a model selection whose model getter throws is ignored and the pump keeps processing events", async () => {
    const seen: Array<{ sessionID: string; model: unknown }> = []
    const hostile: Record<string, unknown> = { sessionID: "ses_a" }
    Object.defineProperty(hostile, "model", { get: () => { throw new Error("hostile getter") } })
    const pump = runPump(
      [
        modelSelected("ms-hostile", hostile),
        modelSelected("ms-2", { sessionID: "ses_a", model: { id: "m2", providerID: "p2" } }),
      ],
      () => {},
      undefined,
      { onSessionModelSelected: (sessionID, model) => void seen.push({ sessionID, model }) },
    )
    try {
      await waitFor(() => seen.length === 1)
      expect(seen[0]?.model).toEqual({ id: "m2", providerID: "p2", variant: undefined })
    } finally {
      pump.stop()
    }
  })

  test("a throwing model callback is logged and the pump keeps processing events", async () => {
    const pump = runPump(
      [modelSelected("ms-1", { sessionID: "ses_a", model: { id: "m1", providerID: "p1" } }), succeeded("turn-1", "ses_a")],
      () => {},
      undefined,
      {
        onSessionModelSelected: () => {
          throw new Error("model wiring broke")
        },
      },
    )
    try {
      await waitFor(() => pump.contextReads === 1 && pump.warnings.some((warning) => warning.includes("session model callback")))
    } finally {
      pump.stop()
    }
  })
})

describe("event pump execution-started forwarding", () => {
  test("an execution start forwards the session once, keyed by session; a start without a valid session is ignored", async () => {
    const active: string[] = []
    const pump = runPump(
      [
        { id: "start-no-session", type: "session.execution.started", data: {} },
        started("start-1", "ses_a"),
        succeeded("turn-1", "ses_a"),
      ],
      () => {},
      undefined,
      { onSessionActive: (sessionID) => void active.push(sessionID) },
    )
    try {
      await waitFor(() => pump.contextReads === 1)
      expect(active).toEqual(["ses_a"])
    } finally {
      pump.stop()
    }
  })

  test("a replayed execution start does not restart the idle clock again", async () => {
    const active: string[] = []
    const pump = runPump(
      [started("start-1", "ses_a"), started("start-1", "ses_a"), succeeded("turn-1", "ses_a")],
      () => {},
      undefined,
      { onSessionActive: (sessionID) => void active.push(sessionID) },
    )
    try {
      await waitFor(() => pump.contextReads === 1)
      expect(active).toEqual(["ses_a"])
    } finally {
      pump.stop()
    }
  })

  test("a throwing active callback is logged and the pump keeps processing events", async () => {
    const pump = runPump([started("start-1", "ses_a"), succeeded("turn-1", "ses_a")], () => {}, undefined, {
      onSessionActive: () => {
        throw new Error("active wiring broke")
      },
    })
    try {
      await waitFor(() => pump.contextReads === 1 && pump.warnings.some((warning) => warning.includes("session active callback")))
    } finally {
      pump.stop()
    }
  })
})

describe("event pump report-capture failures", () => {
  test("a failed context read is logged and leaves the turn capturable on replay", async () => {
    const pump = runPump([succeeded("turn-1", "ses_a"), succeeded("turn-1", "ses_a")], () => {}, undefined, {
      contextError: new Error("context read broke"),
    })
    try {
      // No dedupe mark is written for a turn that was never saved, so the replay reads again.
      await waitFor(() => pump.contextReads === 2 && pump.warnings.some((warning) => warning.includes("session report context read failed")))
      expect(pump.stored.size).toBe(0)
    } finally {
      pump.stop()
    }
  })

  test("a failed save is logged and leaves the turn capturable on replay", async () => {
    const pump = runPump([succeeded("turn-1", "ses_a"), succeeded("turn-1", "ses_a")], () => {}, undefined, {
      saveError: new Error("disk full"),
    })
    try {
      await waitFor(() => pump.contextReads === 2 && pump.warnings.some((warning) => warning.includes("session report capture failed")))
      expect(pump.stored.size).toBe(0)
    } finally {
      pump.stop()
    }
  })

  test("a turn with no report text saves nothing", async () => {
    const pump = runPump([succeeded("turn-1", "ses_a")], () => {}, undefined, {
      messages: [{ type: "user", content: [{ type: "text", text: "hi" }] }],
    })
    try {
      await waitFor(() => pump.contextReads === 1)
      expect(pump.stored.size).toBe(0)
    } finally {
      pump.stop()
    }
  })

  test("a shape-invalid stored report is reported through the save's error hook", async () => {
    const pump = runPump([succeeded("turn-1", "ses_a")], () => {}, undefined, {
      initialStored: [["goal/session-report/v1/ses_bad", { sessionID: "ses_bad" }]],
    })
    try {
      await waitFor(() => pump.warnings.some((warning) => warning.includes("session report has invalid shape")))
      expect(pump.stored.has("goal/session-report/v1/ses_a")).toBe(true)
    } finally {
      pump.stop()
    }
  })
})

describe("event pump reconnect", () => {
  test("a dropped event stream is logged and resubscribed", async () => {
    let subscriptions = 0
    const pump = runPump([], () => {}, undefined, {
      subscribe: (signal) =>
        (async function* () {
          subscriptions += 1
          if (subscriptions === 1) {
            yield succeeded("turn-1", "ses_a")
            throw new Error("stream dropped")
          }
          yield succeeded("turn-2", "ses_a")
          await new Promise<void>((resolve) => {
            if (signal?.aborted) resolve()
            else signal?.addEventListener("abort", () => resolve(), { once: true })
          })
        })(),
    })
    try {
      // The pump backs off 500ms before reconnecting; the second subscription proves the retry.
      await waitFor(() => pump.contextReads === 2, 5_000)
      expect(subscriptions).toBe(2)
      expect(pump.warnings.some((warning) => warning.includes("event stream dropped"))).toBe(true)
    } finally {
      pump.stop()
    }
  })
})
