import { describe, expect, test } from "bun:test"
import type { PeerWait } from "../../src/core/coordinator/peer-wait.ts"
import { createWorkLoopWatcher, WORK_IDLE_MS } from "../../src/plugin/goal-loop/work-watcher.ts"

/** Let the arm-time flow resolution land before a report or tick reads it. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe("work loop parks on a peer merge", () => {
  test("a live peer wait suppresses the idle wake and clears the countdown", async () => {
    let now = 1_000_000
    const sent: string[] = []
    let wait: PeerWait | undefined = { slug: "mine", peer: "other", heartbeatAt: "2026-12-24T10:00:00Z", stalled: false }
    const watcher = createWorkLoopWatcher({
      enabled: true,
      now: () => now,
      isIdle: async () => true,
      send: async (_sessionID, text) => { sent.push(text) },
      peerWait: async () => wait,
      probeTimeoutMs: 1000,
    })
    watcher.arm("ses_1")
    await settle()
    now += WORK_IDLE_MS
    await watcher.tick()
    expect(sent).toHaveLength(0)
    // Parked means no countdown is painted: the idle clock is cleared, not left running.
    expect(watcher.snapshot("ses_1")?.idleSinceMs).toBeUndefined()

    // The peer's heartbeat stops advancing and its lock reads stalled: one turn to recover it.
    wait = { ...(wait as PeerWait), stalled: true }
    await watcher.tick()
    now += WORK_IDLE_MS
    await watcher.tick()
    expect(sent).toHaveLength(1)
  })

  test("a failed peer read keeps the idle cadence instead of parking on unknown", async () => {
    let now = 1_000_000
    const sent: string[] = []
    const watcher = createWorkLoopWatcher({
      enabled: true,
      now: () => now,
      isIdle: async () => true,
      send: async (_sessionID, text) => { sent.push(text) },
      peerWait: async () => { throw new Error("state read failed") },
      probeTimeoutMs: 1000,
    })
    watcher.arm("ses_1")
    await settle()
    await watcher.tick()
    now += WORK_IDLE_MS
    await watcher.tick()
    expect(sent).toHaveLength(1)
  })

  test("a session with no peer wait wakes exactly as before", async () => {
    let now = 1_000_000
    const sent: string[] = []
    const watcher = createWorkLoopWatcher({
      enabled: true,
      now: () => now,
      isIdle: async () => true,
      send: async (_sessionID, text) => { sent.push(text) },
      peerWait: async () => undefined,
      probeTimeoutMs: 1000,
    })
    watcher.arm("ses_1")
    await settle()
    await watcher.tick()
    now += WORK_IDLE_MS
    await watcher.tick()
    expect(sent).toHaveLength(1)
  })
})
