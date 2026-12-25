/**
 * `/sandbox` command surface: reads and writes the per-session override in session metadata.
 * The policy default comes from the plugin option; this command only edits the session record,
 * so the guard, the TUI chip and the command all agree by construction.
 *
 * Usage:
 *   /sandbox                status for this session
 *   /sandbox repo           restrict this session to its project root
 *   /sandbox off            lift the restriction for this session
 *   /sandbox root <path>    restrict to one directory (allowlist mode)
 *   /sandbox clear          drop the override and follow the policy default again
 */
import type { CommandDeps, CommandExecuteArgs } from "./shared.ts"
import { resolveProjectRoot } from "../../core/coordinator/git.ts"
import {
  effectiveSandbox,
  isUntrustedModel,
  resolveSandboxPolicy,
  SANDBOX_METADATA_KEY,
  sandboxChip,
} from "../../core/foundation/sandbox.ts"

const USAGE = "sandbox: `/sandbox` status, `repo`, `off`, `root <path>` or `clear`"

export const SANDBOX_DESCRIPTION = (): string =>
  "Show or change this session's filesystem sandbox: `repo`, `off`, `root <path>`, `clear`."

export async function executeSandboxCommand(args: CommandExecuteArgs, deps: CommandDeps): Promise<void> {
  const { ctx, emit } = deps
  const sessionID = args.sessionID
  const policy = resolveSandboxPolicy(ctx.options?.sandbox, () => {})
  const session = await ctx.session.get({ sessionID })
  const root = resolveProjectRoot(session.location.directory)
  const words = (args.prompt?.text ?? "").trim().split(/\s+/).filter(Boolean)
  const action = words[0]?.toLowerCase() ?? "status"
  const notice = (kind: "status" | "set" | "cleared" | "error", message: string): void =>
    emit.notice({ sessionID, kind, level: kind === "error" ? "warning" : "info", title: "goal-loop sandbox", message })
  // The host metadata is opaque JSON; only our namespaced key changes, every other key is carried.
  const metadata = { ...(session.metadata ?? {}) }
  type MetadataValue = (typeof metadata)[string]
  const save = async (value: MetadataValue | undefined): Promise<void> => {
    if (value === undefined) delete metadata[SANDBOX_METADATA_KEY]
    else metadata[SANDBOX_METADATA_KEY] = value
    await ctx.session.update({ sessionID, metadata })
  }

  if (action === "status") {
    const state = effectiveSandbox(policy, { root, model: session.model, metadata: session.metadata })
    const chip = sandboxChip(state, isUntrustedModel(policy, session.model))
    notice("status", chip ? `${chip.text} (${state.roots.join(", ")})` : "off (no restriction)")
    return
  }
  if (action === "repo" || action === "off") {
    await save({ mode: action })
    notice("set", action === "repo" ? `restricted to ${root}` : "restriction lifted for this session")
    return
  }
  if (action === "root") {
    const path = words.slice(1).join(" ").trim()
    await save({ mode: "allowlist", roots: path ? [path] : [] })
    notice("set", path ? `restricted to ${path}` : `restricted to ${root}`)
    return
  }
  if (action === "clear") {
    await save(undefined)
    notice("cleared", "override cleared; the project default applies")
    return
  }
  notice("error", USAGE)
}
