import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import type { GoalSnapshot, Notice } from "../../src/core/foundation/types.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import type { BackgroundWork, Clock, EvaluationRequest, EvaluationResult, StoragePort, VerifyRequest, VerifyResult } from "../../src/runtime/ports.ts"
import { GoalStore } from "../../src/runtime/store.ts"

const SID = "ses_abort_owner"
const DIR = "C:/work/project"

class FakeClock implements Clock {
  t = 1_000_000
  private timers = new Map<number, { at: number; fn: () => void }>()
  private next = 1
  now = () => this.t
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++
    this.timers.set(id, { at: this.t + ms, fn })
    return id
  }
  clearTimeout = (id: unknown) => void this.timers.delete(id as number)
  get pending() { return this.timers.size }
  async advance(ms: number) {
    this.t += ms
    for (const [id, timer] of [...this.timers].sort((a, b) => a[1].at - b[1].at)) {
      if (timer.at > this.t) continue
      this.timers.delete(id)
      timer.fn()
    }
    await flush()
  }
}

class MemoryStorage implements StoragePort {
  data = new Map<string, unknown>()
  get = async (key: string) => structuredClone(this.data.get(key))
  set = async (key: string, value: unknown) => void this.data.set(key, structuredClone(value))
  remove = async (key: string) => void this.data.delete(key)
  scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
  })
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

const waitFor = async (pred: () => boolean, timeoutMs = 2_000) => {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition")
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const met = (reason = "done"): EvaluationResult => ({ verdict: "met", reason })

interface HarnessOptions {
  verifier?: { verify(request: VerifyRequest): Promise<VerifyResult> }
  onChanged?: (snapshot: GoalSnapshot | null) => void
  onEvaluated?: () => void
}

function harness(options: HarnessOptions = {}) {
  const clock = new FakeClock()
  const storage = new MemoryStorage()
  const store = new GoalStore(storage, (e) => { throw e })
  const verdicts: EvaluationResult[] = []
  const requests: EvaluationRequest[] = []
  const changes: Array<GoalSnapshot | null> = []
  const notices: Notice[] = []
  const controller = new GoalController({
    config: resolveConfig({
      learning: { enabled: false },
      evaluator: {
        verifyChecks: [
          { id: "tc", type: "typecheck", command: "check-tc", required: true, when: "always" },
          { id: "tests", type: "tests", command: "check-tests", required: true, when: "always" },
        ],
        verifyConcurrency: 2,
        verifyTimeoutMs: 60_000,
      },
    }),
    directory: DIR,
    commit: { required: false, branch: "dev", reason: "test" },
    clock,
    store,
    log: { info() {}, warn() {}, error() {} },
    newId: (() => { let n = 0; return () => `goal_${++n}` })(),
    session: {
      prompt: async () => {},
      synthetic: async () => {},
      usage: async () => undefined,
      compact: async () => {},
    },
    evaluator: {
      evaluate: async (request) => {
        requests.push(request)
        const next = verdicts.shift()
        if (!next) throw new Error("no verdict queued")
        options.onEvaluated?.()
        return next
      },
    },
    background: { busy: async (): Promise<BackgroundWork> => ({ subagents: 0, shells: 0 }) },
    emitter: {
      changed: (_, snapshot) => { changes.push(snapshot); options.onChanged?.(snapshot) },
      notice: (notice) => void notices.push(notice),
    },
    verifier: options.verifier,
  })
  return {
    controller,
    verdicts,
    requests,
    changes,
    notices,
    runtime: () => (controller as any).runtimes.get(SID) as { evaluating: boolean; evaluatingOwner?: object; abort?: AbortController },
    set: async (condition = "make the frobnicator pass") =>
      controller.command({ sessionID: SID, text: condition, delivery: "steer" }),
    turn: async () => {
      controller.onExecutionStarted(SID)
      controller.onToolCalled(SID)
      await controller.onExecutionSucceeded(SID)
      await flush()
    },
  }
}

describe("verification abort ownership and evaluating flag release", () => {
  test("one controller aborts every concurrent verification slot on invalidate", async () => {
    const signals: AbortSignal[] = []
    const commands: Array<string | readonly string[]> = []
    const verifier = {
      verify: async (request: VerifyRequest): Promise<VerifyResult> => {
        commands.push(request.command)
        signals.push(request.signal)
        return new Promise<VerifyResult>((_resolve, reject) => {
          if (request.signal.aborted) return reject(new Error("aborted"))
          request.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
        })
      },
    }
    const h = harness({ verifier })
    await h.set()
    h.verdicts.push(met("both checks will run"))
    h.controller.onExecutionStarted(SID)
    h.controller.onToolCalled(SID)
    // The verifier hangs until aborted, so do not await the turn; swallow its expected abort rejection.
    void h.controller.onExecutionSucceeded(SID).catch(() => {})

    await waitFor(() => signals.length === 2)
    expect(commands).toEqual(["check-tc", "check-tests"])
    expect(signals.every((signal) => !signal.aborted)).toBe(true)

    // A user prompt invalidates in-flight work. Both derived signals must abort within a tick.
    h.controller.onUserPrompt(SID)
    await flush()
    expect(signals[0]!.aborted).toBe(true)
    expect(signals[1]!.aborted).toBe(true)
  })

  test("a throw outside verifyMet's work cannot wedge the evaluating flag", async () => {
    let evaluatorDone = false
    let thrown = false
    const boom = new Error("emit boom")
    const verifier: { verify(request: VerifyRequest): Promise<VerifyResult> } = {
      verify: async () => ({ code: 0, output: "ok", timedOut: false }),
    }
    const h = harness({
      verifier,
      onEvaluated: () => { evaluatorDone = true },
      onChanged: () => {
        // The first emit after the evaluator returns is verifyMet's own emit. On the buggy code it sat before
        // the try block, so this throw left `evaluating` pinned true for the rest of the session.
        if (evaluatorDone && !thrown) {
          thrown = true
          throw boom
        }
      },
    })
    await h.set()
    h.verdicts.push(met("verification will throw on emit"))
    h.controller.onExecutionStarted(SID)
    h.controller.onToolCalled(SID)
    await expect(h.controller.onExecutionSucceeded(SID)).rejects.toThrow("emit boom")

    expect(thrown).toBe(true)
    expect(h.runtime().evaluating).toBe(false)
    expect(h.runtime().evaluatingOwner).toBeUndefined()

    // A subsequent turn still evaluates: the flag was released rather than sticking for the session.
    h.verdicts.push(met("judged on the next turn"))
    await h.turn()
    expect(h.requests).toHaveLength(2)
    expect(h.runtime().evaluating).toBe(false)
  })
})
