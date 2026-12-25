/**
 * The filesystem sandbox guard: one `execute.before` hook that refuses a tool call whose paths
 * escape the session's sandbox roots. Registered beside the other host hooks from setup, but as its
 * own module so the policy, the state resolution and this admission check stay one concern.
 *
 * Reads run through the same guard as writes: "work only inside this directory" is about where the
 * model can look, not just where it can change files. A shell command is checked by its explicit
 * absolute path tokens and its workdir; a path built at runtime is out of reach of a static check.
 */
import type { Plugin } from "@opencode/plugin"
import { errorSignature } from "../../core/errors/index.ts"
import {
  effectiveSandbox,
  sandboxDenialMessage,
  sandboxEscape,
  sandboxTargets,
  type SandboxPolicy,
} from "../../core/foundation/sandbox.ts"
import type { Logger } from "../../runtime/ports.ts"

export interface SandboxSessionInfo {
  readonly directory: string
  readonly model?: { readonly providerID: string; readonly id: string } | undefined
  readonly metadata?: unknown
}

export interface SandboxGuardDeps {
  /** Resolved `sandbox` plugin option. */
  readonly policy: SandboxPolicy
  /** The session's own facts: its directory, current model and metadata override. */
  readonly sessionInfo: (sessionID: string) => Promise<SandboxSessionInfo>
  /** Report a denied call (the caller paints the toast); a throwing reporter never unblocks the call. */
  readonly onDenied?: (denial: { readonly sessionID: string; readonly tool: string; readonly target: string; readonly roots: readonly string[] }) => void
  readonly log?: Logger
}

/**
 * Register the guard. Returns the host registration (dispose on plugin cleanup) or undefined when
 * the host exposes no tool hook. Fail closed under an explicit policy: an unreadable session keeps
 * the call blocked. With the default policy a read failure only costs the untrusted-model coupling
 * for that call, so it warns instead of bricking the session.
 */
export async function registerSandboxGuard(
  tool: Plugin.Context["tool"],
  deps: SandboxGuardDeps,
): Promise<{ dispose(): Promise<void> } | undefined> {
  if (!tool || typeof tool.hook !== "function") return undefined
  const registration = await tool.hook("execute.before", async (event) => {
    let info: SandboxSessionInfo
    try {
      info = await deps.sessionInfo(event.sessionID)
    } catch (error) {
      deps.log?.warn("sandbox session read failed", { sessionID: event.sessionID, error: errorSignature(error) })
      if (deps.policy.mode !== "off") throw new Error(`sandbox: session ${event.sessionID} could not be verified; tool call blocked.`)
      return
    }
    const session = { root: info.directory, model: info.model, metadata: info.metadata }
    const state = effectiveSandbox(deps.policy, session)
    if (state.mode === "off") return
    const escape = sandboxEscape(state.roots, sandboxTargets(event.tool, event.input, session.root))
    if (escape === undefined) return
    try {
      deps.onDenied?.({ sessionID: event.sessionID, tool: event.tool, target: escape, roots: state.roots })
    } catch {
      // Reporting is best effort; the denial below is the contract.
    }
    throw new Error(sandboxDenialMessage(event.tool, escape, state.roots))
  })
  return registration
}
