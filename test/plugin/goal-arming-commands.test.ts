/**
 * `/goal` arming routing: status / clear / invalid are commands, not goals.
 *
 * Regression guard for the hidden failure where every raw body was passed to `arm()` regardless of
 * `parseGoalCommand`, so a control word or an over-limit (invalid) condition could trigger an arm-time
 * planner generation (and a transient `queued` planning snapshot) on a request that is never armed.
 * Non-`set` inputs must reach `controller.command` directly and never touch the arming/planning path.
 */
import { describe, expect, test } from "bun:test"
import { CLEAR_ALIASES } from "../../src/core/parse.ts"
import type { CommandDeps, CommandExecuteArgs } from "../../src/plugin/commands/shared.ts"
import { executeGoalCommand } from "../../src/plugin/goal/command.ts"

interface Calls {
  readonly arm: Array<Record<string, unknown>>
  readonly command: Array<Record<string, unknown>>
  readonly notices: Array<Record<string, unknown>>
}

function harness(opts: { maxConditionChars?: number; nestedHeadless?: boolean; text: string }) {
  const calls: Calls = { arm: [], command: [], notices: [] }
  const deps = {
    config: { maxConditionChars: opts.maxConditionChars ?? Number.MAX_SAFE_INTEGER },
    nestedHeadless: opts.nestedHeadless ?? false,
    controller: { command: async (input: Record<string, unknown>) => void calls.command.push(input) },
    emit: { notice: (notice: Record<string, unknown>) => void calls.notices.push(notice) },
    arm: async (input: Record<string, unknown>) => { calls.arm.push(input); return { text: "", status: "active" } },
  } as unknown as CommandDeps
  const args = { sessionID: "ses_1", delivery: "steer", prompt: { text: opts.text } } as unknown as CommandExecuteArgs
  return { calls, deps, args }
}

describe("/goal non-set commands bypass arming and planning", () => {
  test("empty /goal is status, never armed", async () => {
    const { calls, deps, args } = harness({ text: "   " })
    await executeGoalCommand(args, deps)
    expect(calls.arm).toHaveLength(0)
    expect(calls.command).toHaveLength(1)
    expect(calls.command[0]!.text).toBe("   ")
  })

  test("every clear alias is a clear command, never armed", async () => {
    for (const word of CLEAR_ALIASES) {
      const { calls, deps, args } = harness({ text: word })
      await executeGoalCommand(args, deps)
      expect(calls.arm, word).toHaveLength(0)
      expect(calls.command, word).toHaveLength(1)
      expect(calls.command[0]!.text, word).toBe(word)
    }
  })

  test("clear alias case-insensitive, never armed", async () => {
    const { calls, deps, args } = harness({ text: "Clear" })
    await executeGoalCommand(args, deps)
    expect(calls.arm).toHaveLength(0)
    expect(calls.command).toHaveLength(1)
  })

  test("over-limit condition is invalid, never sent to the planner or armed", async () => {
    // Over-limit raw would satisfy needsDistillation; it must still never reach arm()/planGoal.
    const raw = `${"x".repeat(11)}\nsecond line`
    const { calls, deps, args } = harness({ text: raw, maxConditionChars: 10 })
    await executeGoalCommand(args, deps)
    expect(calls.arm).toHaveLength(0)
    expect(calls.command).toHaveLength(1)
    expect(calls.command[0]!.text).toBe(raw)
  })

  test("a real goal is armed once and not sent as a bare command", async () => {
    const { calls, deps, args } = harness({ text: "make the tests pass" })
    await executeGoalCommand(args, deps)
    expect(calls.arm).toHaveLength(1)
    expect(calls.command).toHaveLength(0)
    expect(calls.arm[0]!.raw).toBe("make the tests pass")
  })

  test("nested headless blocks arming a set goal but still routes control commands", async () => {
    const set = harness({ text: "make the tests pass", nestedHeadless: true })
    await executeGoalCommand(set.args, set.deps)
    expect(set.calls.arm).toHaveLength(0)
    expect(set.calls.command).toHaveLength(0)
    expect(set.calls.notices).toHaveLength(1)

    const clear = harness({ text: "clear", nestedHeadless: true })
    await executeGoalCommand(clear.args, clear.deps)
    expect(clear.calls.arm).toHaveLength(0)
    expect(clear.calls.command).toHaveLength(1)
    expect(clear.calls.command[0]!.text).toBe("clear")
  })
})
