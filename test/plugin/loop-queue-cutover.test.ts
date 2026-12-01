/**
 * `/loop` now starts the queue-driven loop in packages/loop. The legacy arm() state machine is no
 * longer on this command path; these pins keep the bridge's inputs and the bare-command behavior.
 */
import { describe, expect, test } from "bun:test"
import { executeGoalLoopCommand } from "../../src/plugin/goal-loop/command.ts"
import type { CommandDeps } from "../../src/plugin/commands/shared.ts"
import type { QueueStartInput } from "../../src/plugin/goal-loop/queue-adapter.ts"

function harness() {
  const starts: QueueStartInput[] = []
  const notices: { kind: string; level: string; title: string; message: string }[] = []
  const bare: string[] = []
  const cleared: string[] = []
  const stopped: string[] = []
  const deps = {
    ctx: { location: { directory: "/repo" } },
    controller: { clear: (sessionID: string) => cleared.push(sessionID) },
    config: { maxLoops: 7 },
    emit: { notice: (n: { kind: string; level: string; title: string; message: string }) => notices.push(n) },
    handleBareLoop: async (sessionID: string) => { bare.push(sessionID); return "update" as const },
    startQueueLoop: (input: QueueStartInput) => {
      starts.push(input)
      return { id: "abcd1234", decision: { action: "work" as const, reason: "dispatched abcd1234" } }
    },
    stopQueueLoop: (sessionID: string) => { stopped.push(sessionID); return true },
  } as unknown as CommandDeps
  const run = (text: string) => executeGoalLoopCommand(
    { sessionID: "ses_parent", prompt: { text }, delivery: "continue" } as never,
    deps,
  )
  return { starts, notices, bare, cleared, stopped, run }
}

describe("/loop queue cutover", () => {
  test("starts a bounded queue loop with the objective, session, cwd and configured cap", async () => {
    const { starts, notices, bare, run } = harness()
    await run("  polish the rough edges  ")
    expect(starts.length).toBe(1)
    expect(starts[0]).toMatchObject({
      sessionID: "ses_parent",
      objective: "polish the rough edges",
      cwd: "/repo",
      maxLoops: 7,
    })
    expect(notices.length).toBe(1)
    expect(notices[0]!.kind).toBe("loop")
    expect(notices[0]!.message).toContain("dispatched abcd1234")
    expect(bare.length).toBe(0)
  });

  test("/loop clear stops the goal and the queue loop, and never starts a queue loop", async () => {
    const { starts, cleared, stopped, notices, run } = harness()
    await run("clear")
    expect(cleared).toEqual(["ses_parent"])
    expect(stopped).toEqual(["ses_parent"])
    expect(starts.length).toBe(0)
    expect(notices.at(-1)!.kind).toBe("cleared")
    expect(notices.at(-1)!.message).toContain("queue loop is stopped")
  });

  test("a throwing bridge is reported, not swallowed as a start", async () => {
    const { notices } = harness()
    // Rebuild the deps with a throwing startQueueLoop.
    const throwing = {
      ctx: { location: { directory: "/repo" } },
      config: { maxLoops: 5 },
      emit: { notice: (n: { kind: string; level: string; title: string; message: string }) => notices.push(n) },
      controller: { clear: () => {} },
      handleBareLoop: async () => "update" as const,
      startQueueLoop: () => { throw new Error("bridge down") },
      stopQueueLoop: () => true,
    } as unknown as CommandDeps
    await executeGoalLoopCommand(
      { sessionID: "ses_parent", prompt: { text: "do work" }, delivery: "continue" } as never,
      throwing,
    )
    expect(notices.at(-1)!.level).toBe("warning")
    expect(notices.at(-1)!.message).toContain("bridge down")
  });

  test("bare /loop stays an update check and never starts a queue loop", async () => {
    const { starts, bare, run } = harness()
    await run("   ")
    expect(bare).toEqual(["ses_parent"])
    expect(starts.length).toBe(0)
  });
});
