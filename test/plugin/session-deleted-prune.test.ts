/**
 * `session.deleted` must prune the setup-owned reset marks too, not only the event pump's dedupe
 * mark (see event-pump-prune.test.ts). `resetPending` and `resetTrimSessions` are keyed by session
 * in setup.ts; a deleted session's entries can never be consumed again, so without the prune they
 * accumulate one per deleted session for the life of the plugin — and a stale reset mark would
 * still install a cold checkpoint if the compaction hook ever ran for that id again.
 */
import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { context, repository, settle, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

type ScriptedEvent = { readonly id: string; readonly type: string; readonly data: { readonly sessionID: string } }

/**
 * Feed the plugin's event pump a scripted stream: the shared fake ctx subscribes to nothing, so a
 * test pushes `session.deleted` events only after it has marked the session through the real
 * command/tool. The generator waits on the pump's abort signal when the queue is empty.
 */
function scriptEventStream(ctx: any): { push: (event: ScriptedEvent) => void } {
  const queue: ScriptedEvent[] = []
  const waiters: Array<() => void> = []
  ctx.event.subscribe = async function* ({ signal }: { signal?: AbortSignal }) {
    while (!signal?.aborted) {
      const event = queue.shift()
      if (event) {
        yield event
        continue
      }
      await new Promise<void>((resolve) => {
        const wake = () => resolve()
        waiters.push(wake)
        signal?.addEventListener("abort", wake, { once: true })
      })
    }
  }
  return {
    push: (event: ScriptedEvent) => {
      queue.push(event)
      for (const wake of waiters.splice(0)) wake()
    },
  }
}

const deleted = (sessionID: string): ScriptedEvent => ({ id: `deleted-${sessionID}`, type: "session.deleted", data: { sessionID } })

const checkpointMessage = (): any => ({
  role: "user",
  content: [
    {
      type: "text",
      text:
        `<conversation-checkpoint>\nTreat it as historical context.\n\n<summary>\nrecap line\n</summary>\n\n` +
        `<recent-context>\n[User]: earlier question\n\n[Assistant]: earlier answer\n</recent-context>\n</conversation-checkpoint>`,
    },
  ],
})

describe("session.deleted prunes the setup-owned reset marks", () => {
  test("a reset mark for a deleted session no longer installs a cold checkpoint at compaction", async () => {
    const { ctx, calls, hooks } = context(repository())
    const stream = scriptEventStream(ctx)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      await command.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })
      expect(calls.compacts).toEqual(["ses_1"])

      stream.push(deleted("ses_1"))
      await settle(50)

      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("deleting a different session leaves this session's reset mark intact", async () => {
    const { ctx, calls, hooks } = context(repository())
    const stream = scriptEventStream(ctx)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      await command.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })

      stream.push(deleted("ses_other"))
      await settle(50)

      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result?.native).toBeUndefined()
      expect(event.result?.metadata).toEqual({ recent: "" })
    } finally {
      await dispose?.()
    }
  })

  test("the one-shot trim mark for a deleted session no longer trims its checkpoint history", async () => {
    const { ctx, calls, hooks } = context(repository())
    const stream = scriptEventStream(ctx)
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Mark through the tool, then run the reset compaction: this arms the trim mark.
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      await tool.execute({ recap: "recap line" }, { sessionID: "ses_1" })
      const compaction: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(compaction)
      expect(compaction.result.metadata).toEqual({ recent: "" })

      stream.push(deleted("ses_1"))
      await settle(50)

      const event: any = { sessionID: "ses_1", agent: "build", model: {}, system: [], messages: [checkpointMessage()], tools: {}, options: {} }
      await hooks.context!(event)
      expect(event.messages[0].content[0].text).toContain("earlier question")
    } finally {
      await dispose?.()
    }
  })

  test("a deleted session's armed work loop is stopped and its record removed", async () => {
    const { ctx, hooks, storage } = context(repository())
    const stream = scriptEventStream(ctx)
    const dispose = await (plugin as any).setup(ctx)
    try {
      await hooks.prompt!({ sessionID: "ses_1", prompt: { text: "work" } } as any)
      await settle(50)
      expect(storage.has("work/v1/ses_1")).toBe(true)

      stream.push(deleted("ses_1"))
      await settle(50)

      // A deleted session can never wake: the arm must not survive as a record the tick rehydrates.
      expect(storage.has("work/v1/ses_1")).toBe(false)
    } finally {
      await dispose?.()
    }
  })

  test("a deleted session's pending message-wake retry is pruned with it", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker", "ses_parent")
    const stream = scriptEventStream(ctx)
    const toolContext = (sessionID: string) => ({ sessionID, agent: "goal-loop", messageID: "msg", id: "call", signal: new AbortController().signal, progress: async () => {} })
    // Every wake is refused, so each delivery leaves (or advances) a pending retry.
    const prompted: string[] = []
    ;(ctx as any).session.prompt = async (input: any) => {
      prompted.push(input.sessionID)
      throw new Error("host unavailable")
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      // The worker's wake fails, then the owner fallback fails too: the retry is stored under the owner.
      await send.execute({ to: "ses_worker", text: "first" }, toolContext("ses_sender"))
      expect(prompted).toEqual(["ses_worker", "ses_parent"])

      stream.push(deleted("ses_parent"))
      await settle(50)

      prompted.length = 0
      await send.execute({ to: "ses_worker", text: "second" }, toolContext("ses_sender"))
      // A surviving retry would aim the next wake at the deleted owner; the prune aims it at the worker.
      expect(prompted[0]).toBe("ses_worker")
    } finally {
      await dispose?.()
    }
  })
})
