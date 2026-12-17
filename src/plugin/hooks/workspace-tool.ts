/**
 * The `workspace` agent tool: inspect and evolve the project's workspace blueprint.
 *
 * Bootstrap is universal, but a game, an app and a website do not share a layout. The
 * blueprint under `.goal-loop/workspace-template/` is the adaptation surface, applied at
 * every startup; this tool is how the agent that works in the project records what the
 * project actually became. It is additive only (missing directories and `.gitkeep`
 * markers), and `status` is read-only so the agent can look before it writes.
 */
import type { Plugin } from "@opencode/plugin"
import { errorSignature } from "../../core/errors/index.ts"
import {
  applyWorkspaceEvolution,
  formatWorkspacePlan,
  formatWorkspaceResult,
  planWorkspaceEvolution,
} from "../../core/foundation/workspace-evolution.ts"
import { auditWorkspace, formatWorkspaceCompleteness } from "../../core/foundation/workspace-completeness.ts"
import type { Logger } from "../../runtime/ports.ts"

export interface WorkspaceToolDeps {
  readonly ctx: Plugin.Context
  readonly log: Logger
  readonly probe: boolean
  /** The calling session's current directory (the project the agent is working in). */
  readonly directoryFor: (sessionID: string) => Promise<string | undefined>
}

const ACTIONS = ["status", "capture", "add"] as const
type Action = (typeof ACTIONS)[number]

function isAction(value: unknown): value is Action {
  return typeof value === "string" && (ACTIONS as readonly string[]).includes(value)
}

export async function registerWorkspaceTool(deps: WorkspaceToolDeps): Promise<void> {
  const { ctx, log, probe, directoryFor } = deps
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "workspace",
      description:
        "Inspect or evolve this project's workspace blueprint (`.goal-loop/workspace-template/`, applied at every startup). " +
        "`status` (default) is read-only: project areas, project-kind signals, what the blueprint misses, and which generated concern buckets are complete. " +
        "`capture` records every missing top-level area; `add` records the project-relative `paths` you name (for example assets/sprites). " +
        "Recording creates the directory now and a `.gitkeep` marker in the blueprint, so a fresh clone gets it back. " +
        "Additive only: it never overwrites, moves or deletes project content.",
      input: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [...ACTIONS],
            description: "status (default, read-only) | capture (record all missing top-level areas) | add (record `paths`)",
          },
          paths: {
            type: "array",
            items: { type: "string" },
            description: "add only: project-relative area paths, e.g. [\"assets/sprites\", \"src/components\"]",
          },
        },
        required: [],
      } as const,
      async execute(input, toolContext) {
        const raw = input as { action?: unknown; paths?: unknown }
        const action = raw.action === undefined ? "status" : raw.action
        if (!isAction(action)) return { content: `workspace: unknown action ${JSON.stringify(action)} (use status, capture or add).` }
        let paths: string[] = []
        if (action === "add") {
          if (!Array.isArray(raw.paths) || raw.paths.length === 0 || raw.paths.some((path) => typeof path !== "string")) {
            return { content: "workspace add needs `paths` as a non-empty array of strings." }
          }
          paths = raw.paths as string[]
        }
        let directory: string
        try {
          directory = (await directoryFor(toolContext.sessionID)) ?? ctx.location.directory
        } catch (error) {
          log.warn("workspace directory read failed; using instance directory", { sessionID: toolContext.sessionID, error: errorSignature(error) })
          directory = ctx.location.directory
        }
        if (action === "status") {
          const plan = formatWorkspacePlan(planWorkspaceEvolution(directory))
          const completeness = formatWorkspaceCompleteness(auditWorkspace(directory))
          return { content: `${plan}\n${completeness}` }
        }
        if (probe) return { content: "workspace: probe mode is read-only; the blueprint was not changed." }
        try {
          return { content: formatWorkspaceResult(applyWorkspaceEvolution(directory, action === "add" ? { explicit: paths } : {})) }
        } catch (error) {
          log.warn("workspace evolution failed", { sessionID: toolContext.sessionID, directory, error: errorSignature(error) })
          return { content: `workspace: could not update the blueprint (${errorSignature(error)}).` }
        }
      },
    })
  })
}
