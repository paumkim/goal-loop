import { describe, expect, test } from "bun:test"
import { AgentMessaging, MAX_MESSAGES_PER_INBOX, MESSAGE_PREFIX, type AgentMessage } from "../../src/runtime/messaging.ts"
import type { Clock, StoragePort } from "../../src/runtime/ports.ts"

function storage() {
  const map = new Map<string, unknown>()
  const port: StoragePort = {
    get: async (key) => map.get(key),
    set: async (key, value) => void map.set(key, value),
    remove: async (key) => void map.delete(key),
    scan: async () => ({ entries: [] }),
  }
  return { port, map }
}

const clock: Clock = { now: () => 1_700_000_000_000, setTimeout: () => 0, clearTimeout: () => {} }

describe("agent-to-agent messaging", () => {
  test("messages are tagged by parent session id and route to the addressed inbox", async () => {
    const { port, map } = storage()
    const m = new AgentMessaging(port, clock)
    await m.send("ses_parent_A", "ses_parent_B", "hello from A")
    expect(map.has(`${MESSAGE_PREFIX}ses_parent_B`)).toBe(true)
    expect(map.has(`${MESSAGE_PREFIX}ses_parent_A`)).toBe(false)

    const inboxB = await m.drain("ses_parent_B")
    expect(inboxB).toHaveLength(1)
    expect(inboxB[0]).toMatchObject({ from: "ses_parent_A", to: "ses_parent_B", text: "hello from A" })
    expect(typeof inboxB[0]!.id).toBe("string")
    expect(inboxB[0]!.at).toBe(clock.now())
    expect(await m.drain("ses_parent_B")).toHaveLength(0)
  })

  test("ack messages carry a durable marker and ordinary messages do not", async () => {
    const { port } = storage()
    const m = new AgentMessaging(port, clock)
    await m.send("ses_A", "ses_B", "Confirmed — thread closed", true)
    await m.send("ses_A", "ses_B", "a real question")
    const inbox = await m.drain("ses_B")
    expect(inbox).toHaveLength(2)
    expect(inbox[0]!.ack).toBe(true)
    expect(inbox[0]!.text).toBe("Confirmed — thread closed")
    expect(inbox[1]!.ack).toBeUndefined()
  })

  test("a corrupt ack marker is ignored with the rest of the malformed message", async () => {
    const { port, map } = storage()
    const m = new AgentMessaging(port, clock)
    map.set(m.keyFor("ses_target"), [
      { from: "ses_A", to: "ses_target", text: "bad", at: 1, id: "bad", ack: "false" },
      { from: "ses_A", to: "ses_target", text: "good", at: 1, id: "good", ack: true },
    ])
    const inbox = await m.drain("ses_target")
    expect(inbox).toHaveLength(1)
    expect(inbox[0]!.ack).toBe(true)
  })

  test("a non-finite stamp makes the entry malformed; valid siblings still deliver and the corruption is traced once", async () => {
    const { port, map } = storage()
    const reported: unknown[] = []
    const m = new AgentMessaging(port, clock, { onError: (error) => void reported.push(error) })
    map.set(m.keyFor("ses_target"), [
      { from: "ses_A", to: "ses_target", text: "nan", at: NaN, id: "nan" },
      { from: "ses_A", to: "ses_target", text: "inf", at: Infinity, id: "inf" },
      { from: "ses_A", to: "ses_target", text: "good", at: 1, id: "good" },
    ])
    expect(await m.count("ses_target")).toBe(1)
    expect(await m.count("ses_target")).toBe(1)
    expect(reported).toHaveLength(1)
    const inbox = await m.drain("ses_target")
    expect(inbox.map((x) => x.text)).toEqual(["good"])
  })

  test("an array carrying message fields is still not a message", async () => {
    // foundation isRecord excludes arrays; isMessage must inherit that, or a JSON array with
    // message-shaped properties would be delivered as mail.
    const { port, map } = storage()
    const errors: unknown[] = []
    const m = new AgentMessaging(port, clock, { onError: (error) => errors.push(error) })
    map.set(m.keyFor("ses_target"), [Object.assign([], { id: "arr", from: "ses_A", to: "ses_target", text: "sneaky", at: 1 })])
    expect(await m.drain("ses_target")).toHaveLength(0)
    expect(errors.map(String)).toEqual(["Error: message inbox for ses_target contains shape-invalid entries"])
  })

  test("two-way exchange: each parent is both sender and receiver", async () => {
    const { port } = storage()
    const m = new AgentMessaging(port, clock)
    await m.send("ses_A", "ses_B", "question")
    await m.send("ses_B", "ses_A", "answer")
    const forA = await m.drain("ses_A")
    const forB = await m.drain("ses_B")
    expect(forA.map((x) => x.from)).toEqual(["ses_B"])
    expect(forA[0]!.text).toBe("answer")
    expect(forB.map((x) => x.from)).toEqual(["ses_A"])
    expect(forB[0]!.text).toBe("question")
  })

  test("concurrent sends to one inbox do not lose messages", async () => {
    const { port } = storage()
    const m = new AgentMessaging(port, clock)
    await Promise.all(Array.from({ length: 25 }, (_, i) => m.send(`ses_${i}`, "ses_target", `m${i}`)))
    const inbox = await m.drain("ses_target")
    expect(inbox).toHaveLength(25)
    expect(new Set(inbox.map((x) => x.text)).size).toBe(25)
  })

  test("concurrent sends from separate instances do not lose messages", async () => {
    const { port } = storage()
    const first = new AgentMessaging(port, clock)
    const second = new AgentMessaging(port, clock)
    await Promise.all([
      first.send("ses_A", "ses_target", "from-first"),
      second.send("ses_B", "ses_target", "from-second"),
    ])
    const inbox = await first.drain("ses_target")
    expect(inbox.map((message) => message.text).sort()).toEqual(["from-first", "from-second"])
  })

  test("same-clock instances keep message ids unique and drain only delivered mail", async () => {
    const { port } = storage()
    const first = new AgentMessaging(port, clock)
    const second = new AgentMessaging(port, clock)
    const delivered = await first.send("ses_A", "ses_target", "delivered")
    const pending = await second.send("ses_B", "ses_target", "pending")
    // Plugin instances share storage but not id state, so equal timestamps must not alias mail.
    expect(delivered.id).not.toBe(pending.id)
    await first.drainDelivered("ses_target", [delivered.id])
    expect(await first.peek("ses_target")).toEqual([pending])
  })

  test("an inbox is capped and drops the oldest messages", async () => {
    const { port } = storage()
    const m = new AgentMessaging(port, clock)
    for (let i = 0; i < MAX_MESSAGES_PER_INBOX + 5; i++) await m.send("ses_sender", "ses_target", `m${i}`)
    const inbox = await m.drain("ses_target")
    expect(inbox).toHaveLength(MAX_MESSAGES_PER_INBOX)
    expect(inbox[0]!.text).toBe("m5")
    expect(inbox.at(-1)!.text).toBe(`m${MAX_MESSAGES_PER_INBOX + 4}`)
  })

  test("count reflects queued messages without clearing them", async () => {
    const { port } = storage()
    const m = new AgentMessaging(port, clock)
    expect(await m.count("ses_target")).toBe(0)
    await m.send("ses_A", "ses_target", "one")
    await m.send("ses_B", "ses_target", "two")
    expect(await m.count("ses_target")).toBe(2)
    expect(await m.count("ses_target")).toBe(2)
    await m.drain("ses_target")
    expect(await m.count("ses_target")).toBe(0)
  })

  test("a non-array inbox fails loud instead of reading as empty or being overwritten", async () => {
    const { port, map } = storage()
    const m = new AgentMessaging(port, clock)
    map.set(m.keyFor("ses_target"), { nope: true })
    // A fake-empty read made count() defeat the fail-closed unread hint and send() overwrite the inbox.
    await expect(m.count("ses_target")).rejects.toThrow(/invalid shape/)
    await expect(m.send("ses_A", "ses_target", "second")).rejects.toThrow(/invalid shape/)
    expect(map.get(m.keyFor("ses_target"))).toEqual({ nope: true })
  })

  test("shape-invalid entries inside an array are filtered, valid mail still delivers, and the corruption is traced once per inbox", async () => {
    const { port, map } = storage()
    const reported: unknown[] = []
    const m = new AgentMessaging(port, clock, { onError: (error) => void reported.push(error) })
    map.set(m.keyFor("ses_target"), ["junk", { from: "x", to: "ses_target", text: "y", at: 1, id: "good" }])
    expect(await m.count("ses_target")).toBe(1)
    expect(await m.count("ses_target")).toBe(1)
    expect(reported).toHaveLength(1)
    expect(String(reported[0])).toContain("invalid")
    const inbox = await m.drain("ses_target") as AgentMessage[]
    expect(inbox).toHaveLength(1)
    expect(inbox[0]!.text).toBe("y")
  })

  test("a throwing onError hook does not break a salvaged inbox read", async () => {
    const { port, map } = storage()
    const m = new AgentMessaging(port, clock, { onError: () => { throw new Error("hook failed") } })
    map.set(m.keyFor("ses_target"), ["junk", { from: "x", to: "ses_target", text: "y", at: 1, id: "good" }])
    expect(await m.count("ses_target")).toBe(1)
  })

  test("read-only (probe) mode never persists and reports an empty inbox", async () => {
    const { port, map } = storage()
    const m = new AgentMessaging(port, clock, { readOnly: true })
    await m.send("ses_A", "ses_B", "hidden")
    expect(map.size).toBe(0)
    expect(await m.count("ses_B")).toBe(0)
    expect(await m.drain("ses_B")).toEqual([])
  })

  test("a storage read failure is surfaced, never reported as an empty inbox", async () => {
    const throwing: StoragePort = {
      get: async () => { throw new Error("storage down") },
      set: async () => {},
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    }
    const m = new AgentMessaging(throwing, clock)
    await expect(m.count("ses_B")).rejects.toThrow("storage down")
    await expect(m.drain("ses_B")).rejects.toThrow("storage down")
    await expect(m.send("ses_A", "ses_B", "still works")).rejects.toThrow("storage down")
  })

  test("a failed inbox read never overwrites the inbox with a single message", async () => {
    let writes = 0
    const failingRead: StoragePort = {
      get: async () => { throw new Error("transient read failure") },
      set: async () => { writes++ },
      remove: async () => {},
      scan: async () => ({ entries: [] }),
    }
    const m = new AgentMessaging(failingRead, clock)
    await expect(m.send("ses_A", "ses_B", "second")).rejects.toThrow("transient read failure")
    // The old load() swallowed the read error and wrote [second], silently dropping every prior message.
    expect(writes).toBe(0)
  })
})
