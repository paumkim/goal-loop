/** Command registration and the bare `/goal-loop` handler for the server plugin. */
import { readFileSync } from "node:fs"
import path from "node:path"
import type { Plugin } from "@opencode/plugin"
import type { GoalConfig } from "../core/config.ts"
import type { GoalController } from "../runtime/controller.ts"
import type { EmitterPort, SessionPort } from "../runtime/ports.ts"
import type { ArmInput } from "../harness.ts"
import { parseGoalCommand } from "../core/parse.ts"
import { userFacingError } from "../tui-error.ts"
import { update as cliUpdate } from "../../bin/goal-loop.mjs"

const DESCRIPTION = "keep working until a condition is met"
const LOOP_DESCRIPTION = "keep working toward an objective; bare /goal-loop checks for plugin updates; each achieved goal arms an improved one"

/**
 * The optional `/reset-context` recap follows the same bound as the `goal_reset_context` tool's
 * argument (`RECAP_MAX_LINES`/`RECAP_MAX_CHARS` in setup.ts). Kept here because this module owns the
 * command and setup.ts owns the tool; both are checked before anything is marked for compaction.
 */
const RESET_RECAP_MAX_LINES = 10
const RESET_RECAP_MAX_CHARS = 600

/** Load the real handoff contract so the command advertises the same five fields agents are told to write. */
const RESET_DESCRIPTION = (): string => {
  const base = "Drop this session's context in place, keeping the same session ID. Optional argument: a compact STATE/DIAGNOSIS/MODEL/ACTION/NEXT recap (10 lines / 600 chars); with no argument the next turn starts cold."
  try {
    const template = path.resolve(import.meta.dir, "..", "..", "prompts", "handoff", "recap.md")
    return `${base}\n${readFileSync(template, "utf8").trim()}`
  } catch {
    return base
  }
}

interface BareLoopDeps {
  readonly ctx: Plugin.Context
  readonly config: GoalConfig
  readonly probe: boolean
  readonly lifetime: AbortController
  readonly emit: EmitterPort
  readonly controller: GoalController
}

/** Bare `/goal-loop` = deferred update check; the timer set is returned so setup teardown can clear it. */
export function createBareLoopHandler(deps: BareLoopDeps) {
  const { ctx, config, probe, lifetime, emit, controller } = deps
  // `plugins[].options.update` is the one source of truth, already parsed into `config.update` alongside
  // every other option. The check never blocks prompt admission: it is deferred to the next macrotask,
  // so a fast plugin disposal aborts it before any network request leaves the machine. An immediate
  // toast tells the user the check started; a second toast carries the result. `mode: off` (and probe
  // mode) keep the old status-only behavior.
  const updateTimers = new Set<ReturnType<typeof setTimeout>>()
  const scheduleUpdateCheck = (sessionID: string) => {
    if (probe || config.update.mode !== "auto") return
    emit.notice({
      sessionID,
      kind: "set",
      level: "info",
      title: "goal-loop update",
      message: `Checking GitHub for the ${config.update.channel} channel…`,
    })
    const timer = setTimeout(() => {
      updateTimers.delete(timer)
      if (lifetime.signal.aborted) return
      void (async () => {
        try {
          const result = await cliUpdate([], { env: process.env, cwd: ctx.location.directory })
          const text = (result.stdout || result.stderr).trim() || "Update check produced no output."
          if (!lifetime.signal.aborted) emit.notice({
            sessionID,
            kind: "set",
            level: result.code === 0 ? "info" : "warning",
            title: "goal-loop update",
            message: text,
          })
        } catch (error) {
          if (!lifetime.signal.aborted) emit.notice({
            sessionID,
            kind: "set",
            level: "warning",
            title: "goal-loop update",
            message: `Could not check for updates. ${userFacingError(error)}`,
          })
        }
      })()
    }, 0)
    updateTimers.add(timer)
  }
  const handleBareLoop = async (sessionID: string): Promise<"update" | "status"> => {
    if (probe || config.update.mode !== "auto") {
      await controller.status(sessionID)
      return "status"
    }
    scheduleUpdateCheck(sessionID)
    return "update"
  }
  return { handleBareLoop, updateTimers }
}

interface CommandDeps {
  readonly ctx: Plugin.Context
  readonly config: GoalConfig
  readonly nestedHeadless: boolean
  readonly controller: GoalController
  readonly emit: EmitterPort
  readonly session: SessionPort
  readonly arm: (input: ArmInput) => Promise<{ text: string; status: string }>
  readonly resetPending: Map<string, string>
  readonly handleBareLoop: (sessionID: string) => Promise<"update" | "status">
}

export async function registerCommands(deps: CommandDeps): Promise<void> {
  const { ctx, config, nestedHeadless, controller, emit, session, arm, resetPending, handleBareLoop } = deps
  // ---- the /goal, /goal-loop and /reset-context commands
  await ctx.command.transform((editor) => {
    const addCommand = (name: string, description: string, loop: boolean) =>
      editor.add({
        name,
        description,
        execute: async ({ sessionID, prompt, delivery }) => {
          if (loop && (prompt.text ?? "").trim() === "") {
            await handleBareLoop(sessionID)
            return
          }
          const raw = prompt.text ?? ""
          // Status / clear / invalid are commands, not goals — never send them to the planner.
          const shouldPlan = parseGoalCommand(raw, config.maxConditionChars).type === "set"
          if (nestedHeadless && shouldPlan) {
            emit.notice({
              sessionID,
              kind: "set",
              level: "info",
              title: "goal-loop",
              message: "Nested headless worker: goal arming is disabled; the live terminal owner is the only judge.",
            })
            return
          }
          // One arm() for both command and prompt-hook paths: distil the body, then use that same text as the
          // kickoff and the armed condition. The raw words only survive as a provenance line.
          await arm({
            sessionID,
            raw,
            delivery,
            loop,
            admitted: false,
            dispatch: async (input) => { await controller.command({ ...input }) },
            ...(prompt.files ? { files: prompt.files } : {}),
            ...(prompt.agents ? { agents: prompt.agents } : {}),
            ...(prompt.skills ? { skills: prompt.skills } : {}),
          })
        },
      })
    addCommand("goal", DESCRIPTION, false)
    addCommand("goal-loop", LOOP_DESCRIPTION, true)

    // Same-session context reset. The host still performs a real compaction (so prior messages leave the model
    // request), but the compaction hook below stores an empty checkpoint instead of a native replay window.
    // No new session is created, so the session ID, its files and its history on disk all survive; only the
    // model-visible context is cleared. An optional recap becomes the checkpoint's whole summary, so a fresh
    // continuation has something to work from; the no-argument path stays a true cold start.
    editor.add({
      name: "reset-context",
      description: RESET_DESCRIPTION(),
      execute: async ({ sessionID, prompt }) => {
        const raw = (prompt?.text ?? "").trim()
        let recap = ""
        if (raw) {
          const lines = raw.split("\n").length
          const chars = [...raw].length
          if (lines > RESET_RECAP_MAX_LINES || chars > RESET_RECAP_MAX_CHARS) {
            throw new Error(`/reset-context recap is too long: ${lines} lines / ${chars} chars; limit is ${RESET_RECAP_MAX_LINES} lines / ${RESET_RECAP_MAX_CHARS} chars.`)
          }
          recap = raw
        }
        resetPending.set(sessionID, recap)
        try {
          await session.compact(sessionID)
        } catch (error) {
          resetPending.delete(sessionID)
          throw error
        }
        emit.notice({
          sessionID,
          kind: "compact",
          level: "info",
          title: "goal-loop",
          message: recap
            ? "Context reset. Same session ID; the next turn keeps only your recap as conversation history."
            : "Context reset. Same session ID; the next turn starts with no conversation history.",
        })
      },
    })
  })
}
