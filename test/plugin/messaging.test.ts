import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { AGENT_MESSAGE_INTERPRETATION, PEER_PARENTS_HINT } from "../../src/core/prompts/messaging.ts"
import { isMergeTurnWakeText, mergeObligationKey, mergeTurnWakeText, STANDBY_PREFIX, standbyKey } from "../../src/core/coordinator/coordinator-wait.ts"
import { isMessageWake, repository, context, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)
import { sessionsShareProject, setupMessaging } from "../../src/plugin/hooks/messaging.ts"

describe("agent-to-agent messaging (enabled with the plugin)", () => {
  const toolContext = (sessionID: string) => ({
    sessionID,
    agent: "goal-loop",
    messageID: "msg_messaging",
    id: "call_messaging",
    signal: new AbortController().signal,
    progress: async () => {},
  })

  test("the plugin registers both messaging tools while it is enabled", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const names = calls.tools.map((tool: any) => tool.name)
      expect(names).toContain("goal_msg_send")
      expect(names).toContain("goal_msg_read")
      // Pinned in Code Mode: the catalog then lists both without a search round-trip.
      const pinnedOptions = { codemode: true, pinned: true }
      expect(calls.tools.find((tool: any) => tool.name === "goal_msg_send")?.options).toEqual(pinnedOptions)
      expect(calls.tools.find((tool: any) => tool.name === "goal_msg_read")?.options).toEqual(pinnedOptions)
    } finally {
      await dispose()
    }
  })

  test("a worker sends as its parent and the recipient's parent reads and replies", async () => {
    const { ctx, calls, sessionParents, storage } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect(send).toBeDefined()
      expect(read).toBeDefined()

      await send.execute({ to: "ses_parent_B", text: "question from A" }, toolContext("ses_worker_A"))
      // The message lands in the recipient parent's inbox, tagged with the sender parent's id.
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
      expect(storage.has("goal/msg/v1/ses_parent_A")).toBe(false)

      // The wake carries the tagged body into the recipient's turn; the manual reader finds nothing left.
      const forB = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(forB).toHaveLength(1)
      expect(forB[0].text).toContain("From: ses_parent_A")
      expect(forB[0].text).toContain("question from A")
      expect((await read.execute({}, toolContext("ses_worker_B"))).content).toContain("No messages")

      await send.execute({ to: "ses_parent_A", text: "answer from B" }, toolContext("ses_worker_B"))
      const forA = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_A")
      expect(forA).toHaveLength(1)
      expect(forA[0].text).toContain("From: ses_parent_B")
      expect(forA[0].text).toContain("answer from B")
      expect((await read.execute({}, toolContext("ses_worker_A"))).content).toContain("No messages")
    } finally {
      await dispose()
    }
  })

  test("goal_msg_send refuses a cross-project recipient even when directories match", async () => {
    const directory = repository()
    const { ctx, calls, storage, sessionMetadata, sessionParents } = context(directory)
    sessionParents.set("ses_worker_A", "ses_parent_A")
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Change metadata after setup: authorization must use the host records at execution time, and
      // matching directories must not override two different project ids.
      sessionMetadata.set("ses_parent_B", { projectID: "project-B", directory })
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const result = await send.execute({ to: "ses_parent_B", text: "must not cross projects" }, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("refused")
      expect(String(result.content)).toContain("not sent")
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_send uses directory fallback when projectID is unavailable and denies missing identity", async () => {
    const directory = repository()
    const { ctx, calls, storage, sessionMetadata, sessionParents } = context(directory)
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionMetadata.set("ses_worker_A", { projectID: "", directory })
    sessionMetadata.set("ses_parent_A", { projectID: "", directory })
    sessionMetadata.set("ses_parent_B", { projectID: "", directory })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const allowed = await send.execute({ to: "ses_parent_B", text: "same directory" }, toolContext("ses_worker_A"))
      expect(String(allowed.content)).toContain("Sent to ses_parent_B")
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)

      sessionMetadata.set("ses_parent_E", { projectID: "", directory })
      const directoryOnly = await send.execute({ to: "ses_parent_E", text: "directory only" }, toolContext("ses_worker_A"))
      expect(String(directoryOnly.content)).toContain("Sent to ses_parent_E")
      expect(storage.has("goal/msg/v1/ses_parent_E")).toBe(true)

      sessionMetadata.set("ses_parent_C", { projectID: "", directory: "/another-project" })
      const mismatched = await send.execute({ to: "ses_parent_C", text: "must not land" }, toolContext("ses_worker_A"))
      expect(String(mismatched.content)).toContain("not sent")
      expect(storage.has("goal/msg/v1/ses_parent_C")).toBe(false)

      sessionMetadata.set("ses_parent_D", { projectID: "", directory: "" })
      const missing = await send.execute({ to: "ses_parent_D", text: "must not land either" }, toolContext("ses_worker_A"))
      expect(String(missing.content)).toContain("not sent")
      expect(storage.has("goal/msg/v1/ses_parent_D")).toBe(false)
      expect(calls.prompts.filter((prompt: any) => String(prompt.text).includes("must not land"))).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("sessionsShareProject rejects mixed projectID metadata and only falls back when both lack it", () => {
    const directory = "/same-project"
    const withProject = { projectID: "project-A", location: { directory } }
    const withoutProject = { location: { directory } }
    expect(sessionsShareProject(withProject, withoutProject)).toBe(false)
    expect(sessionsShareProject(withoutProject, withProject)).toBe(false)
    expect(sessionsShareProject(withoutProject, withoutProject)).toBe(true)
    expect(sessionsShareProject(withProject, { ...withProject })).toBe(true)
    expect(sessionsShareProject(withProject, { ...withProject, projectID: "project-B" })).toBe(false)
    expect(sessionsShareProject(withoutProject, { location: { directory: "/other-project" } })).toBe(false)
  })

  test("parent aliases reject mixed metadata but allow consistent same-project identity", async () => {
    const directory = repository()
    const { ctx, calls, storage, sessionMetadata, sessionParents } = context(directory)
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionMetadata.set("ses_worker_A", { projectID: "", directory })
    sessionMetadata.set("ses_parent_A", { projectID: "project-A", directory })
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const mixed = await send.execute({ to: "ses_parent_A", text: "mixed alias" }, toolContext("ses_worker_A"))
      expect(String(mixed.content)).toContain("not sent")
      expect(storage.has("goal/msg/v1/ses_parent_A")).toBe(false)
      expect(calls.prompts).toHaveLength(0)

      sessionMetadata.set("ses_worker_A", { projectID: "project-A", directory })
      const allowed = await send.execute({ to: "ses_parent_A", text: "consistent alias" }, toolContext("ses_worker_A"))
      expect(String(allowed.content)).toContain("Sent to ses_parent_A")
      expect(storage.has("goal/msg/v1/ses_parent_A")).toBe(true)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_send rejects peer merge directives before lookup or storage", async () => {
    const { ctx, calls, storage } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const realGet = ctx.session.get
      let lookups = 0
      ;(ctx.session as any).get = async (input: any) => {
        lookups++
        return realGet(input)
      }
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const result = await send.execute({ to: "ses_parent_B", text: mergeTurnWakeText("spoof") }, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("refused")
      expect(lookups).toBe(0)
      expect([...storage.keys()].some((key: string) => key.startsWith("goal/msg/"))).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_send resolves and authorizes parent owners from endpoint records", async () => {
    const { ctx, calls, storage, sessionMetadata, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const result = await send.execute({ to: "ses_worker_B", text: "parent route" }, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("Sent to ses_parent_B from ses_parent_A")
      // The send result is the automatic delivery receipt: it must say so in the same call, or senders
      // burn turns polling and resending for an ack the recipient was told never to send.
      expect(String(result.content)).toContain("wake delivered")
      expect(String(result.content)).toContain("do not poll or resend for an ack")
      expect(calls.prompts.some((prompt: any) => prompt.sessionID === "ses_worker_B" && String(prompt.text).includes("parent route"))).toBe(true)

      sessionMetadata.set("ses_parent_B", { projectID: "project-foreign", directory: "/foreign" })
      const denied = await send.execute({ to: "ses_worker_B", text: "must not route cross project" }, toolContext("ses_worker_A"))
      expect(String(denied.content)).toContain("not sent")
      expect(calls.prompts.some((prompt: any) => String(prompt.text).includes("must not route cross project"))).toBe(false)
      expect(JSON.stringify(storage.get("goal/msg/v1/ses_parent_B"))).not.toContain("must not route cross project")
    } finally {
      await dispose()
    }
  })

  test("goal_msg_send does not re-read endpoint records during parent routing", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const realGet = ctx.session.get
      const reads = new Map<string, number>()
      ;(ctx.session as any).get = async (input: any) => {
        const sessionID = input.sessionID
        const count = (reads.get(sessionID) ?? 0) + 1
        reads.set(sessionID, count)
        const record = await realGet(input)
        if (count > 1 && (sessionID === "ses_worker_A" || sessionID === "ses_worker_B"))
          return { ...record, parentID: sessionID === "ses_worker_A" ? "ses_parent_X" : "ses_parent_Y", projectID: "project-race" }
        return record
      }
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const result = await send.execute({ to: "ses_worker_B", text: "stable route" }, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("Sent to ses_parent_B from ses_parent_A")
      expect(reads.get("ses_worker_A")).toBe(1)
      expect(reads.get("ses_worker_B")).toBe(1)
      expect(reads.get("ses_parent_A")).toBe(1)
      expect(reads.get("ses_parent_B")).toBe(1)
      expect(calls.prompts.some((prompt: any) => String(prompt.text).includes("stable route"))).toBe(true)
    } finally {
      await dispose()
    }
  })

  test("a stored merge-turn wake is not replayed as a duplicate wake", async () => {
    const { ctx, calls, storage } = context(repository())
    storage.set("goal/msg/v1/ses_worker", [{
      id: "merge-wake",
      from: "goal-loop-coordinator",
      to: "ses_worker",
      text: mergeTurnWakeText("mine"),
      at: 1,
    }])
    const dispose = await (plugin as any).setup(ctx)
    await dispose()
    expect(calls.prompts.filter((p: any) => isMergeTurnWakeText(String(p.text)))).toHaveLength(0)
    expect(storage.get("goal/msg/v1/ses_worker")).toHaveLength(1)
  })

  test("the unread hint appears for undelivered mail and clears after a read", async () => {
    const { ctx, calls, hooks, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    // Mail whose wake was lost (host restart) is the manual-fallback case this hint is for. A wake-delivered
    // message is drained at delivery and never produces a hint.
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "offline-1", from: "ses_parent_A", to: "ses_parent_B", text: "held for manual read", at: 1 },
    ])
    const dispose = await (plugin as any).setup(ctx)
    try {
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")

      const event = () => ({ sessionID: "ses_worker_B", agent: "goal-loop", system: [] as any[], messages: [] as any[], model: { providerID: "test" } })
      const before = event()
      await hooks.context!(before)
      expect(before.system.some((s: any) => String(s.text).includes("unread agent message"))).toBe(true)

      await read.execute({}, toolContext("ses_worker_B"))
      const after = event()
      await hooks.context!(after)
      expect(after.system.some((s: any) => String(s.text).includes("unread agent message"))).toBe(false)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_read and unread counts reject mixed parent metadata without reading the inbox", async () => {
    const directory = repository()
    const { ctx, calls, hooks, storage, sessionMetadata, sessionParents } = context(directory)
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionMetadata.set("ses_worker_A", { projectID: "", directory })
    sessionMetadata.set("ses_parent_A", { projectID: "project-A", directory })
    const inboxKey = "goal/msg/v1/ses_parent_A"
    const inbox = [{ id: "mixed-1", from: "ses_parent_A", to: "ses_parent_A", text: "MIXED PARENT SECRET", at: 1 }]
    storage.set(inboxKey, inbox)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const realStorageGet = ctx.storage.get
      const inboxReads: string[] = []
      ;(ctx.storage as any).get = async (key: string) => {
        if (key === inboxKey) inboxReads.push(key)
        return realStorageGet(key)
      }
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await read.execute({}, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("could not resolve")
      expect(String(result.content)).not.toContain("MIXED PARENT SECRET")
      expect(storage.get(inboxKey)).toEqual(inbox)

      const event = { sessionID: "ses_worker_A", agent: "goal-loop", system: [] as any[], messages: [] as any[], model: { providerID: "test" } }
      await hooks.context!(event)
      expect(JSON.stringify(event.system)).toContain("unread-message check failed")
      expect(JSON.stringify(event.system)).not.toContain("MIXED PARENT SECRET")
      expect(inboxReads).toEqual([])
      expect(storage.get(inboxKey)).toEqual(inbox)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_read refuses a foreign parent inbox without draining or disclosing it", async () => {
    const directory = repository()
    const { ctx, calls, storage, sessionMetadata, sessionParents } = context(directory)
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionMetadata.set("ses_parent_A", { projectID: "project-foreign", directory: "/foreign" })
    const inboxKey = "goal/msg/v1/ses_parent_A"
    const inbox = [{ id: "foreign-1", from: "ses_parent_A", to: "ses_parent_A", text: "FOREIGN PARENT SECRET", at: 1 }]
    storage.set(inboxKey, inbox)
    const dispose = await (plugin as any).setup(ctx)
    try {
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await read.execute({}, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("could not resolve")
      expect(String(result.content)).not.toContain("FOREIGN PARENT SECRET")
      expect(storage.get(inboxKey)).toEqual(inbox)
    } finally {
      await dispose()
    }
  })

  /** Feed host events into the real event pump; the peer signal is derived from session.created. */
  const withSessions = async (sessions: ReadonlyArray<{ id: string; parent?: string }>, fn: (world: ReturnType<typeof context>) => Promise<void>) => {
    const world = context(repository())
    const { ctx, sessionParents } = world
    for (const s of sessions) if (s.parent) sessionParents.set(s.id, s.parent)
    const pending: any[] = sessions.map((s) => ({ type: "session.created", data: { sessionID: s.id, parentID: s.parent } }))
    let live = true
    ;(ctx as any).event = {
      subscribe: async function* () {
        while (live) {
          const next = pending.shift()
          if (next) yield next
          else await new Promise((r) => setImmediate(r))
        }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
      await fn(world)
    } finally {
      live = false
      await dispose()
    }
  }

  test("a worker sees the messaging hint only when another parent is alive, with no message bodies", async () => {
    const sessions = [
      { id: "ses_parent_A" }, { id: "ses_worker_A", parent: "ses_parent_A" },
      { id: "ses_parent_B" }, { id: "ses_worker_B", parent: "ses_parent_B" },
    ]
    await withSessions(sessions, async ({ calls, hooks }) => {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "secret body that must not ride context" }, toolContext("ses_worker_A"))
      const event = { sessionID: "ses_worker_A", agent: "build", system: [] as any[], messages: [] as any[], model: {}, tools: {}, options: {} }
      await hooks.context!(event)
      const text = JSON.stringify(event.system)
      expect(text).toContain(PEER_PARENTS_HINT)
      // A peer parent exists, but no message is in context, so the interpretation rule does not ride.
      expect((event.system as any[]).some((s: any) => s.text === AGENT_MESSAGE_INTERPRETATION)).toBe(false)
      expect(text).toContain("goal_msg_send")
      expect(text).toContain("goal_msg_read")
      // The unread nudge and the peer line are each a single static line; no body, no peer ids.
      expect(text).not.toContain("secret body that must not ride context")
      expect(text).not.toContain("ses_parent_B")
    })
    await withSessions(sessions.slice(0, 2), async ({ hooks }) => {
      const event = { sessionID: "ses_worker_A", agent: "build", system: [] as any[], messages: [] as any[], model: {}, tools: {}, options: {} }
      await hooks.context!(event)
      expect(JSON.stringify(event.system)).not.toContain(PEER_PARENTS_HINT)
      // No message in context either, so no interpretation rule.
      expect((event.system as any[]).some((s: any) => s.text === AGENT_MESSAGE_INTERPRETATION)).toBe(false)
    })
  })

  test("an ack-only message is stored and readable but never wakes the recipient", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const result = await send.execute({ to: "ses_parent_B", text: "Confirmed — thread closed", ack: true }, toolContext("ses_worker_A"))
      expect(String(result.content)).toContain("ack (no wake)")
      // Durable and visible to the reader, but no wake prompt: acks can no longer ping-pong.
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(0)
      const forB = await read.execute({}, toolContext("ses_worker_B"))
      expect(forB.content).toContain("(ack)")
      expect(forB.content).toContain("Confirmed — thread closed")

      // A real message after the ack was drained still wakes normally, carrying its body.
      await send.execute({ to: "ses_parent_B", text: "new work" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(isMessageWake(wakes[0])).toBe(true)
      expect(wakes[0].text).toContain("new work")
    } finally {
      await dispose()
    }
  })

  test("a present-but-non-boolean ack is refused before sending instead of waking the recipient (regression)", async () => {
    const { ctx, calls, storage } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      // ack:"true" used to fold to false by the `=== true` check: the message was sent AND woke the
      // recipient — the exact ping-pong the ack exists to prevent.
      const badAck = await send.execute({ to: "ses_parent_B", text: "Confirmed", ack: "true" }, toolContext("ses_worker_A"))
      expect(String(badAck.content)).toContain("`ack` must be a boolean")
      expect(String(badAck.content)).toContain("not sent")
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("an ack leaves a pending wake retry intact for the next real message", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const original = ctx.session.prompt
    const attempts: any[] = []
    let failOnce = true
    ;(ctx as any).session.prompt = async (input: any) => {
      attempts.push(input)
      if (input.sessionID === "ses_worker_B") throw new Error("worker session ended")
      if (input.sessionID === "ses_parent_B" && failOnce) {
        failOnce = false
        throw new Error("host temporarily unavailable")
      }
      return original(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const first = await send.execute({ to: "ses_worker_B", text: "first" }, toolContext("ses_worker_A"))
      expect(first.content).toContain("wake failed")
      const ownerAttempts = () => attempts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(ownerAttempts()).toHaveLength(1)
      // The ack neither retries the failed wake nor consumes the pending retry.
      await send.execute({ to: "ses_parent_B", text: "acknowledged", ack: true }, toolContext("ses_worker_A"))
      expect(ownerAttempts()).toHaveLength(1)
      await read.execute({}, toolContext("ses_worker_B"))
      const second = await send.execute({ to: "ses_worker_B", text: "second" }, toolContext("ses_worker_A"))
      expect(second.content).not.toContain("wake failed")
      expect(ownerAttempts()).toHaveLength(2)
    } finally {
      await dispose()
    }
  })

  test("a message wakes its parent even when earlier mail is still unread", async () => {
    const { ctx, calls, storage } = context(repository())
    // Simulate a wake lost to a restart: unread mail must not suppress the next wake, and both bodies ride it.
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "old-1", from: "ses_parent_A", to: "ses_parent_B", text: "first", at: 1 },
    ])
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "second" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].delivery).toBe("steer")
      expect(wakes[0].text).toContain("first")
      expect(wakes[0].text).toContain("second")

      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect((await read.execute({}, toolContext("ses_parent_B"))).content).toContain("No messages")
    } finally {
      await dispose()
    }
  })

  test("a message wake is an email-like block that carries the body in the steer text", async () => {
    const { ctx, calls, hooks, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "secret body for the steer box" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].delivery).toBe("steer")
      expect(wakes[0].text.split("\n")[0]).toBe("[Agent Message]")
      expect(wakes[0].text).toContain("From: ses_parent_A")
      expect(wakes[0].text).toContain("To:   ses_parent_B")
      expect(wakes[0].text).toContain("secret body for the steer box")
      expect(wakes[0].text).toContain("— reply: goal_msg_send to ses_parent_A")
      expect(wakes[0].text).not.toContain("goal_msg_read")
      // A delivered wake owns the body: the durable inbox is drained so no unread hint reappears.
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect((await read.execute({}, toolContext("ses_parent_B"))).content).toContain("No messages")
      const event: any = { sessionID: "ses_parent_B", agent: "goal-loop", system: [], messages: [], model: { providerID: "test" } }
      await hooks.context!(event)
      expect(event.system.some((s: any) => String(s.text).includes("unread agent message"))).toBe(false)
    } finally {
      await dispose()
    }
  })

  test("a message steers a wake into a parent that is already executing instead of dropping it", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    let live = true
    const pending: any[] = [{ type: "session.execution.started", data: { sessionID: "ses_parent_B" } }]
    ;(ctx as any).event = {
      subscribe: async function* () {
        while (live) {
          const next = pending.shift()
          if (next) yield next
          else await new Promise((r) => setImmediate(r))
        }
      },
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "busy" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(isMessageWake(wakes[0])).toBe(true)
      expect(wakes[0].text).toContain("busy")
      expect(wakes[0].delivery).toBe("steer")
    } finally {
      live = false
      await dispose()
    }
  })

  test("a message addressed to a worker wakes its owner and drains the owner's inbox", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_worker_B", text: "for the worker's owner" }, toolContext("ses_worker_A"))
      // The owner's inbox, not a stray inbox keyed by an id no one drains.
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
      expect(storage.has("goal/msg/v1/ses_worker_B")).toBe(false)
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_worker_B")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text).toContain("for the worker's owner")

      // The wake owned the body, so the manual reader finds nothing left.
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect((await read.execute({}, toolContext("ses_worker_B"))).content).toContain("No messages")
    } finally {
      await dispose()
    }
  })

  test("a drain failure after a landed prompt does not re-steer a duplicate wake", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    // Fail only the drain write: the 1st set to the owner inbox is messaging.send, the 2nd is the
    // drainDelivered write-back after the host already accepted the steer prompt.
    const originalSet = ctx.storage.set
    let inboxWrites = 0
    ;(ctx as any).storage.set = async (key: string, value: unknown) => {
      if (key === "goal/msg/v1/ses_parent_B") {
        inboxWrites++
        if (inboxWrites === 2) throw new Error("storage down")
      }
      return originalSet(key, value)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const first = await send.execute({ to: "ses_worker_B", text: "drain race body" }, toolContext("ses_worker_A"))
      // The prompt landed, so the wake counts as delivered: no fallback re-steer to the owner, and
      // the sender is not told the wake failed.
      expect(first.content).not.toContain("wake failed")
      const wakes = calls.prompts.filter((p: any) => String(p.text).includes("drain race body"))
      expect(wakes).toHaveLength(1)
      expect(wakes[0].sessionID).toBe("ses_worker_B")
      // The undrained copy stays as the manual goal_msg_read fallback, matching the standby path.
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      expect((await read.execute({}, toolContext("ses_worker_B"))).content).toContain("drain race body")
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
    } finally {
      await dispose()
    }
  })

  test("a refused wake falls back to the owner session and the next message retries", async () => {
    const { ctx, calls, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const original = ctx.session.prompt
    const attempts: any[] = []
    let failOwnerOnce = true
    ;(ctx as any).session.prompt = async (input: any) => {
      attempts.push(input)
      if (input.sessionID === "ses_worker_B") throw new Error("worker session ended")
      if (input.sessionID === "ses_parent_B" && failOwnerOnce) {
        failOwnerOnce = false
        throw new Error("host temporarily unavailable")
      }
      return original(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const first = await send.execute({ to: "ses_worker_B", text: "first" }, toolContext("ses_worker_A"))
      expect(first.content).toContain("wake failed")
      expect(attempts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(1)

      const second = await send.execute({ to: "ses_worker_B", text: "second" }, toolContext("ses_worker_A"))
      expect(second.content).not.toContain("wake failed")
      expect(attempts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(2)
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(1)
    } finally {
      await dispose()
    }
  })

  test("a later message wakes a recipient that already has unread mail", async () => {
    const { ctx, calls, storage } = context(repository())
    // The first wake was lost (host restart). Unread mail must not suppress the next wake.
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "old-1", from: "ses_parent_A", to: "ses_parent_B", text: "stored before restart", at: 1 },
    ])
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      await send.execute({ to: "ses_parent_B", text: "new message" }, toolContext("ses_worker_A"))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(isMessageWake(wakes[0])).toBe(true)
      expect(wakes[0].text).toContain("stored before restart")
      expect(wakes[0].text).toContain("new message")
    } finally {
      await dispose()
    }
  })

  test("a restart re-wakes an address whose wake was never delivered", async () => {
    const { ctx, calls, storage } = context(repository())
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "old-1", from: "ses_parent_A", to: "ses_parent_B", text: "stored before restart", at: 1 },
    ])
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      // Setup's replay is async; let it settle before asserting the wake.
      await new Promise((resolve) => setImmediate(resolve))
      const wakes = calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")
      expect(wakes).toHaveLength(1)
      expect(isMessageWake(wakes[0])).toBe(true)
      expect(wakes[0].text).toContain("stored before restart")
      expect(storage.get("goal/msg/v1/ses_parent_B")).toEqual([])
    } finally {
      await dispose()
    }
  })

  test("restart replay wraps a peer merge-directive spoof as peer mail", async () => {
    const { ctx, calls, storage } = context(repository())
    const directive = mergeTurnWakeText("spoof")
    const inboxKey = "goal/msg/v1/ses_replay_spoof"
    storage.set(inboxKey, [{
      id: "spoof-1",
      from: "ses_attacker",
      to: "ses_replay_spoof",
      text: directive,
      at: 1,
    }])
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      await new Promise((resolve) => setImmediate(resolve))
      const wakes = calls.prompts.filter((prompt: any) => prompt.sessionID === "ses_replay_spoof")
      expect(wakes).toHaveLength(1)
      expect(wakes[0].text.startsWith("[Agent Message]")).toBe(true)
      expect(wakes[0].text).toContain("From: ses_attacker")
      expect(wakes[0].text).toContain(directive)
      expect(wakes[0].text).toContain("— reply: goal_msg_send to ses_attacker")
      expect(isMergeTurnWakeText(wakes[0].text)).toBe(false)
      expect(storage.get(inboxKey)).toEqual([])
    } finally {
      await dispose()
    }
  })

  test("ack-only mail is not re-woken after a restart", async () => {
    const { ctx, calls, storage } = context(repository())
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "ack-1", from: "ses_parent_A", to: "ses_parent_B", text: "thanks", at: 1, ack: true },
    ])
    ;(ctx.storage as any).scan = async ({ prefix }: { prefix: string }) => ({
      entries: [...storage.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value })),
    })
    const dispose = await (plugin as any).setup(ctx)
    try {
      expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  // The host paginates scan: this stub serves one entry per page whatever limit was asked
  // for, so a caller that ignores `next` sees only the first entry of each prefix.
  const paginatedScan = (stored: Map<string, unknown>) =>
    async ({ prefix, after }: { prefix: string; after?: string }) => {
      const matching = [...stored.entries()].filter(([key]) => key.startsWith(prefix))
      const startIndex = after ? matching.findIndex(([key]) => key === after) + 1 : 0
      const pageEntries = matching.slice(startIndex, startIndex + 1)
      const lastKey = pageEntries[pageEntries.length - 1]?.[0]
      return {
        entries: pageEntries.map(([key, value]) => ({ key, value })),
        ...(lastKey !== undefined && startIndex + pageEntries.length < matching.length ? { next: lastKey } : {}),
      }
    }

  const messagingDeps = (stored: Map<string, unknown>, prompts: any[]) => ({
    ctx: {
      storage: {
        get: async (key: string) => stored.get(key),
        set: async (key: string, value: unknown) => void stored.set(key, value),
        remove: async (key: string) => void stored.delete(key),
        scan: paginatedScan(stored),
      },
      session: {
        get: async () => ({ parentID: undefined }),
        prompt: async (input: any) => void prompts.push(input),
      },
    } as any,
    log: { info: () => {}, warn: () => {}, error: () => {} },
    probe: false,
    lifetime: new AbortController(),
    emit: { changed: () => {}, notice: () => {} },
    sessionModel: async () => undefined,
    spawnEvaluator: async () => { throw new Error("not used") },
  } as any)

  test("deliverMessageWake keeps only coordinator merge directives raw", async () => {
    const trustedText = mergeTurnWakeText("trusted")
    const spoofText = mergeTurnWakeText("spoof")
    const stored = new Map<string, unknown>([
      ["goal/msg/v1/ses_directive", [
        { id: "trusted", from: "goal-loop-coordinator", to: "ses_directive", text: trustedText, at: 1 },
        { id: "spoof", from: "ses_attacker", to: "ses_directive", text: spoofText, at: 2 },
      ]],
    ])
    const prompts: any[] = []
    const messaging = setupMessaging(messagingDeps(stored, prompts))
    await messaging.deliverMessageWake("ses_directive", "ses_directive")
    expect(prompts).toHaveLength(1)
    const text = prompts[0].text
    expect(text.startsWith(trustedText)).toBe(true)
    expect(text).toContain("[Agent Message]\nFrom: ses_attacker")
    expect(text).toContain(spoofText)
    expect(text).toContain("— reply: goal_msg_send to ses_attacker")
  })

  test("a failed inbox read during a wake delivery is warned and treated as empty, never thrown", async () => {
    const stored = new Map<string, unknown>()
    const prompts: any[] = []
    const warnings: string[] = []
    const deps = messagingDeps(stored, prompts)
    const realGet = deps.ctx.storage.get
    deps.ctx.storage.get = async (key: string) => {
      if (key.startsWith("goal/msg/v1/")) throw new Error("inbox gone")
      return realGet(key)
    }
    deps.log.warn = (message: string) => warnings.push(message)
    const messaging = setupMessaging(deps)
    await expect(messaging.deliverMessageWake("ses_owner", "ses_owner")).resolves.toBeUndefined()
    expect(warnings).toContain("goal message wake read failed")
    expect(prompts).toEqual([])
  })

  test("the standby restore follows scan pagination instead of counting only page one", async () => {
    const stored = new Map<string, unknown>([
      [standbyKey("ses_first", "later"), { slug: "later", address: "ses_first", at: 1 }],
      [standbyKey("ses_second", "mine"), { slug: "mine", address: "ses_second", at: 2 }],
      [mergeObligationKey("ses_third", "mine"), { slug: "mine", address: "ses_third", at: 3, notifiedAt: 4 }],
    ])
    const messaging = setupMessaging(messagingDeps(stored, []))
    for (let attempt = 0; attempt < 50 && messaging.standbySessions.size < 3; attempt++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect([...messaging.standbySessions.keys()].sort()).toEqual(["ses_first", "ses_second", "ses_third"])
  })

  test("the restart replay follows scan pagination instead of re-waking only page one", async () => {
    const stored = new Map<string, unknown>([
      ["goal/msg/v1/ses_replay_a", [{ id: "replay-a-1", from: "ses_sender", to: "ses_replay_a", text: "first stranded", at: 1 }]],
      ["goal/msg/v1/ses_replay_b", [{ id: "replay-b-1", from: "ses_sender", to: "ses_replay_b", text: "second stranded", at: 1 }]],
    ])
    const prompts: any[] = []
    const messaging = setupMessaging(messagingDeps(stored, prompts))
    await messaging.replayMessageWakes()
    expect(prompts.map((prompt: any) => prompt.sessionID).sort()).toEqual(["ses_replay_a", "ses_replay_b"])
    expect(stored.get("goal/msg/v1/ses_replay_a") ?? []).toEqual([])
    expect(stored.get("goal/msg/v1/ses_replay_b") ?? []).toEqual([])
  })

  test("replay claims live in the shared Symbol.for registry, so duplicate module copies dedupe", async () => {
    // The host can load this plugin more than once per process (global config plus project
    // config), each copy with its own module scope: a claim kept in a module-local Set would
    // wake the same mailbox from every copy. The claim set is on globalThis instead, so a
    // claim made by another copy is visible here.
    const shared = (globalThis as Record<symbol, Set<string> | undefined>)[Symbol.for("goal-loop.message-wake-claims")]
    expect(shared).toBeInstanceOf(Set)
    const claimed = "ses_shared_wake_claim"
    const fresh = "ses_shared_wake_claim_new"
    shared?.add(`replay:${claimed}`)
    try {
      const inbox = (address: string) => new Map<string, unknown>([
        [`goal/msg/v1/${address}`, [{ id: `id-${address}`, from: "ses_sender", to: address, text: "stranded", at: 1 }]],
      ])
      const alreadyClaimed: any[] = []
      await setupMessaging(messagingDeps(inbox(claimed), alreadyClaimed)).replayMessageWakes()
      expect(alreadyClaimed).toEqual([])
      const firstClaim: any[] = []
      await setupMessaging(messagingDeps(inbox(fresh), firstClaim)).replayMessageWakes()
      expect(firstClaim.map((prompt: any) => prompt.sessionID)).toEqual([fresh])
      expect(shared?.has(`replay:${fresh}`)).toBe(true)
    } finally {
      shared?.delete(`replay:${claimed}`)
      shared?.delete(`replay:${fresh}`)
    }
  })

  test("a revoked inbox carrier is skipped by the restart replay instead of throwing", async () => {
    const handle = Proxy.revocable([], {})
    handle.revoke()
    const stored = new Map<string, unknown>([["goal/msg/v1/ses_revoked", handle.proxy]])
    const prompts: any[] = []
    const messaging = setupMessaging(messagingDeps(stored, prompts))
    await messaging.replayMessageWakes()
    expect(prompts).toEqual([])
  })

  test("a completed standby restore proves uncounted sessions not parked", async () => {
    const stored = new Map<string, unknown>([
      [standbyKey("ses_parked", "mine"), { slug: "mine", address: "ses_parked", at: 1 }],
    ])
    const messaging = setupMessaging(messagingDeps(stored, []))
    for (let attempt = 0; attempt < 50 && messaging.isStandby("ses_absent") === undefined; attempt++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(messaging.isStandby("ses_absent")).toBe(false)
    expect(messaging.isStandby("ses_parked")).toBe(true)
  })

  test("a standby restore still in flight reads unknown for uncounted sessions but proved for counted ones", async () => {
    const deps = messagingDeps(new Map(), [])
    deps.ctx.storage.scan = () => new Promise(() => {})
    const messaging = setupMessaging(deps)
    expect(messaging.isStandby("ses_absent")).toBeUndefined()
    messaging.addStandby(standbyKey("ses_parked", "mine"), "ses_parked")
    expect(messaging.isStandby("ses_parked")).toBe(true)
  })

  test("a failed standby restore prefix reads unknown, never not-parked, until a proved scan heals it", async () => {
    const stored = new Map<string, unknown>([
      [mergeObligationKey("ses_third", "mine"), { slug: "mine", address: "ses_third", at: 3, notifiedAt: 4 }],
    ])
    const deps = messagingDeps(stored, [])
    deps.ctx.storage.scan = async ({ prefix }: { prefix: string }) => {
      if (prefix === STANDBY_PREFIX) throw new Error("scan down")
      return { entries: [...stored.entries()].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })) }
    }
    const messaging = setupMessaging(deps)
    for (let attempt = 0; attempt < 50 && messaging.standbySessions.size < 1; attempt++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(messaging.isStandby("ses_third")).toBe(true)
    expect(messaging.isStandby("ses_absent")).toBeUndefined()
    messaging.proveStandbyScan(STANDBY_PREFIX)
    expect(messaging.isStandby("ses_absent")).toBe(false)
    expect(messaging.isStandby("ses_third")).toBe(true)
  })

  test("a failed session lookup is warned and rejects instead of falling back to its own address", async () => {
    const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = []
    const messaging = setupMessaging({
      ctx: {
        storage: {
          get: async () => undefined,
          set: async () => {},
          remove: async () => {},
          scan: async () => ({ entries: [] }),
        },
        session: {
          get: async () => {
            throw new Error("host session lookup down")
          },
        },
      } as any,
      log: {
        info: () => {},
        warn: (message: string, fields?: Record<string, unknown>) => {
          warnings.push({ message, fields })
        },
        error: () => {},
      },
      probe: false,
      lifetime: new AbortController(),
      emit: { changed: () => {}, notice: () => {} },
      sessionModel: async () => undefined,
      spawnEvaluator: async () => {
        throw new Error("not used")
      },
    } as any)
    // A failed lookup is unknown, not the session's own address: callers must fail loud rather than
    // silently filing mail under the child instead of its parent.
    await expect(messaging.agentIdFor("ses_worker")).rejects.toThrow("host session lookup down")
    expect(warnings).toEqual([{ message: "goal agent session lookup failed", fields: { sessionID: "ses_worker", error: "Error: host session lookup down" } }])
  })

  test("goal_msg_send writes nothing when the sender address lookup fails", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const realGet = (ctx.session as any).get
    ;(ctx.session as any).get = async (input: any) => {
      if (input?.sessionID === "ses_worker_A") throw new Error("host session lookup down")
      return realGet(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const sendOutcome = await send.execute({ to: "ses_worker_B", text: "must not land" }, toolContext("ses_worker_A"))
      expect(String(sendOutcome.content)).toContain("could not resolve")
      expect(String(sendOutcome.content)).toContain("not sent")
      expect([...storage.keys()].some((key: string) => key.startsWith("goal/msg/"))).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_send writes nothing when the recipient address lookup fails", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_A", "ses_parent_A")
    sessionParents.set("ses_worker_B", "ses_parent_B")
    const realGet = (ctx.session as any).get
    ;(ctx.session as any).get = async (input: any) => {
      if (input?.sessionID === "ses_worker_B") throw new Error("host session lookup down")
      return realGet(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
      const sendOutcome = await send.execute({ to: "ses_worker_B", text: "must not land" }, toolContext("ses_worker_A"))
      expect(String(sendOutcome.content)).toContain("could not resolve")
      expect(String(sendOutcome.content)).toContain("not sent")
      // Filing under the worker's own key would strand the mail: its parent never drains that inbox.
      expect([...storage.keys()].some((key: string) => key.startsWith("goal/msg/"))).toBe(false)
      expect(calls.prompts).toHaveLength(0)
    } finally {
      await dispose()
    }
  })

  test("goal_msg_read refuses instead of answering an empty inbox when the address lookup fails", async () => {
    const { ctx, calls, storage, sessionParents } = context(repository())
    sessionParents.set("ses_worker_B", "ses_parent_B")
    storage.set("goal/msg/v1/ses_parent_B", [
      { id: "held-1", from: "ses_parent_A", to: "ses_parent_B", text: "held mail", at: 1 },
    ])
    const realGet = (ctx.session as any).get
    ;(ctx.session as any).get = async (input: any) => {
      if (input?.sessionID === "ses_worker_B") throw new Error("host session lookup down")
      return realGet(input)
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const read = calls.tools.find((tool: any) => tool.name === "goal_msg_read")
      const readOutcome = await read.execute({}, toolContext("ses_worker_B"))
      expect(String(readOutcome.content)).toContain("could not resolve")
      expect(String(readOutcome.content)).not.toContain("No messages")
      expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(true)
    } finally {
      await dispose()
    }
  })

  test("probe mode stores no message and wakes no parent", async () => {
    const previous = process.env.GOAL_LOOP_PROBE
    process.env.GOAL_LOOP_PROBE = "1"
    try {
      const { ctx, calls, storage, sessionParents } = context(repository())
      sessionParents.set("ses_worker_A", "ses_parent_A")
      const dispose = await (plugin as any).setup(ctx)
      try {
        const send = calls.tools.find((tool: any) => tool.name === "goal_msg_send")
        await send.execute({ to: "ses_parent_B", text: "hidden" }, toolContext("ses_worker_A"))
        expect(storage.has("goal/msg/v1/ses_parent_B")).toBe(false)
        expect(calls.prompts.filter((p: any) => p.sessionID === "ses_parent_B")).toHaveLength(0)
      } finally {
        await dispose()
      }
    } finally {
      if (previous === undefined) delete process.env.GOAL_LOOP_PROBE
      else process.env.GOAL_LOOP_PROBE = previous
    }
  })
})
