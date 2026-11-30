/** A configured transcript budget must reach renderTranscript without a hidden 20k floor. */
import { describe, expect, test } from "bun:test"
import { resolveConfig } from "../../src/core/foundation/config.ts"
import { GoalController } from "../../src/runtime/controller.ts"
import { GoalStore } from "../../src/runtime/store.ts"

const SID = "ses_transcript_budget"
const MARKER = "ARTIFACT_MARKER"
// Long enough that the middle is dropped at a 4000-char budget but kept at the old 20000 floor.
const LONG_TEXT = `${"a".repeat(5000)}${MARKER}${"b".repeat(5000)}`

function harness(maxTranscriptChars: number) {
  const config = resolveConfig(
    {
      learning: { enabled: false },
      evaluator: {
        maxTranscriptChars,
        verifyChecks: [{ id: "artifact", type: "custom", command: "bun test", evidence: "artifact", artifactPatterns: [MARKER], required: true, when: "always" }],
      },
    },
    {},
  )
  const data = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => structuredClone(data.get(key)),
    set: async (key: string, value: unknown) => void data.set(key, structuredClone(value)),
    remove: async (key: string) => void data.delete(key),
    scan: async ({ prefix }: { prefix: string }) => ({
      entries: [...data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    }),
  }
  const store = new GoalStore(storage as never, (error: unknown) => { throw error })
  const clock = {
    now: () => 1_000_000,
    setTimeout: (_fn: () => void, _ms: number) => 1,
    clearTimeout: (_id: number) => {},
  }
  const controller = new GoalController({
    config,
    directory: "/tmp/goal-loop-transcript-budget",
    commit: { required: false, branch: "dev", reason: "test" },
    clock: clock as never,
    log: { info() {}, warn() {}, error() {} },
    store,
    session: { prompt: async () => {}, synthetic: async () => {}, usage: async () => undefined, compact: async () => {} },
    estimateContext: async () => undefined,
    context: async () => [{ type: "assistant", content: [{ type: "text", text: LONG_TEXT }] }],
    evaluator: { evaluate: async () => ({ verdict: "met", reason: "done" }) },
    background: { busy: async () => ({ subagents: 0, shells: 0 }) },
    emitter: { changed: () => {}, notice: () => {} },
  } as never)
  return { controller }
}

async function evaluateOneTurn(controller: GoalController): Promise<void> {
  await controller.command({ sessionID: SID, text: "tests pass", delivery: "steer" })
  controller.onExecutionStarted(SID)
  controller.onToolCalled(SID)
  await controller.onExecutionSucceeded(SID)
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe("transcript budget", () => {
  test("the config clamp honors 4000", () => {
    expect(resolveConfig({ evaluator: { maxTranscriptChars: 4_000 } }, {}).evaluator.maxTranscriptChars).toBe(4_000)
  })

  test("a configured 4000 truncates transcript evidence instead of silently flooring at 20000", async () => {
    const { controller } = harness(4_000)
    await evaluateOneTurn(controller)
    // The marker sits at offset 5000: dropped under a 4000 budget, kept under the old 20000 floor.
    expect(controller.get(SID)?.lastVerification?.pass).toBe(false)
  })

  test("an unconfigured/default 20000 still keeps the same transcript evidence", async () => {
    const { controller } = harness(20_000)
    await evaluateOneTurn(controller)
    expect(controller.get(SID)?.lastVerification?.pass).toBe(true)
  })
})
