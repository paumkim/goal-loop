import { describe, expect, test } from "bun:test"
import { registerHooks } from "../../src/plugin/host-hooks.ts"

/**
 * The `prompt` hook must await `controller.onUserPrompt` so its durable commit lands before prompt
 * admission, and before any `session.execution.started` commit ordering matters.
 */
describe("prompt hook awaits onUserPrompt", () => {
  test("the hook does not resolve until onUserPrompt (and its commit) has settled", async () => {
    const hooks: Record<string, (event: any) => any> = {}
    const ctx = { session: { hook: async (name: string, cb: (event: any) => any) => void (hooks[name] = cb) } }
    let resolved = false
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const controller = {
      onUserPrompt: async (_sessionID: string) => {
        await gate
        resolved = true
      },
    }
    await registerHooks({
      ctx: ctx as any,
      config: { systemReminder: false, evaluator: {} } as any,
      controller: controller as any,
      evaluator: {} as any,
      nestedHeadless: false,
      messaging: {} as any,
      background: { otherParentAddresses: () => [] },
      agentIdFor: async () => "build",
      handleBareLoop: async () => "status",
      startQueueLoop: (() => ({})) as any,
      stopQueueLoop: () => false,
      resetPending: new Map<string, string>(),
      isInjectedPrompt: () => false,
      evaluatorChildren: new Set<string>(),
      seenBackgroundResults: new Map<string, Set<string>>(),
      isPluginReport: () => false,
      coldReplay: { summary: "", metadata: { recent: "" } },
    })
    const pending = hooks.prompt!({ sessionID: "ses_1", prompt: { text: "hello" } })
    let hookSettled = false
    void pending.then(() => { hookSettled = true })
    await Promise.resolve()
    // onUserPrompt is still awaiting its commit; the hook must not have settled.
    expect(hookSettled).toBe(false)
    expect(resolved).toBe(false)
    release()
    await pending
    expect(resolved).toBe(true)
    expect(hookSettled).toBe(true)
  })
})
