/**
 * Regression guard for the context hook's unread-message hint. The old code swallowed every count
 * error as zero, so a storage read failure looked exactly like an empty inbox and a sender's message
 * could sit unnoticed. The hook now retries once and fails closed with a conservative nudge.
 */
import { describe, expect, test } from "bun:test"
import { AGENT_MESSAGE_INTERPRETATION } from "../../src/core/prompts.ts"
import { registerHooks } from "../../src/plugin/host-hooks.ts"
import { AgentMessaging } from "../../src/runtime/messaging.ts"
import type { Clock, StoragePort } from "../../src/runtime/ports.ts"

async function contextHook(messaging: unknown, address: (id: string) => Promise<string> = async () => "ses_parent", log?: unknown) {
  const handlers: Record<string, (event: any) => Promise<void> | void> = {}
  const ctx = {
    session: {
      hook: async (name: string, fn: (event: any) => Promise<void> | void) => {
        handlers[name] = fn
      },
    },
  } as any
  await registerHooks({
    ctx,
    config: {} as any,
    controller: {
      commitForSession: () => ({ required: false, mode: "off" }),
      live: () => undefined,
      activeCondition: () => undefined,
      consumeFinalReport: () => undefined,
      hasRecord: async () => false,
    } as any,
    evaluator: { isEvaluating: () => false } as any,
    nestedHeadless: false,
    messaging,
    background: { otherParentAddresses: () => [] },
    agentIdFor: address,
    handleBareLoop: async () => "status",
    arm: async () => ({ text: "fix the parser", status: "active" }),
    resetPending: new Set(),
    isInjectedPrompt: () => false,
    evaluatorChildren: new Set(),
    seenBackgroundResults: new Map(),
    isPluginReport: () => false,
    coldReplay: { summary: "", metadata: { recent: "" } },
    log,
  } as any)
  return handlers.context!
}

const contextEvent = (agent = "build") => ({
  sessionID: "ses_worker",
  agent,
  system: [] as Array<{ type: string; text: string }>,
  messages: [] as unknown[],
  model: { providerID: "test" },
})

describe("unread hint fails closed", () => {
  test("a worker request performs exactly one address lookup; the harness child pays none", async () => {
    let lookups = 0
    const count = async () => 0
    const hook = await contextHook({ count }, async () => { lookups++; return "ses_parent" })
    await hook(contextEvent())
    expect(lookups).toBe(1)
    // One agent identity: both verdict and plan generations run on the Evaluator child.
    await hook(contextEvent("evaluator"))
    await hook(contextEvent("evaluator"))
    expect(lookups).toBe(1)
  })

  test("a transient count failure is retried once and the recovered count is shown", async () => {
    let calls = 0
    const hook = await contextHook({
      count: async () => {
        calls++
        if (calls === 1) throw new Error("storage temporarily unavailable")
        return 3
      },
    })
    const event = contextEvent()
    await hook(event)
    expect(calls).toBe(2)
    expect(event.system.some((s) => s.text.includes("3 unread agent message(s)"))).toBe(true)
    expect(event.system.some((s) => s.text.includes("unread-message check failed"))).toBe(false)
  })

  test("a persistent count failure shows a conservative pull hint, never a fake empty inbox", async () => {
    let calls = 0
    const hook = await contextHook({
      count: async () => {
        calls++
        throw new Error("storage down")
      },
    })
    const event = contextEvent()
    await hook(event)
    expect(calls).toBe(2)
    const texts = event.system.map((s) => s.text).join("\n")
    expect(texts).toContain("unread-message check failed")
    expect(texts).toContain("goal_msg_read")
    expect(texts).not.toContain("0 unread")
  })

  test("a failed address lookup shows the conservative pull hint instead of a fake empty inbox", async () => {
    let calls = 0
    const hook = await contextHook(
      {
        count: async () => {
          calls++
          return 0
        },
      },
      async () => {
        throw new Error("host session lookup down")
      },
    )
    const event = contextEvent()
    await hook(event)
    expect(calls).toBe(0)
    const texts = event.system.map((s) => s.text).join("\n")
    expect(texts).toContain("unread-message check failed")
    expect(texts).toContain("goal_msg_read")
    expect(texts).not.toContain("0 unread")
  })

  test("a persistent address-lookup failure warns once per distinct error, and re-warns after a success", async () => {
    const warns: Array<{ message: string; extra?: Record<string, unknown> }> = []
    const log = { info: () => {}, warn: (message: string, extra?: Record<string, unknown>) => void warns.push({ message, extra }), error: () => {} }
    let failure: Error | null = new Error("host session lookup down")
    const hook = await contextHook(
      { count: async () => 0 },
      async () => {
        if (failure) throw failure
        return "ses_parent"
      },
      log,
    )
    await hook(contextEvent())
    await hook(contextEvent())
    expect(warns).toHaveLength(1)
    expect(warns[0]!.message).toContain("session address lookup failed")
    expect(warns[0]!.extra).toEqual({ sessionID: "ses_worker", error: "Error: host session lookup down" })
    // A different error is a new failure run and warns again.
    failure = new Error("host session lookup down again")
    await hook(contextEvent())
    expect(warns).toHaveLength(2)
    // A success clears the run: the same error after recovery warns once more.
    failure = null
    await hook(contextEvent())
    failure = new Error("host session lookup down again")
    await hook(contextEvent())
    expect(warns).toHaveLength(3)
  })

  test("a persistent unread-count failure warns once, and a throwing logger never takes the request down", async () => {
    const warns: Array<{ message: string; extra?: Record<string, unknown> }> = []
    const log = { info: () => {}, warn: (message: string, extra?: Record<string, unknown>) => void warns.push({ message, extra }), error: () => {} }
    const hook = await contextHook(
      {
        count: async () => {
          throw new Error("storage down")
        },
      },
      async () => "ses_parent",
      log,
    )
    const first = contextEvent()
    await hook(first)
    await hook(contextEvent())
    expect(warns).toHaveLength(1)
    expect(warns[0]!.message).toContain("unread-message count failed")
    expect(first.system.map((s) => s.text).join("\n")).toContain("unread-message check failed")

    const throwing = await contextHook(
      {
        count: async () => {
          throw new Error("storage down")
        },
      },
      async () => "ses_parent",
      {
        info: () => {},
        warn: () => {
          throw new Error("logger broken")
        },
        error: () => {},
      },
    )
    const event = contextEvent()
    await throwing(event)
    expect(event.system.map((s) => s.text).join("\n")).toContain("unread-message check failed")
  })

  test("a genuinely empty inbox stays silent", async () => {
    let calls = 0
    const hook = await contextHook({
      count: async () => {
        calls++
        return 0
      },
    })
    const event = contextEvent()
    await hook(event)
    expect(calls).toBe(1)
    // No unread nudge for an empty inbox, and no interpretation rule without a message to read.
    expect(event.system).toHaveLength(0)
  })

  test("an [Agent Message] wake in the request carries the interpretation rule", async () => {
    const hook = await contextHook({ count: async () => 0 })
    const event = contextEvent()
    event.messages.push({ role: "user", content: [{ type: "text", text: "[Agent Message]\nFrom: ses_peer\n\nhello" }] })
    await hook(event)
    expect(event.system.map((s) => s.text)).toContain(AGENT_MESSAGE_INTERPRETATION)
  })

  test("a goal_msg_read result in the request carries the interpretation rule", async () => {
    const hook = await contextHook({ count: async () => 0 })
    const event = contextEvent()
    event.messages.push({
      role: "assistant",
      content: [{ type: "tool", name: "goal_msg_read", state: { status: "completed", content: "1 message(s) for ses_worker:\n[ses_peer] hello" } }],
    })
    await hook(event)
    expect(event.system.map((s) => s.text)).toContain(AGENT_MESSAGE_INTERPRETATION)
  })

  test("a real AgentMessaging read failure reaches the conservative nudge", async () => {
    // The hook's retry loop was dead code while AgentMessaging.count swallowed every storage
    // error as zero: in production the failure looked exactly like an empty inbox.
    let reads = 0
    const storage: StoragePort = {
      get: async () => { reads++; throw new Error("storage down") },
      set: async () => {},
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    }
    const clock: Clock = { now: () => 1, setTimeout: () => 0, clearTimeout: () => {} }
    const hook = await contextHook(new AgentMessaging(storage, clock))
    const event = contextEvent()
    await hook(event)
    expect(reads).toBe(2)
    const texts = event.system.map((s) => s.text).join("\n")
    expect(texts).toContain("unread-message check failed")
    expect(texts).toContain("goal_msg_read")
  })
})
