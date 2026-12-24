import { afterAll, describe, expect, test } from "bun:test"
import plugin from "../../index.ts"
import { COLD_REPLAY, RECAP_MAX_CHARS, RECAP_MAX_LINES } from "../../src/index.ts"
import { executeResetContextCommand } from "../../src/plugin/commands/reset-context.ts"
import { handoffPathForSession } from "../../src/plugin/goal-loop/work-directive.ts"
import { measureRecap, recapWithinBounds, clampRecap } from "../../src/core/foundation/reset-recap.ts"
import { repository, context, cleanupRepositories } from "./helpers"
afterAll(cleanupRepositories)

describe("/reset-context drops context in place", () => {
  test("the command compacts the same session and the hook installs an empty checkpoint", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      expect(command).toBeDefined()
      expect(command.description).toContain("same session ID")
      await command.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })
      // The host is asked to compact this session — no new session is created.
      expect(calls.compacts).toEqual(["ses_1"])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      // An empty checkpoint replays with no conversation messages: a cold-start context with the same
      // session ID, and no native window to trigger the upstream "Provider compaction" divider.
      expect(event.result?.summary).toBe("")
      expect(event.result?.native).toBeUndefined()
      expect(event.result?.metadata).toEqual({ recent: "" })
      expect(calls.notices.some((notice: any) => notice.message.includes("no conversation history"))).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("an optional recap becomes the only carried-forward checkpoint", async () => {
    const { ctx, calls, hooks } = context(repository())
    const recap = [
      "STATE: wt/reset-context-recap-handoff, wiring recap into /reset-context",
      "DIAGNOSIS: commands.ts set an empty string; hooks.ts copied it to an empty summary",
      "MODEL: the slash command can carry the same five-field handoff as the tool",
      "ACTION: built and verified on the lease branch",
      "NEXT: merge and keep the plain no-argument cold path",
    ].join("\n")
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      expect(command.description).toContain("STATE:")
      expect(command.description).toContain("NEXT:")
      await command.execute({ sessionID: "ses_1", prompt: { text: recap }, delivery: "steer" })
      expect(calls.compacts).toEqual(["ses_1"])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result?.summary).toBe(recap)
      expect(event.result?.native).toBeUndefined()
      expect(event.result?.metadata).toEqual({ recent: "" })
      expect(calls.notices.some((notice: any) => notice.message.includes("only your recap"))).toBe(true)
    } finally {
      await dispose?.()
    }
  })

  test("an oversized recap refuses before marking or compacting", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      let threw = false
      try {
        await command.execute({ sessionID: "ses_1", prompt: { text: "x".repeat(RECAP_MAX_CHARS + 1) }, delivery: "steer" })
      } catch {
        threw = true
      }
      expect(threw).toBe(true)
      expect(calls.compacts).toEqual([])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("a failed compaction clears the pending recap and rethrows, so no stale checkpoint is installed later", async () => {
    const { ctx, calls, hooks } = context(repository())
    ;(ctx.session as any).compact = async () => {
      throw new Error("compact failed")
    }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      let thrown: unknown
      try {
        await command.execute({ sessionID: "ses_1", prompt: { text: "recap line" }, delivery: "steer" })
      } catch (error) {
        thrown = error
      }
      expect((thrown as Error)?.message).toBe("compact failed")
      expect(calls.notices.some((notice: any) => String(notice.message).includes("Context reset"))).toBe(false)
      // The mark was dropped with the failure: the next compaction keeps its own summary.
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("the override is consumed once, so a later automatic compaction keeps the harness summary", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      await command.execute({ sessionID: "ses_1", prompt: { text: "" }, delivery: "steer" })
      const first: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(first)
      expect(first.result?.native).toBeUndefined()
      expect(first.result?.metadata).toEqual({ recent: "" })
      const second: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(second)
      expect(second.result).toBeUndefined()
      const other: any = { sessionID: "ses_other", result: undefined }
      await hooks.compaction!(other)
      expect(other.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("goal_reset_context carries a bounded handoff", () => {
  const recap = [
    "STATE: wt/reset-context-self-serve, implementing the agent-callable reset tool",
    "DIAGNOSIS: src/index.ts:75 COLD_REPLAY was empty; src/plugin/host-hooks.ts:53 consumed the mark",
    "MODEL: agent writes the recap; hook copies it into a per-session checkpoint",
    "ACTION: added goal_reset_context next to goal_msg_send",
    "NEXT: run bun run check, submit, then merge-next",
  ].join("\n")

  test("registers beside goal_msg_send with a short required recap argument", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const names = calls.tools.map((tool: any) => tool.name)
      expect(names).toContain("goal_msg_send")
      expect(names).toContain("goal_reset_context")
      expect(names).toContain("goal_handoff_path")
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      expect(tool.input.required).toContain("recap")
      expect(tool.description.split(". ").filter(Boolean).length).toBeLessThanOrEqual(2)
      expect(tool.description).toContain("goal_handoff_path")
      expect(tool.description).not.toContain(".goal-loop/handoff.md")
    } finally {
      await dispose?.()
    }
  })

  test("goal_handoff_path returns concrete disjoint session paths", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_handoff_path")
      const one = await tool.execute({}, { sessionID: "ses_1" })
      const two = await tool.execute({}, { sessionID: "ses_2" })
      expect(one.content).toBe(handoffPathForSession("ses_1"))
      expect(two.content).toBe(handoffPathForSession("ses_2"))
      expect(one.content).toBe(".goal-loop/handoff-ses_1.md")
      expect(one.content).not.toBe(two.content)
    } finally {
      await dispose?.()
    }
  })

  test("enforces the line and char caps without marking or compacting", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      const manyLines = Array.from({ length: RECAP_MAX_LINES + 1 }, (_, i) => `STATE: line ${i}`).join("\n")
      const overLines = await tool.execute({ recap: manyLines }, { sessionID: "ses_1" })
      expect(overLines.content).toContain("too long")
      const manyChars = "x".repeat(RECAP_MAX_CHARS + 1)
      const overChars = await tool.execute({ recap: manyChars }, { sessionID: "ses_1" })
      expect(overChars.content).toContain("too long")
      const empty = await tool.execute({ recap: "  " }, { sessionID: "ses_1" })
      expect(empty.content).toContain("non-empty")
      expect(calls.compacts).toEqual([])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("installs the recap as the only carried-forward checkpoint, once, without re-arming", async () => {
    const { ctx, calls, hooks, storage } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      await tool.execute({ recap }, { sessionID: "ses_1" })
      expect(calls.compacts).toEqual(["ses_1"])
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result.summary).toBe(recap)
      expect(event.result.metadata).toEqual({ recent: "" })
      expect(event.result.native).toBeUndefined()
      // A per-session copy, never a mutation of the shared constant.
      expect(COLD_REPLAY.summary).toBe("")
      expect(COLD_REPLAY.metadata.recent).toBe("")
      // The mark is one-shot; a later ordinary compaction keeps the harness summary.
      const second: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(second)
      expect(second.result).toBeUndefined()
      // The tool never arms a goal or injects a continuation prompt.
      expect(calls.prompts).toEqual([])
      expect([...storage.keys()]).toEqual([])
    } finally {
      await dispose?.()
    }
  })

  test("a marked session with a recap leaves other sessions and the command path untouched", async () => {
    const { ctx, calls, hooks } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      await tool.execute({ recap }, { sessionID: "ses_1" })
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      await command.execute({ sessionID: "ses_2", prompt: { text: "" }, delivery: "steer" })
      expect(calls.compacts).toEqual(["ses_1", "ses_2"])
      const first: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(first)
      expect(first.result.summary).toBe(recap)
      const plain: any = { sessionID: "ses_2", result: undefined }
      await hooks.compaction!(plain)
      expect(plain.result.summary).toBe("")
      expect(plain.result.metadata).toEqual({ recent: "" })
      const other: any = { sessionID: "ses_other", result: undefined }
      await hooks.compaction!(other)
      expect(other.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })

  test("a failed compact clears the mark so a later compaction keeps its summary", async () => {
    const { ctx, calls, hooks } = context(repository())
    ;(ctx.session as any).compact = async () => { throw new Error("compact failed") }
    const dispose = await (plugin as any).setup(ctx)
    try {
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      let threw = false
      try {
        await tool.execute({ recap }, { sessionID: "ses_1" })
      } catch {
        threw = true
      }
      expect(threw).toBe(true)
      const event: any = { sessionID: "ses_1", result: undefined }
      await hooks.compaction!(event)
      expect(event.result).toBeUndefined()
    } finally {
      await dispose?.()
    }
  })
})

describe("restore cannot outlive plugin teardown", () => {
  test("a restore still awaiting storage does not write after dispose", async () => {
    const directory = repository()
    const { ctx, storage } = context(directory)
    const record = {
      version: 1,
      id: "goal_restored",
      sessionID: "ses_1",
      directory,
      condition: "the parser is correct",
      status: "active",
      setAt: 1_000_000,
      startedAt: 1_000_000,
      turns: 1,
      stall: 0,
      retries: 0,
      checkins: 0,
      baseline: { cost: 1, input: 100, output: 10, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      history: [],
      pendingEvaluation: { phase: "evaluate", condition: "the parser is correct", turn: 1, tools: [] },
    }
    storage.set("goal/v1/ses_1", structuredClone(record))
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    ;(ctx.storage as any).scan = async () => {
      await gate
      return { entries: [{ key: "goal/v1/ses_1", value: structuredClone(record) }] }
    }
    const dispose = await (plugin as any).setup(ctx)
    let writes = 0
    const originalSet = ctx.storage.set
    ;(ctx.storage as any).set = async (key: string, value: unknown) => {
      writes++
      return originalSet(key, value)
    }
    // Teardown begins while restore is parked on the scan. Release the gate shortly afterwards:
    // a correct disposer waits for restore and all writes land before it resolves.
    const disposing = dispose()
    setTimeout(() => release(), 20)
    await disposing
    const writesAtTeardown = writes
    await new Promise((r) => setTimeout(r, 50))
    // Without awaiting restore, adopt + resumePendingEvaluations commit after dispose's flush.
    expect(writes).toBe(writesAtTeardown)
  })
})

describe("the reset recap bound has one home", () => {
  test("the tool and the command refuse the same recap, and the description advertises the same numbers", async () => {
    const { ctx, calls } = context(repository())
    const dispose = await (plugin as any).setup(ctx)
    try {
      const command = calls.commands.find((command: any) => command.name === "reset-context")
      const tool = calls.tools.find((tool: any) => tool.name === "goal_reset_context")
      expect(command.description).toContain(`${RECAP_MAX_LINES} lines / ${RECAP_MAX_CHARS} chars`)
      // One char over the bound: both surfaces refuse, and neither marks the session for compaction.
      const over = "x".repeat(RECAP_MAX_CHARS + 1)
      const toolReply = await tool.execute({ recap: over }, { sessionID: "ses_1" })
      expect(toolReply.content).toBe(`${expectedRefusal("goal_reset_context", over)} Shorten it and call again.`)
      let commandError: unknown
      try {
        await command.execute({ sessionID: "ses_1", prompt: { text: over }, delivery: "steer" })
      } catch (error) {
        commandError = error
      }
      expect(String(commandError)).toContain(expectedRefusal("/reset-context", over))
      // One line over the bound is refused the same way, and exactly at the bound both accept.
      const manyLines = Array.from({ length: RECAP_MAX_LINES + 1 }, () => "STATE: x").join("\n")
      expect((await tool.execute({ recap: manyLines }, { sessionID: "ses_1" })).content).toContain(expectedRefusal("goal_reset_context", manyLines))
      expect(calls.compacts).toEqual([])
      const atBound = Array.from({ length: RECAP_MAX_LINES }, () => "STATE: x").join("\n")
      expect(measureRecap(atBound)).toEqual({ lines: RECAP_MAX_LINES, chars: atBound.length })
      expect(recapWithinBounds(measureRecap(atBound))).toBe(true)
      await command.execute({ sessionID: "ses_1", prompt: { text: atBound }, delivery: "steer" })
      expect(calls.compacts).toEqual(["ses_1"])
    } finally {
      await dispose?.()
    }
  })

  test("the bound counts code points, not UTF-16 units", () => {
    // A surrogate pair is one character to the agent that wrote it; counting units would refuse a legal recap.
    const pairs = "\u{1F600}".repeat(RECAP_MAX_CHARS)
    expect(pairs.length).toBe(RECAP_MAX_CHARS * 2)
    expect(measureRecap(pairs).chars).toBe(RECAP_MAX_CHARS)
    expect(recapWithinBounds(measureRecap(pairs))).toBe(true)
  })

  test("a generated recap is clamped to both bounds before it becomes a checkpoint", () => {
    // The work-loop wake has no author to shorten an over-long recap, and that recap is the
    // session's only carried context: it clamps instead of handing the host an over-bound one.
    expect(measureRecap(clampRecap("a".repeat(RECAP_MAX_CHARS + 20)))).toEqual({ lines: 1, chars: RECAP_MAX_CHARS })
    const tall = clampRecap(Array.from({ length: RECAP_MAX_LINES + 2 }, () => "STATE: x").join("\n"))
    expect(measureRecap(tall).lines).toBe(RECAP_MAX_LINES)
    // Code points, not UTF-16 units: a surrogate pair at the boundary is never split.
    const pairs = clampRecap("\u{1F600}".repeat(RECAP_MAX_CHARS + 2))
    expect(measureRecap(pairs).chars).toBe(RECAP_MAX_CHARS)
    expect(pairs).toBe("\u{1F600}".repeat(RECAP_MAX_CHARS))
    // A recap already inside the bound passes through untouched.
    expect(clampRecap("STATE: ok")).toBe("STATE: ok")
  })
})

describe("/reset-context compaction failure", () => {
  test("a refused compaction clears the pending recap, keeps no success notice and rethrows", async () => {
    const resetPending = new Map<string, string>()
    const notices: unknown[] = []
    let seenByCompact: string | undefined
    const failure = new Error("compaction refused")
    const command = executeResetContextCommand(
      { sessionID: "ses_1", prompt: { text: "STATE: mid-flight" }, delivery: "steer" } as any,
      {
        ctx: {} as any,
        emit: { notice: (notice) => notices.push(notice) },
        session: {
          compact: async () => {
            // The recap is marked before the host call so the compaction hook can read it.
            seenByCompact = resetPending.get("ses_1")
            throw failure
          },
        } as any,
        resetPending,
      },
    )
    await expect(command).rejects.toThrow("compaction refused")
    // A failed compact must not leave the recap behind for the next reset, and must not claim success.
    expect(seenByCompact).toBe("STATE: mid-flight")
    expect(resetPending.has("ses_1")).toBe(false)
    expect(notices).toEqual([])
  })
})

/** The refusal both surfaces print for an oversized recap: the shared helper's text. */
function expectedRefusal(subject: string, recap: string): string {
  const measurement = measureRecap(recap)
  return `${subject} recap is too long: ${measurement.lines} lines / ${measurement.chars} chars; limit is ${RECAP_MAX_LINES} lines / ${RECAP_MAX_CHARS} chars.`
}
