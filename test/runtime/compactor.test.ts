import { describe, expect, test } from "bun:test"
import { estimateContextTokens } from "../../src/core/context-size.ts"
import { resolveConfig } from "../../src/core/config.ts"
import type { Notice } from "../../src/core/types.ts"
import { AutoCompactor } from "../../src/runtime/compactor.ts"
import type { Clock } from "../../src/runtime/ports.ts"

const SID = "ses_1"

class FakeClock implements Clock {
  t = 1_000_000
  now = () => this.t
  setTimeout = () => 0
  clearTimeout = () => {}
}

const assistant = (tokens?: Record<string, unknown>) => ({ type: "assistant", ...(tokens ? { tokens } : {}) })

describe("estimateContextTokens", () => {
  test("empty array returns undefined", () => {
    expect(estimateContextTokens([])).toBeUndefined()
  })

  test("assistant with full tokens returns input + cache read + cache write", () => {
    const messages = [assistant({ input: 1_000, output: 500, reasoning: 100, cache: { read: 250_000, write: 10_000 } })]
    expect(estimateContextTokens(messages)).toBe(261_000)
  })

  test("assistant missing tokens returns undefined", () => {
    expect(estimateContextTokens([assistant()])).toBeUndefined()
    expect(estimateContextTokens([assistant({ output: 10 })])).toBeUndefined()
    expect(estimateContextTokens([assistant({ cache: {} })])).toBeUndefined()
  })

  test("user and compaction messages are ignored; the last assistant wins", () => {
    const messages = [
      assistant({ input: 50, cache: { read: 50, write: 50 } }),
      { type: "user", text: "hi" },
      { type: "compaction", summary: "…" },
      assistant({ input: 2_000, cache: { read: 258_000, write: 0 } }),
      { type: "user", text: "again" },
    ]
    expect(estimateContextTokens(messages)).toBe(260_000)
  })

  test("missing cache fields are treated as zero", () => {
    expect(estimateContextTokens([assistant({ input: 1_000 })])).toBe(1_000)
    expect(estimateContextTokens([assistant({ input: 1_000, cache: { read: 500 } })])).toBe(1_500)
  })
})

interface Harness {
  clock: FakeClock
  notices: Notice[]
  warnings: string[]
  compactCalls: string[]
  coldCompactCalls: string[]
  contextCalls: number
  setContext: (messages: readonly unknown[] | Error) => void
  setCompact: (fn: (sessionID: string) => Promise<void>) => void
  setBusy: (value: boolean) => void
  compactor: AutoCompactor
}

function harness(options: Record<string, unknown> = {}): Harness {
  const clock = new FakeClock()
  const notices: Notice[] = []
  const warnings: string[] = []
  const infos: string[] = []
  const compactCalls: string[] = []
  const coldCompactCalls: string[] = []
  let contextCalls = 0
  let busy = false
  let context: readonly unknown[] | Error = [assistant({ input: 10_000, cache: { read: 255_000, write: 0 } })]
  let compactImpl: (sessionID: string) => Promise<void> = async () => {}
  const silent = {
    info: (m: string) => void infos.push(m),
    warn: (m: string) => void warnings.push(m),
    error: (m: string) => void warnings.push(m),
  }
  const compactor = new AutoCompactor({
    config: resolveConfig(options),
    compact: async (sessionID, opts) => {
      compactCalls.push(sessionID)
      if (opts?.cold) coldCompactCalls.push(sessionID)
      return compactImpl(sessionID)
    },
    context: async () => {
      contextCalls += 1
      if (context instanceof Error) throw context
      return context
    },
    emitter: { changed: () => {}, notice: (n) => void notices.push(n) },
    clock,
    log: silent,
    isBusy: async () => busy,
  })
  return {
    clock,
    notices,
    warnings,
    compactCalls,
    coldCompactCalls,
    get contextCalls() {
      return contextCalls
    },
    setContext: (m) => void (context = m),
    setCompact: (fn) => void (compactImpl = fn),
    setBusy: (value) => void (busy = value),
    compactor,
  }
}

describe("AutoCompactor.compactAtBoundary", () => {
  test("compactOnLoopIteration=false returns disabled without reading the context or compacting", async () => {
    const h = harness({ compactOnLoopIteration: false })
    const result = await h.compactor.compactAtBoundary(SID)
    expect(result).toEqual({ requested: false, reason: "disabled" })
    expect(h.contextCalls).toBe(0)
    expect(h.compactCalls).toEqual([])
  })

  test("tiny context (< 10k tokens) is skipped without a notice", async () => {
    const h = harness()
    h.setContext([assistant({ input: 1_000, cache: { read: 2_000, write: 0 } })])
    const result = await h.compactor.compactAtBoundary(SID)
    expect(result).toEqual({ requested: false, reason: "too-small" })
    expect(h.compactCalls).toEqual([])
    expect(h.notices).toEqual([])
  })

  test("context at or above 10k tokens compacts and returns the estimated size", async () => {
    const h = harness()
    h.setContext([assistant({ input: 8_000, cache: { read: 2_500, write: 0 } })])
    const result = await h.compactor.compactAtBoundary(SID)
    expect(result).toEqual({ requested: true, estimatedTokens: 10_500 })
    expect(h.compactCalls).toEqual([SID])
    const notice = h.notices.find((n) => n.kind === "compact")
    expect(notice?.level).toBe("info")
    expect(notice?.title).toBe("Auto-compact requested (loop boundary)")
    expect(notice?.message).toContain("~10500")
    expect(notice?.message).toContain("boundary")
  })

  test("no assistant token usage (estimate undefined) compacts with an unknown-size result", async () => {
    const h = harness()
    h.setContext([{ type: "user", text: "hi" }])
    const result = await h.compactor.compactAtBoundary(SID)
    expect(result).toEqual({ requested: true })
    expect(h.compactCalls).toEqual([SID])
    const notice = h.notices.find((n) => n.kind === "compact")
    expect(notice?.title).toBe("Auto-compact requested (loop boundary)")
    expect(notice?.message).toBe("context size unknown; compacting at the loop boundary")
  })

  test("two immediate calls compact only once (in-flight/cooldown honored)", async () => {
    const h = harness()
    const first = await h.compactor.compactAtBoundary(SID)
    const second = await h.compactor.compactAtBoundary(SID)
    expect(first).toEqual(expect.objectContaining({ requested: true }))
    expect(second).toEqual({ requested: false, reason: "in-flight" })
    expect(h.compactCalls).toEqual([SID])
  })

  test("work in flight defers the compaction without requesting anything", async () => {
    const h = harness()
    h.setBusy(true)
    const result = await h.compactor.compactAtBoundary(SID, { cold: true })
    expect(result).toEqual({ requested: false, reason: "busy" })
    expect(h.compactCalls).toEqual([])
    expect(h.coldCompactCalls).toEqual([])
    expect(h.contextCalls).toBe(0)
  })

  test("cold is forwarded only to a host call that actually happens", async () => {
    const h = harness()
    const result = await h.compactor.compactAtBoundary(SID, { cold: true })
    expect(result).toEqual(expect.objectContaining({ requested: true }))
    expect(h.compactCalls).toEqual([SID])
    expect(h.coldCompactCalls).toEqual([SID])

    // A skipped request must not leave the session primed for a cold replay later.
    const skipped = harness()
    skipped.setContext([assistant({ input: 1_000, cache: { read: 0, write: 0 } })])
    expect(await skipped.compactor.compactAtBoundary(SID, { cold: true })).toEqual({ requested: false, reason: "too-small" })
    expect(skipped.coldCompactCalls).toEqual([])
  })

  test("force skips the cooldown but never the in-flight or busy gate", async () => {
    const h = harness()
    await h.compactor.compactAtBoundary(SID)
    h.compactor.noteCompactionEnded(SID, true)
    // Within the cooldown an ordinary request is denied…
    expect(await h.compactor.compactAtBoundary(SID)).toEqual({ requested: false, reason: "cooldown" })
    // …but a forced request goes through.
    expect(await h.compactor.compactAtBoundary(SID, { force: true })).toEqual(expect.objectContaining({ requested: true }))
    h.compactor.noteCompactionEnded(SID, true)
    // Force never bypasses the busy gate.
    h.setBusy(true)
    expect(await h.compactor.compactAtBoundary(SID, { force: true })).toEqual({ requested: false, reason: "busy" })
    // …and never the in-flight gate.
    h.setBusy(false)
    h.compactor.noteCompactionStarted(SID)
    expect(await h.compactor.compactAtBoundary(SID, { force: true })).toEqual({ requested: false, reason: "in-flight" })
  })

  test("re-checks in-flight before compacting when another path marks compaction during the context read", async () => {
    const clock = new FakeClock()
    const notices: Notice[] = []
    const compactCalls: string[] = []
    let compactor!: AutoCompactor
    compactor = new AutoCompactor({
      config: resolveConfig({}),
      compact: async (sessionID) => {
        compactCalls.push(sessionID)
      },
      context: async () => {
        compactor.noteCompactionStarted(SID)
        return [assistant({ input: 8_000, cache: { read: 2_500, write: 0 } })]
      },
      emitter: { changed: () => {}, notice: (n) => void notices.push(n) },
      clock,
      log: { info() {}, warn() {}, error() {} },
    })
    const result = await compactor.compactAtBoundary(SID)
    expect(result).toEqual({ requested: false, reason: "in-flight" })
    expect(compactCalls).toEqual([])
    expect(notices.some((n) => n.kind === "compact" && n.title === "Auto-compact requested (loop boundary)")).toBe(false)
  })

  test("a busy check that throws fails closed (defers the compaction)", async () => {
    const h = harness()
    const throwing = new AutoCompactor({
      config: resolveConfig({}),
      compact: async () => void h.compactCalls.push(SID),
      context: async () => [assistant({ input: 10_000 })],
      emitter: { changed: () => {}, notice: () => {} },
      clock: h.clock,
      log: { info() {}, warn() {}, error() {} },
      isBusy: async () => {
        throw new Error("busy probe down")
      },
    })
    expect(await throwing.compactAtBoundary(SID)).toEqual({ requested: false, reason: "busy" })
    expect(h.compactCalls).toEqual([])
  })
})

describe("AutoCompactor regression: work that starts during the context read", () => {
  test("compactAtBoundary reports busy when the session starts work during the context fetch", async () => {
    const h = harness({ compactOnLoopIteration: true })
    let busy = false
    const compactor = new AutoCompactor({
      config: resolveConfig({ compactOnLoopIteration: true }),
      compact: async (sessionID) => void h.compactCalls.push(sessionID),
      context: async () => {
        busy = true
        return [assistant({ input: 10_000, cache: { read: 100, write: 0 } })]
      },
      emitter: { changed: () => {}, notice: (n) => void h.notices.push(n) },
      clock: h.clock,
      log: { info() {}, warn() {}, error() {} },
      isBusy: async () => busy,
    })
    const result = await compactor.compactAtBoundary(SID)
    expect(result).toEqual({ requested: false, reason: "busy" })
    expect(h.compactCalls).toEqual([])
  })
})
