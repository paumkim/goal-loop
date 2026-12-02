/**
 * Shared command kernel. `/goal` and `/loop` own their registration and command-specific behavior
 * in sibling folders; only this arming step is common to both. The two commands still arm the same
 * one state machine (AGENTS.md "Goal semantics"), but editing one command's file cannot alter the other's.
 */
import type { Plugin } from "@opencode/plugin"
import { parseGoalCommand } from "../../core/parse.ts"
import type { GoalConfig } from "../../core/foundation/config.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { EmitterPort, SessionPort } from "../../runtime/ports.ts"
import type { ArmInput } from "../../harness.ts"
import type { QueueStartInput, QueueStartResult } from "../goal-loop/queue-adapter.ts"

type CommandTransform = Plugin.Context["command"]["transform"]
export type CommandEditor = Parameters<Parameters<CommandTransform>[0]>[0]
type AddedCommand = Parameters<CommandEditor["add"]>[0]
export type CommandExecuteArgs = Parameters<NonNullable<AddedCommand["execute"]>>[0]

export interface CommandDeps {
  readonly ctx: Plugin.Context
  readonly config: GoalConfig
  readonly nestedHeadless: boolean
  readonly controller: GoalController
  readonly emit: EmitterPort
  readonly session: SessionPort
  readonly arm: (input: ArmInput) => Promise<{ text: string; status: string }>
  readonly resetPending: Map<string, string>
  readonly handleBareLoop: (sessionID: string) => Promise<"update" | "status">
  /** `/loop` starts the queue-driven loop; injectable so tests never spawn the host CLI. */
  readonly startQueueLoop: (input: QueueStartInput) => QueueStartResult
  /** Stop and close the queue loop so `/loop clear` really ends it, not only the `/goal` evaluator. */
  readonly stopQueueLoop: (sessionID: string, cwd?: string) => boolean
  /** Queue counts for bare `/loop` status, independent of the update check. */
  readonly queueStatus?: (sessionID: string) => { readonly ok: boolean; readonly reason: string }
}

/** One arm() for the /goal path: distil the body, then use that same text as the kickoff and the armed condition.
 *  The raw words only survive as a provenance line. */
export async function executeArming(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  const { config, nestedHeadless, controller, emit, arm } = deps
  const raw = args.prompt.text ?? ""
  const parsed = parseGoalCommand(raw, config.maxConditionChars)
  // Status / clear / invalid are commands, not goals — never send them to the planner or arming.
  // controller.command re-parses the raw text and applies each non-set branch; skipping arm() keeps a
  // rejected or control command from emitting a transient planning snapshot it can never replace.
  if (parsed.type !== "set") {
    await controller.command({ sessionID: args.sessionID, text: raw, delivery: args.delivery ?? "steer" })
    return
  }
  if (nestedHeadless) {
    emit.notice({
      sessionID: args.sessionID,
      kind: "set",
      level: "info",
      title: "goal-loop",
      message: "Nested headless worker: goal arming is disabled; the live terminal owner is the only judge.",
    })
    return
  }
  await arm({
    sessionID: args.sessionID,
    raw,
    delivery: args.delivery,
    dispatch: async (input) => { await controller.command({ ...input }) },
    ...(args.prompt.files ? { files: args.prompt.files } : {}),
    ...(args.prompt.agents ? { agents: args.prompt.agents } : {}),
    ...(args.prompt.skills ? { skills: args.prompt.skills } : {}),
  })
}
