/**
 * The event pump's session-keyed dedupe mark (`lastSessionReport`) must not outlive its session:
 * on `session.deleted` the pump forgets the mark and notifies the wiring callback (which drops the
 * setup-owned session maps), so a long-lived plugin does not accumulate one entry per deleted
 * session. The mark's replay protection itself is unchanged for sessions that still exist.
 */
import { describe, expect, test } from "bun:test"
import { startEventPump } from "../../src/plugin/hooks/events.ts"

type ScriptedEvent = { readonly id: string; readonly type: string; readonly data: { readonly sessionID: string } }

const succeeded = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.succeeded", data: { sessionID } })
const failed = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.failed", data: { sessionID } })
const interrupted = (id: string, sessionID: string): ScriptedEvent => ({ id, type: "session.execution.interrupted", data: { sessionID } })
const deleted = (sessionID: string): ScriptedEvent => ({ id: `deleted-${sessionID}`, type: "session.deleted", data: { sessionID } })

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const until = Date.now() + timeoutMs
  while (Date.now() < until && !predicate()) await new Promise((resolve) => setTimeout(resolve, 10))
  if (!predicate()) throw new Error("timed out waiting for the event pump")
}

function runPump(events: readonly ScriptedEvent[], onSessionDeleted: (sessionID: string) => void, onSessionReport?: (sessionID: string) => void) {
  const lifetime = new AbortController()
  let contextReads = 0
  const warnings: string[] = []
  const stored = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => stored.get(key),
    set: async (key: string, value: unknown) => void stored.set(key, value),
    remove: async (key: string) => void stored.delete(key),
    scan: async ({ prefix }: { prefix: string }) => ({
      entries: [...stored].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    }),
  }
  const messages = [{ type: "assistant", content: [{ type: "text", text: "session report body" }] }]
  const noop = () => {}
  const ctx = {
    storage,
    session: {
      context: async () => {
        contextReads += 1
        return messages
      },
    },
    event: {
      subscribe: ({ signal }: { signal?: AbortSignal }) =>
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
    controller: stub as never,
    background: stub as never,
    compactor: stub as never,
    onSessionDeleted,
    onSessionReport,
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
