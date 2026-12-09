import { resolveConfig } from "../../src/core/foundation/config.ts"
import { STREAM_IDLE_MS } from "../../src/runtime/events.ts"
import { AutoCompactor } from "../../src/runtime/compactor.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import { GoalStore } from "../../src/runtime/store.ts"
import type { CommitPolicy, GoalSnapshot, Notice, UsageSnapshot } from "../../src/core/foundation/types.ts"
import type { BackgroundWork, Clock, EvaluationRequest, EvaluationResult, StoragePort, VerifierPort } from "../../src/runtime/ports.ts"

export const SID = "ses_1"
export const DIR = "C:/work/project"

export class FakeClock implements Clock {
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
  get pending() {
    return this.timers.size
  }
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

export const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}
/** Wait out the router's stream-idle window: judging fires only after the provider stream goes quiet. */
export const idle = async () => {
  await new Promise((resolve) => setTimeout(resolve, STREAM_IDLE_MS + 40))
  await flush()
}

export class MemoryStorage implements StoragePort {
  data = new Map<string, unknown>()
  get = async (key: string) => structuredClone(this.data.get(key))
  set = async (key: string, value: unknown) => void this.data.set(key, structuredClone(value))
  remove = async (key: string) => void this.data.delete(key)
  scan = async ({ prefix }: { prefix: string }) => ({
    entries: [...this.data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
  })
}

export const silentLog = { info() {}, warn() {}, error() {} }
export const testCompactor = (notices: Notice[]) =>
  new AutoCompactor({
    emitter: { changed: () => {}, notice: (n) => void notices.push(n) },
    log: silentLog,
  })

export function harness(
  options: Record<string, unknown> = {},
  storage = new MemoryStorage(),
  commit: CommitPolicy = { required: false, branch: "dev", reason: "test" },
  directory = DIR,
  verifier?: VerifierPort,
) {
  const clock = new FakeClock()
  const calls = { prompts: [] as any[], synthetic: [] as any[] }
  // One-shot failure for the next synthetic steer, so a test can exercise the continuation
  // failure path and then let its scheduled retry succeed.
  let syntheticError: Error | undefined
  // One-shot outcomes for the next start prompts, in order: an Error rejects it, a promise is awaited
  // first (so a test can race a second command against a pending arm). Consumed per prompt.
  const promptQueue: Array<Promise<void> | Error> = []
  const verdicts: Array<EvaluationResult | Error | (() => Promise<EvaluationResult>)> = []
  const requests: EvaluationRequest[] = []
  const notices: Notice[] = []
  const changes: Array<GoalSnapshot | null> = []
  let work: BackgroundWork = { subagents: 0, shells: 0 }
  let busyFn: (() => Promise<BackgroundWork>) | undefined
  let busyError: Error | undefined
  let usage: UsageSnapshot | undefined = { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  let usageFn: (() => Promise<UsageSnapshot | undefined>) | undefined
  let estimateContext: (() => Promise<number | undefined>) | undefined
  const store = new GoalStore(storage, (e) => {
    throw e
  })
  const logs: Array<{ level: string; message: string; extra?: unknown }> = []
  const silent = { info() {}, warn() {}, error() {} }
  const log = typeof options.log === "object" && options.log !== null
    ? (options.log as { info(m: string, e?: unknown): void; warn(m: string, e?: unknown): void; error(m: string, e?: unknown): void })
    : silent
  const controller = new GoalController({
    config: resolveConfig({ learning: { enabled: false }, ...options }),
    directory,
    commit,
    clock,
    store,
    log,
    newId: (() => {
      let n = 0
      return () => `goal_${++n}`
    })(),
    session: {
      prompt: async (input) => {
        calls.prompts.push(input)
        const next = promptQueue.shift()
        if (!next) return
        if (next instanceof Error) throw next
        await next
      },
      synthetic: async (input) => {
        calls.synthetic.push(input)
        if (!syntheticError) return
        const error = syntheticError
        syntheticError = undefined
        throw error
      },
      usage: async () => (usageFn ? usageFn() : usage),
      compact: async () => {},
    },
    estimateContext: async () => estimateContext?.(),
    evaluator: {
      evaluate: async (request) => {
        requests.push(request)
        const next = verdicts.shift()
        if (!next) throw new Error("no verdict queued")
        if (next instanceof Error) throw next
        return typeof next === "function" ? next() : next
      },
    },
    background: { busy: async () => { if (busyFn) return busyFn(); if (busyError) throw busyError; return work } },
    emitter: { changed: (_, goal) => void changes.push(goal), notice: (n) => void notices.push(n) },
    verifier,
  })
  /** Simulates one complete agent turn. */
  const turn = async (tools = 1) => {
    controller.onExecutionStarted(SID)
    for (let i = 0; i < tools; i++) controller.onToolCalled(SID)
    await controller.onExecutionSucceeded(SID)
    await flush()
  }
  return {
    clock,
    calls,
    verdicts,
    requests,
    notices,
    changes,
    controller,
    storage,
    store,
    logs,
    turn,
    setWork: (w: BackgroundWork) => void (work = w),
    setSyntheticError: (e: Error | undefined) => void (syntheticError = e),
    queuePrompt: (outcome: Promise<void> | Error) => void promptQueue.push(outcome),
    setBusyFn: (fn: (() => Promise<BackgroundWork>) | undefined) => void (busyFn = fn),
    setBusyError: (e: Error | undefined) => void (busyError = e),
    setUsage: (u: UsageSnapshot | undefined) => void (usage = u),
    setUsageFn: (fn: (() => Promise<UsageSnapshot | undefined>) | undefined) => void (usageFn = fn),
    setEstimateContext: (fn: (() => Promise<number | undefined>) | undefined) => void (estimateContext = fn),
    set: (condition = "all tests pass") => controller.command({ sessionID: SID, text: condition, delivery: "steer" }),
  }
}

export const met = (reason = "done"): EvaluationResult => ({ verdict: "met", reason })
export const notMet = (reason = "tests failing"): EvaluationResult => ({ verdict: "not_met", reason })
