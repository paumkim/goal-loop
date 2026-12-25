/** The tool `execute.after` hook: failed calls feed the issue log, web results are labeled as data. */
import type { Plugin } from "@opencode/plugin"
import type { Logger } from "../../runtime/ports.ts"
import { errorSignature } from "../../core/errors/index.ts"
import { isArray } from "../../core/foundation/record.ts"
import { WEB_CONTENT_TOOLS, untrustedWebBlock, webSourceLabel } from "./web-content.ts"

export interface ToolExecuteAfterDeps {
  /** Probe mode is read-only verification: it keeps no after hook at all. */
  readonly probe?: boolean
  /** Record a failed tool call in the project issue log; absent skips that half. */
  readonly recordToolError?: (sessionID: string, tool: string, error: unknown) => void | Promise<void>
  readonly log?: Logger
}

/** The slice of a tool result this hook rewrites; the host's `Tool.Result` fits it. */
interface ToolResultLike {
  content?: string | ReadonlyArray<{ readonly type: string; readonly text?: string }>
  output?: unknown
}

/**
 * Rewrite one completed web result in place: hidden markup stripped, the readable text kept, and a
 * provenance header plus a data-not-instructions rule around it. Other tools pass through.
 */
function labelWebToolResult(event: { readonly tool: string; readonly input: unknown; result: ToolResultLike }): void {
  if (!WEB_CONTENT_TOOLS.has(event.tool)) return
  const source = webSourceLabel(event.tool, event.input)
  const label = (text: string): string => untrustedWebBlock(source, text)
  const { content } = event.result
  if (typeof content === "string") event.result = { ...event.result, content: label(content) }
  else if (isArray(content)) {
    event.result = {
      ...event.result,
      content: content.map((part) => (part.type === "text" && typeof part.text === "string" ? { ...part, text: label(part.text) } : part)),
    }
  }
  if (typeof event.result.output === "string") event.result = { ...event.result, output: label(event.result.output) }
}

/**
 * Register the one `execute.after` hook. A failed call becomes one bounded issue entry for the next
 * work-loop wake (never in probe mode), and a completed web result is relabeled as untrusted data
 * so a page can never read as an instruction from the user or a tool.
 */
export async function registerToolExecuteAfter(tool: Plugin.Context["tool"], deps: ToolExecuteAfterDeps): Promise<void> {
  if (deps.probe) return
  await tool.hook("execute.after", async (event) => {
    if (event.status === "error") {
      if (!deps.recordToolError) return
      try {
        await deps.recordToolError(event.sessionID, event.tool, event.error)
      } catch (error) {
        deps.log?.warn("goal tool error record failed", { sessionID: event.sessionID, tool: event.tool, error: errorSignature(error) })
      }
      return
    }
    labelWebToolResult(event)
  })
}
