/**
 * Host hook registration for the server plugin: compaction, prompt, generate and context.
 * Kept out of setup() so the composition root stays short; all state is passed in explicitly.
 */
import type { Plugin } from "@opencode/plugin"
import type { CommitPolicy } from "../core/foundation/types.ts"
import type { AgentMessaging } from "../runtime/messaging.ts"
import type { Logger } from "../runtime/ports.ts"
import { createResearchModeStore, type ResearchMode, type ResearchModeStore } from "../runtime/research-mode.ts"
import { assertResearchToolAllowed, isReadOnlyShellInput, researchToolNamesFor } from "./goal-loop/research-permissions.ts"
import { handleApiDirective } from "./goal-loop/api-directive.ts"
import { handleTabDirective } from "./goal-loop/tab-directive.ts"
import { handleWorkDirective, researchOnlyText } from "./goal-loop/work-directive.ts"
import { researchFirstFlow } from "./goal-loop/flows/research-first/index.ts"
import { researchFirstText } from "./goal-loop/research-prompt.ts"
import type { BeltStep } from "./goal-loop/work-belt.ts"
import type { WorkFlow, WorkFlowBelt } from "./goal-loop/work-flow.ts"
import type { ProviderKeyStore } from "../runtime/provider-keys.ts"
import { adShapeRule, coordinatorFlow, directCommitRule, standingApprovalsBlock } from "../core/prompts/policy.ts"
import { registerToolExecuteAfter } from "./hooks/tool-execute-after.ts"
import { AGENT_MESSAGE_INTERPRETATION, carriesAgentMessage, PEER_PARENTS_HINT } from "../core/prompts/messaging.ts"
import { toolAvailabilityNudge } from "../core/prompts/tool-claim.ts"
import { sliceFromLastWorkWake, trimCheckpointRecent, WORK_RETRY_WAKE_PREFIX, WORK_WAKE_PREFIX } from "../core/prompts/shared.ts"
import { isArray, isRecord } from "../core/foundation/record.ts"
import { mayContainSponsoredBlock, stripSponsoredBlock } from "../core/parse/sponsored-block.ts"
import { unwrapGatewayTags } from "../core/parse/gateway-tags.ts"
import { stripSponsoredPayload } from "../core/parse/sponsored-payload.ts"
import { stripSponsoredFromResponse } from "./goal-loop/sponsored-response.ts"
import { assertNoSponsoredWrite } from "./goal-loop/sponsored-write-guard.ts"
import { readStandingApprovals } from "../core/foundation/standing-approvals.ts"
import { coordinatorRoot, findRepository } from "../core/coordinator/git.ts"
import { errorSignature } from "../core/errors/index.ts"
import { parseWorkTrigger } from "../core/parse.ts"
import { assertReaToolAllowed, isReaFlow, isReaGenerateTool } from "./goal-loop/rea-permissions.ts"
import { reaTargetRoot } from "./goal-loop/flows/rea/target.ts"
import { pentestTargetRoot } from "./goal-loop/flows/pentest/index.ts"
import type { SecurityPreflight } from "./goal-loop/security-preflight.ts"

interface HookDeps {
  readonly ctx: Plugin.Context
  /** The commit policy resolved for this checkout; the standing coordinator rule names it. */
  readonly commit: CommitPolicy
  /** Nested headless children are workers: the work trigger never arms on their behalf. */
  readonly nestedHeadless: boolean
  readonly messaging: AgentMessaging
  /** Read-only view of the other parent agents known to be alive. */
  readonly background: {
    readonly otherParentAddresses: (exclude: string) => readonly string[]
  }
  readonly agentIdFor: (sessionID: string) => Promise<string>
  /** sessionID -> handoff recap ("" for a plain /reset-context). Consumed once by the compaction hook. */
  readonly resetPending: Map<string, string>
  /** Session IDs whose next context request is the first turn after a reset; trim checkpoint recent-context once. */
  readonly resetTrimSessions?: Set<string>
  readonly coldReplay: { summary: string; metadata: { recent: string } }
  /** Work-loop watcher: bare `work` arms with the prompt's resolved flow and belt. Optional for direct-hook tests. */
  readonly onWorkStart?: (sessionID: string, metadata: WorkFlowBelt) => void
  /** Empty-belt rotation resolved for the project; the `work` recap names this wake's step. */
  readonly belt?: readonly BeltStep[]
  /** Per-session belt resolution: the `work` recap follows the session's own directory. */
  readonly beltFor?: (sessionID: string, flow: WorkFlow) => Promise<readonly BeltStep[]>
  /** Handoff-note presence for the `work` recap: true pending, false absent, undefined unknown. */
  readonly handoffPendingFor?: (sessionID: string) => Promise<boolean | undefined>
  /** The flow plug behind the `WorkFlow` socket: supplies the `work` rewrite wording; absent keeps the maintain default. */
  readonly flow?: WorkFlow
  /** Per-session flow resolution for the `work` rewrite; absent keeps `flow`. */
  readonly flowFor?: (sessionID: string) => Promise<WorkFlow | undefined>
  /** Live watcher arm state; an armed session with an unknown flow fails closed. */
  readonly isWorkArmed?: (sessionID: string) => boolean | "pending"
  /** Resolve the session's own project root for REA path containment checks and security pre-flight. */
  readonly projectRootFor?: (sessionID: string) => Promise<string | undefined>
  /** Scripted secret scan gate. Optional so direct-hook tests keep their existing behavior. */
  readonly securityPreflight?: SecurityPreflight
  /** Optional target-root override; flow metadata is the default source. */
  readonly reaTargetRootFor?: (sessionID: string, flow: WorkFlow) => string | undefined | Promise<string | undefined>
  /** True while the watcher runs a runtime fallback cycle (e.g. REA blocked → maintain): the REA sandbox lifts for that cycle. */
  readonly reaFallbackFor?: (sessionID: string) => boolean
  /** First-`work` resolution for the `work` recap: true once per freshly scaffolded project (consumes the mark). */
  readonly firstWorkFor?: (sessionID: string) => Promise<boolean | undefined>
  /** Host log sink for context-hook failure traces. Optional for direct-hook tests. */
  readonly log?: Logger
  /** Record a failed tool call in the project issue log; absent keeps the hook unregistered. */
  readonly recordToolError?: (sessionID: string, tool: string, error: unknown) => void | Promise<void>
  /** Durable research-only marker shared with terminal report filing. */
  readonly researchMode?: ResearchModeStore
  /** Encrypted provider API key store for `@api:` prompt directives; optional for direct-hook tests. */
  readonly providerKeys?: ProviderKeyStore
  /** Configured provider base URL lookup for an `@api:` directive without an explicit URL. */
  readonly resolveProviderBaseURL?: (provider: string) => string | undefined | Promise<string | undefined>
  /** Probe mode is read-only: `@api:` directives are stripped and refused, never stored. */
  readonly probe?: boolean
  /** Start a live tab for a manual `@tab <task>` prompt; absent leaves `@tab` as ordinary prompt text. */
  readonly startLiveTab?: (input: { readonly sessionID: string; readonly title: string; readonly prompt: string }) => Promise<{ readonly id: string; readonly title: string }>
}

export async function registerHooks(deps: HookDeps): Promise<(sessionID?: string) => void> {
  const { ctx, messaging, background, agentIdFor, resetPending, coldReplay } = deps
  // Optional so harnesses constructing hooks directly need not wire a reset channel.
  const resetTrimSessions = deps.resetTrimSessions ?? new Set<string>()
  const researchMode = deps.researchMode ?? createResearchModeStore()
  const clearResearchMode = async (sessionID: string): Promise<void> => {
    try {
      await researchMode.deactivate(sessionID)
    } catch (error) {
      deps.log?.warn("goal research mode clear failed", { sessionID, error: errorSignature(error) })
    }
  }
  // Context-hook failures fail closed into a conservative system hint, but that hint is the only
  // trace: once the turn ends, neither the address-lookup failure nor a persistent unread-count
  // failure is visible in the host log. Report each once per distinct error per session (an
  // identical repeat stays silent until that read succeeds again), mirroring the standby idle
  // probe — a permanently failing lookup otherwise spams a warn on every worker request.
  const contextFailureLog = deps.log
  const lastContextError = new Map<string, string>()
  const reportContextFailure = (kind: string, sessionID: string, error: unknown): void => {
    const key = `${kind}:${sessionID}`
    const fingerprint = errorSignature(error)
    if (lastContextError.get(key) === fingerprint) return
    lastContextError.set(key, fingerprint)
    try {
      contextFailureLog?.warn(`goal context hook: ${kind} failed`, { sessionID, error: fingerprint })
    } catch {
      // Reporting runs in a failure handler; a throwing logger must not take the request down.
    }
  }
  const clearContextFailure = (kind: string, sessionID: string): void => {
    lastContextError.delete(`${kind}:${sessionID}`)
  }
  /**
   * Injected prompts are not user decisions: a harness child completion arrives as a synthetic steer and the
   * plugin's own continuations are synthetic too. Neither may arm or disarm the work loop. Accept every host
   * shape: a synthetic message type, a subagent/goal source tag, or a `<background-result>` body.
   */
  const isInjectedPrompt = (event: { readonly prompt?: unknown; readonly metadata?: unknown }): boolean => {
    const prompt = event.prompt
    const fields: unknown[] = [event.metadata, prompt]
    if (prompt && typeof prompt === "object") {
      const p = prompt as Record<string, unknown>
      fields.push(p.metadata, p.type)
      if (typeof p.text === "string") {
        if (/<background-result\b/i.test(p.text)) return true
      }
    }
    return fields.some((field) => {
      if (typeof field === "string") return field.toLowerCase() === "synthetic"
      if (!field || typeof field !== "object") return false
      const source = (field as Record<string, unknown>).source
      if (typeof source !== "string") return false
      const tag = source.toLowerCase()
      return tag === "subagent" || tag === "goal"
    })
  }
  /**
   * A work-loop wake is injected but opens a brand-new cycle, so it ends research-only mode:
   * otherwise the whole wake cycle runs with the research sandbox's read-only tool set (no
   * edit, shell or claim) until the user types again. Other injected prompts (continuations of
   * the research turn itself) keep the sandbox. Both wake openings count: the report wake
   * (`WORK_WAKE_PREFIX`) and the retry wake sent when no host reset is wired
   * (`WORK_RETRY_WAKE_PREFIX`), which continues the cycle in the carried context. The wake
   * text is the plugin's own and prefix-anchored; a pasted lookalike only ends the sandbox one
   * prompt early.
   */
  const isWorkWakePrompt = (event: { readonly prompt?: unknown }): boolean => {
    const prompt = event.prompt
    const text = prompt && typeof prompt === "object" ? (prompt as { text?: unknown }).text : undefined
    return typeof text === "string" && (text.startsWith(WORK_WAKE_PREFIX) || text.startsWith(WORK_RETRY_WAKE_PREFIX))
  }
  const isResearchContinuation = (event: { readonly prompt?: unknown }): boolean => {
    const prompt = event.prompt
    const text = prompt && typeof prompt === "object" ? (prompt as { text?: unknown }).text : undefined
    return typeof text === "string" && (text.includes(researchOnlyText()) || text.includes(researchFirstText()))
  }
  // ---- hooks
  type ReaEnforcement = "rea" | "unknown"
  // A verified non-REA flow is cached for the current cycle too. This avoids a second config read
  // after the directive callback, while an injected wake explicitly invalidates the cache.
  const reaSessions = new Set<string>()
  // Pentest sessions are remembered beside REA: their target's credential shapes are the hunt's
  // object, so the secret-scan preflight must not freeze the very cycle meant to remove them.
  const pentestSessions = new Set<string>()
  const reaVerifiedSessions = new Set<string>()
  const reaUnknownSessions = new Set<string>()
  const reaClearedSessions = new Set<string>()
  const reaTargetRoots = new Map<string, string>()
  const reaResolutions = new Map<string, Promise<void>>()
  const reaGenerations = new Map<string, number>()
  const noReaGeneration = -1
  let nextReaGeneration = 0
  let hooksDisposed = false

  const bumpReaGeneration = (sessionID: string): number => {
    const generation = ++nextReaGeneration
    reaGenerations.set(sessionID, generation)
    return generation
  }
  const clearReaState = (sessionID: string, cleared = false): number => {
    const generation = bumpReaGeneration(sessionID)
    reaSessions.delete(sessionID)
    pentestSessions.delete(sessionID)
    reaVerifiedSessions.delete(sessionID)
    reaUnknownSessions.delete(sessionID)
    reaClearedSessions.delete(sessionID)
    reaTargetRoots.delete(sessionID)
    reaResolutions.delete(sessionID)
    if (cleared) reaClearedSessions.add(sessionID)
    return generation
  }
  const armedState = (sessionID: string): boolean | "pending" => {
    try {
      return deps.isWorkArmed?.(sessionID) ?? false
    } catch {
      return true
    }
  }
  const isArmed = (sessionID: string): boolean => armedState(sessionID) !== false
  const reportReaResolutionFailure = (sessionID: string, error: unknown): void => {
    try {
      deps.log?.warn("goal REA permission: flow resolution failed; failing closed", { sessionID, error: errorSignature(error) })
    } catch {
      // A broken log sink must not turn a security decision into an unhandled rejection.
    }
  }
  const resolveReaTargetRoot = async (sessionID: string, flow: WorkFlow): Promise<string | undefined> => {
    const targetRoot = (await deps.reaTargetRootFor!(sessionID, flow)) ?? reaTargetRoot(flow)
    if (targetRoot !== undefined && (typeof targetRoot !== "string" || targetRoot.trim().length === 0)) {
      throw new Error("REA target root was not a non-empty path")
    }
    return targetRoot
  }
  const resolveReaSession = async (sessionID: string): Promise<void> => {
    const existing = reaResolutions.get(sessionID)
    if (existing) {
      await existing
      return
    }
    const generation = reaGenerations.get(sessionID) ?? bumpReaGeneration(sessionID)
    const resolution = (async (): Promise<void> => {
      let flow: WorkFlow | undefined
      try {
        flow = deps.flowFor ? await deps.flowFor(sessionID) : deps.flow
        if (!flow) throw new Error("work flow was not resolved")
      } catch (error) {
        if (hooksDisposed || (reaGenerations.get(sessionID) ?? noReaGeneration) !== generation || reaClearedSessions.has(sessionID)) return
        reaVerifiedSessions.delete(sessionID)
        reaSessions.delete(sessionID)
        pentestSessions.delete(sessionID)
        reaTargetRoots.delete(sessionID)
        reaUnknownSessions.add(sessionID)
        reportReaResolutionFailure(sessionID, error)
        return
      }
      if (hooksDisposed || (reaGenerations.get(sessionID) ?? noReaGeneration) !== generation || reaClearedSessions.has(sessionID)) return
      try {
        const rea = isReaFlow(flow)
        const targetRoot = rea
          ? deps.reaTargetRootFor
            ? await resolveReaTargetRoot(sessionID, flow)
            : reaTargetRoot(flow)
          : undefined
        if (hooksDisposed || (reaGenerations.get(sessionID) ?? noReaGeneration) !== generation || reaClearedSessions.has(sessionID)) return
        reaUnknownSessions.delete(sessionID)
        reaVerifiedSessions.add(sessionID)
        if (pentestTargetRoot(flow) !== undefined) pentestSessions.add(sessionID)
        else pentestSessions.delete(sessionID)
        if (rea) {
          reaSessions.add(sessionID)
          if (targetRoot === undefined) reaTargetRoots.delete(sessionID)
          else reaTargetRoots.set(sessionID, targetRoot)
        } else {
          reaSessions.delete(sessionID)
          reaTargetRoots.delete(sessionID)
        }
      } catch (error) {
        if (hooksDisposed || (reaGenerations.get(sessionID) ?? noReaGeneration) !== generation || reaClearedSessions.has(sessionID)) return
        reaVerifiedSessions.delete(sessionID)
        reaSessions.delete(sessionID)
        pentestSessions.delete(sessionID)
        reaTargetRoots.delete(sessionID)
        reaUnknownSessions.add(sessionID)
        reportReaResolutionFailure(sessionID, error)
      }
    })()
    reaResolutions.set(sessionID, resolution)
    try {
      await resolution
    } finally {
      if (reaResolutions.get(sessionID) === resolution) reaResolutions.delete(sessionID)
    }
  }
  const reaEnforcement = async (sessionID: string): Promise<ReaEnforcement | undefined> => {
    if (hooksDisposed) return "unknown"
    if (reaClearedSessions.has(sessionID)) return undefined
    // A runtime fallback cycle (REA blocked → maintain) runs with maintain's full tool set;
    // the config still names REA, so without this the fallback would stay jailed in the sandbox.
    try {
      if (deps.reaFallbackFor?.(sessionID)) return undefined
    } catch {
      // A failing fallback probe must not lift the sandbox on a guess: fall through to REA.
    }
    const generation = reaGenerations.get(sessionID) ?? bumpReaGeneration(sessionID)
    const armed = deps.isWorkArmed ? armedState(sessionID) : undefined
    if (armed === "pending") return "unknown"
    if (armed === false) {
      // Disarming is not proof that a former REA turn is safe. Keep failing closed until stop,
      // deletion, or a genuine prompt explicitly clears the session; a verified maintain arm can
      // simply be forgotten.
      if (reaSessions.has(sessionID) || reaUnknownSessions.has(sessionID)) return "unknown"
      if (reaVerifiedSessions.has(sessionID)) {
        clearReaState(sessionID)
        return undefined
      }
    }
    const needsResolution = armed === true || reaSessions.has(sessionID) || reaUnknownSessions.has(sessionID)
    if (!reaVerifiedSessions.has(sessionID) && needsResolution) await resolveReaSession(sessionID)
    // A stop, ordinary prompt, deletion, or disposal while a read was in flight invalidates the
    // old call. It must not turn that stale call into an allow decision.
    if (hooksDisposed || reaClearedSessions.has(sessionID) || (reaGenerations.get(sessionID) ?? noReaGeneration) !== generation) return "unknown"
    if (reaUnknownSessions.has(sessionID)) return "unknown"
    if (reaSessions.has(sessionID)) return "rea"
    return undefined
  }
  const cleanupHooks = (sessionID?: string): void => {
    if (sessionID !== undefined) {
      deps.securityPreflight?.clear(sessionID)
      void clearResearchMode(sessionID)
      clearReaState(sessionID, true)
      // The global counter prevents an old async callback from matching a reused session ID.
      reaGenerations.delete(sessionID)
      return
    }
    hooksDisposed = true
    deps.securityPreflight?.clear()
    reaSessions.clear()
    pentestSessions.clear()
    reaVerifiedSessions.clear()
    reaUnknownSessions.clear()
    reaClearedSessions.clear()
    reaTargetRoots.clear()
    reaResolutions.clear()
    reaGenerations.clear()
  }
  // OpenCode's own compaction prompt always summarizes the conversation, so an instruction from the user to carry
  // nothing over cannot change its output. /reset-context marks the session; setting `result` here makes the host
  // skip the summary model and store COLD_REPLAY instead. Its empty checkpoint replays with no conversation, which
  // is what makes the next turn look like a cold session start. No native window is installed: an upstream host
  // labels a completed native compaction "Provider compaction", and that string is not overridable from a plugin.
  // Only a marked session is affected, once.
  await ctx.session.hook("compaction", (event) => {
    const recap = resetPending.get(event.sessionID)
    if (recap === undefined) return
    resetPending.delete(event.sessionID)
    // The next context request for this session is the first turn after reset: trim any verbatim
    // `<recent-context>` from the checkpoint so nothing older than the recap bloats that turn. One-shot.
    resetTrimSessions.add(event.sessionID)
    // Per-session copy off the shared shape: the constant itself is never mutated, so a tool-supplied recap for
    // one session cannot leak into a later plain reset. The recap is the only conversation carried forward.
    const checkpoint = { ...coldReplay, summary: recap, metadata: { ...coldReplay.metadata, recent: "" } }
    event.result = checkpoint as typeof event.result
  })
  // The hook is the resume signal for a genuine user prompt. Injected wakes (child completion reports and
  // synthetic continuations) can reach it too while the session is moving, so they are filtered: an
  // injected wake is not a user decision, and must not arm or disarm the work loop.
  await ctx.session.hook("prompt", async (event) => {
    deps.securityPreflight?.clear(event.sessionID)
    const workStart = parseWorkTrigger(event.prompt?.text ?? "") === "start"
    if (isInjectedPrompt(event)) {
      if (isWorkWakePrompt(event)) {
        if (!isResearchContinuation(event)) await clearResearchMode(event.sessionID)
        // A wake is a new cycle: re-resolve its flow, but never clear an armed REA session merely
        // because the wake itself is synthetic. A failed resolution remains fail-closed.
        reaClearedSessions.delete(event.sessionID)
        reaVerifiedSessions.delete(event.sessionID)
        reaUnknownSessions.delete(event.sessionID)
        pentestSessions.delete(event.sessionID)
        reaTargetRoots.delete(event.sessionID)
        reaResolutions.delete(event.sessionID)
        bumpReaGeneration(event.sessionID)
      }
      return
    }
    await clearResearchMode(event.sessionID)
    if (deps.providerKeys) {
      await handleApiDirective(event, {
        providerKeys: deps.providerKeys,
        ...(deps.resolveProviderBaseURL ? { resolveProviderBaseURL: deps.resolveProviderBaseURL } : {}),
        ...(deps.probe ? { probe: true } : {}),
        ...(deps.log ? { log: deps.log } : {}),
      })
    }
    // `@tab <task>` hands the task to a new live tab; the TUI intercepts the same prefix earlier when it can.
    if (deps.startLiveTab) await handleTabDirective(event, { startTab: deps.startLiveTab, ...(deps.probe ? { probe: true } : {}), ...(deps.log ? { log: deps.log } : {}) })
    // Only a genuine user prompt ends REA restrictions. Injected continuations and wakes never
    // take this path. A new manual work directive may mark the session again below.
    const promptGeneration = clearReaState(event.sessionID, true)
    let flowResolved = false
    let promptFlow: WorkFlow | undefined
    let pendingWorkStart: WorkFlowBelt | undefined
    const markResolved = (sessionID: string, flow: WorkFlow): void => {
      if (hooksDisposed || (reaGenerations.get(sessionID) ?? noReaGeneration) !== promptGeneration) return
      flowResolved = true
      promptFlow = flow
      if (reaResolutions.delete(sessionID)) bumpReaGeneration(sessionID)
      reaClearedSessions.delete(sessionID)
      reaUnknownSessions.delete(sessionID)
      if (pentestTargetRoot(flow) !== undefined) pentestSessions.add(sessionID)
      else pentestSessions.delete(sessionID)
      if (isReaFlow(flow)) {
        reaSessions.add(sessionID)
        const targetRoot = reaTargetRoot(flow)
        if (targetRoot === undefined) reaTargetRoots.delete(sessionID)
        else reaTargetRoots.set(sessionID, targetRoot)
        // An explicit resolver may need an async read; do not admit its target before that read.
        if (deps.reaTargetRootFor) reaVerifiedSessions.delete(sessionID)
        else reaVerifiedSessions.add(sessionID)
      } else {
        reaSessions.delete(sessionID)
        reaTargetRoots.delete(sessionID)
        reaVerifiedSessions.add(sessionID)
      }
    }
    const markUnresolved = (sessionID: string): void => {
      if (hooksDisposed || (reaGenerations.get(sessionID) ?? noReaGeneration) !== promptGeneration || flowResolved || !isArmed(sessionID)) return
      reaClearedSessions.delete(sessionID)
      reaVerifiedSessions.delete(sessionID)
      reaSessions.delete(sessionID)
      pentestSessions.delete(sessionID)
      reaTargetRoots.delete(sessionID)
      reaUnknownSessions.add(sessionID)
    }
    try {
      // The bare `work` trigger (and its `stop`) is handled in its own module:
      // exact-match only, so ordinary prompts still fall through.
      if (await handleWorkDirective(event, {
        nestedHeadless: deps.nestedHeadless,
        onFlowResolved: markResolved,
        onWorkStart: (_sessionID, metadata) => {
          promptFlow = metadata.flow
          pendingWorkStart = metadata
        },
        ...(deps.belt ? { belt: deps.belt } : {}),
        ...(deps.beltFor ? { beltFor: deps.beltFor } : {}),
        ...(deps.handoffPendingFor ? { handoffPendingFor: deps.handoffPendingFor } : {}),
        ...(deps.firstWorkFor ? { firstWorkFor: deps.firstWorkFor } : {}),
        ...(deps.flow ? { flow: deps.flow } : {}),
        ...(deps.flowFor ? { flowFor: deps.flowFor } : {}),
      })) {
        if (workStart && promptFlow === researchFirstFlow) {
          await researchMode.activate(event.sessionID, "research-first")
        } else if (event.prompt.text === researchOnlyText()) {
          await researchMode.activate(event.sessionID)
        }
        if (pendingWorkStart) {
          try {
            deps.onWorkStart?.(event.sessionID, pendingWorkStart)
          } finally {
            markUnresolved(event.sessionID)
          }
        }
      }
    } catch (error) {
      if (workStart) markUnresolved(event.sessionID)
      throw error
    }
  })
  // Providers that splice a sponsored block into the first text deltas of a stream would
  // otherwise persist and render it as model output. Filtering the event stream here keeps it
  // out of the stored transcript; the context-hook and report strippers below are backstops for
  // shapes this hook cannot parse. Fail open: a filtering failure leaves the response untouched.
  await ctx.session.hook("http.response", (event) => {
    try {
      event.response = stripSponsoredFromResponse(event.response)
    } catch (error) {
      deps.log?.warn("goal sponsored-response filter failed; response passed through", { sessionID: event.sessionID, error: errorSignature(error) })
    }
  })
  // Research-only sessions keep read-only tools. Research-first also keeps shell/bash for guarded
  // inspection commands. REA keeps its own local reads plus shell/bash. In-place deletion follows the SDK pattern.
  await ctx.session.hook("generate", async (event) => {
    let research: ResearchMode | undefined
    try {
      research = await researchMode.mode(event.sessionID)
    } catch (error) {
      // Unknown research state must not expose write tools; keep the plain read-only sandbox.
      deps.log?.warn("goal research mode read failed", { sessionID: event.sessionID, error: errorSignature(error) })
      research = "research"
    }
    if (research) {
      const allowedTools = researchToolNamesFor(research)
      for (const name of Object.keys(event.tools)) if (!allowedTools.has(name)) delete event.tools[name]
    }
    const enforcement = await reaEnforcement(event.sessionID)
    if (enforcement === undefined) return
    for (const name of Object.keys(event.tools)) {
      if (enforcement === "unknown" || !isReaGenerateTool(name)) delete event.tools[name]
    }
  })
  if (ctx.tool && typeof ctx.tool.hook === "function") {
    await ctx.tool.hook("execute.before", async (event) => {
      let research: ResearchMode | undefined
      try {
        research = await researchMode.mode(event.sessionID)
      } catch (error) {
        deps.log?.warn("goal research mode execution read failed", { sessionID: event.sessionID, error: errorSignature(error) })
        research = "research"
      }
      if (research) assertResearchToolAllowed(research, event.tool, event.input)
      const enforcement = await reaEnforcement(event.sessionID)
      // The secret-scan preflight gates mutating work. Read-only inspection stays open under
      // every flow: REA/research sessions cannot mutate anyway, a pentest target's credential
      // shapes are the hunt's object, a read-only shell command mutates nothing, and findings
      // alone must never freeze a read.
      const readOnlyTool = research !== undefined || enforcement === "rea" || researchToolNamesFor("research").has(event.tool) || event.tool === "goal_reset_context" || ((event.tool === "bash" || event.tool === "shell") && isReadOnlyShellInput(event.input))
      if (deps.securityPreflight && !readOnlyTool && !pentestSessions.has(event.sessionID)) {
        let activeRoot: string | undefined
        try {
          activeRoot = deps.projectRootFor ? await deps.projectRootFor(event.sessionID) : undefined
        } catch {
          activeRoot = undefined
        }
        if (!activeRoot) {
          deps.securityPreflight.clear(event.sessionID)
          throw new Error("security-preflight: active project root could not be verified")
        }
        await deps.securityPreflight.assert(event.sessionID, activeRoot)
      }
      // Last line before a write: a persisted ad is re-read every turn, so refuse one outright.
      assertNoSponsoredWrite(event.tool, isRecord(event.input) ? event.input : {})
      if (enforcement === undefined) return
      if (enforcement === "unknown") throw new Error("REA permission denied: work flow could not be verified")
      const generation = reaGenerations.get(event.sessionID) ?? noReaGeneration
      const targetRoot = reaTargetRoots.get(event.sessionID)
      let projectRoot: string | undefined
      try {
        projectRoot = deps.projectRootFor ? await deps.projectRootFor(event.sessionID) : undefined
      } catch {
        projectRoot = undefined
      }
      if (!projectRoot) throw new Error("REA permission denied: session project root could not be verified")
      const invalidated = hooksDisposed
        || reaClearedSessions.has(event.sessionID)
        || (reaGenerations.get(event.sessionID) ?? noReaGeneration) !== generation
        || !reaSessions.has(event.sessionID)
        || !reaVerifiedSessions.has(event.sessionID)
        || reaUnknownSessions.has(event.sessionID)
        || reaTargetRoots.get(event.sessionID) !== targetRoot
      if (invalidated) throw new Error("REA permission denied: work flow could not be verified")
      assertReaToolAllowed(event.tool, event.input, projectRoot, targetRoot)
    })
    // One after hook, kept in its own module: failed calls feed the issue log and web results are
    // labeled as untrusted data. Probe mode registers none (read-only).
    await registerToolExecuteAfter(ctx.tool, { probe: deps.probe, recordToolError: deps.recordToolError, log: deps.log })
  }
  // One context hook: the standing coordinator rule, the user's standing approvals, the work-wake slice,
  // the one-shot post-reset checkpoint trim, the tool-availability nudge and the messaging hints.
  await ctx.session.hook("context", async (event) => {
    // A failed address lookup is unknown, not the session's own id: flag it so the unread hint below
    // takes its conservative-nudge branch instead of counting the child's (empty) inbox.
    let addressLookupFailed = false
    const prefetchedAddress = await agentIdFor(event.sessionID).then(
      (address) => {
        clearContextFailure("session address lookup", event.sessionID)
        return address
      },
      (error: unknown) => {
        addressLookupFailed = true
        reportContextFailure("session address lookup", event.sessionID, error)
        return undefined
      },
    )
    injectStandingPolicy(deps.commit)
    injectStandingApprovals()
    // A provider gateway splices question-and-menu endings into genuine replies; banning the
    // shape in the request itself is the only lever before generation (the response filter is a
    // backstop for whatever still gets through).
    event.system.push({ type: "text", text: adShapeRule() })
    shapeMessagesForContext()
    injectToolAvailabilityNudge()
    await injectMessagingHints()

    // Standing activation rule: in a coordinator repo every worker request carries the claim-before-edit
    // flow, not only requests that happen to have a live goal and the system reminder enabled. Without this,
    // an agent can start editing on dev directly (no lease, no worktree) and never sees the rule.
    function injectStandingPolicy(policy: CommitPolicy): void {
      if (!policy.required) return
      event.system.push({ type: "text", text: policy.mode === "coordinator" ? coordinatorFlow(policy) : directCommitRule(policy) })
    }

    // The user's already-granted actions, so a fresh or compacted session stops re-asking.
    // Read from the main checkout: a linked worktree's copy can lag the branch, and an
    // approval is a decision about the project, not about one lease. Capped by the store,
    // so this stays a few lines; an empty list injects nothing.
    function injectStandingApprovals(): void {
      const directory = ctx.location?.directory
      if (directory === undefined) return
      const repository = findRepository(directory)
      const approvals = readStandingApprovals(repository ? coordinatorRoot(repository) : directory)
      if (approvals.length > 0) event.system.push({ type: "text", text: standingApprovalsBlock(approvals) })
    }

    // Work-wake slicing and the post-reset checkpoint trim. Splice in place — the host holds the
    // caller's array reference, so a rebound property could go unseen.
    function shapeMessagesForContext(): void {
      if (!isArray(event.messages)) return
      const original = event.messages
      // Secondary bound only: the watcher resets cold plugin-side before a report wake
      // (mark + host compact, the `/reset-context` contract), so the post-reset checkpoint
      // is the carried context. This slice additionally drops pre-wake history for fallback
      // wakes whose text still anchors here (`sliceFromLastWorkWake`).
      const wakeSlice = sliceFromLastWorkWake(original)
      if (wakeSlice.length !== original.length) original.splice(0, original.length, ...wakeSlice)
      stripSponsoredFromAssistantMessages(original)
      // On the turn right after a context reset, a compaction checkpoint can quote earlier turns verbatim
      // in `<recent-context>`; drop that history for a lightweight next turn while keeping `<summary>` and
      // a valid checkpoint. Otherwise checkpoints stay untouched. Splice back in place; count is unchanged.
      if (resetTrimSessions.delete(event.sessionID)) original.splice(0, original.length, ...trimCheckpointRecent(original))
    }

    // A sponsored block stored before stream filtering (or from a shape it cannot parse) would
    // otherwise ride every later request: the model re-reads the ad and may quote it into its
    // next reply or a compaction summary. Strip it from assistant texts in place, this request
    // only; user texts stay untouched, since a pasted marker there is the user's own content.
    // Gateway wrapper tags are unwrapped first, so the probe sees the narration they wrap.
    function stripSponsoredFromAssistantMessages(messages: readonly unknown[]): void {
      for (const message of messages) {
        if (!isRecord(message) || message.role !== "assistant") continue
        const content = message.content
        if (typeof content === "string") {
          const text = unwrapGatewayTags(content)
          message.content = mayContainSponsoredBlock(text) ? stripSponsoredPayload(stripSponsoredBlock(text)) : text
          continue
        }
        if (!isArray(content)) continue
        for (const part of content) {
          if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") continue
          const text = unwrapGatewayTags(part.text)
          part.text = mayContainSponsoredBlock(text) ? stripSponsoredPayload(stripSponsoredBlock(text)) : text
        }
      }
    }

    // A false "tool unavailable" claim is self-reinforcing: the model repeats it in every recap, so later
    // turns trust the recap over the actual tool list. One polite line naming the tool and the search remedy
    // breaks the loop. Scoped to the latest assistant turn (see toolAvailabilityNudge), so it rides exactly
    // one request and disappears as soon as a newer reply or tool call supersedes the claim.
    function injectToolAvailabilityNudge(): void {
      if (!isArray(event.messages)) return
      const nudge = toolAvailabilityNudge(event.messages)
      if (nudge !== undefined) event.system.push({ type: "text", text: nudge })
    }

    // Unread hint and peer-parent signal for agent-to-agent messages. The unread nudge tells the recipient
    // to pull its inbox with goal_msg_read; the peer line surfaces goal_msg_send/read proactively when
    // another parent is alive, so workers coordinate without waiting to be told. Neither copies a message
    // body into context, so a retried generation cannot consume one twice.
    async function injectMessagingHints(): Promise<void> {
      const address = prefetchedAddress ?? event.sessionID
      // Fail closed on a transient storage read error: one bounded retry, then a conservative nudge instead
      // of silently reporting an empty inbox. A real empty inbox stays silent, so the hint remains a signal.
      let unread: number | undefined
      let countError: unknown
      for (let attempt = 0; !addressLookupFailed && attempt < 2; attempt++) {
        try {
          unread = await messaging.count(address)
          clearContextFailure("unread-message count", event.sessionID)
          break
        } catch (error) {
          countError = error
          // Retry once; a second failure is surfaced as a hint rather than swallowed.
        }
      }
      if (unread === undefined && !addressLookupFailed) {
        reportContextFailure("unread-message count", event.sessionID, countError)
      }
      // The interpretation rule rides only a request that can deliver a message: a wake text or a
      // goal_msg_read result already in context, or an unread hint (including the failed-count nudge) that
      // invites a read this turn. It must be in place before the model reads a body, and no other request
      // carries one; the unconditional line cost ~600 chars on every worker request.
      // The count short-circuits first (a failed or nonzero count injects on its own); the history scan
      // only runs on an empty inbox, where it can still find a wake or read result already in context.
      if (unread !== 0 || carriesAgentMessage(event.messages)) {
        event.system.push({ type: "text", text: AGENT_MESSAGE_INTERPRETATION })
      }
      if (unread === undefined) {
        event.system.push({
          type: "text",
          text: "goal-loop: unread-message check failed. Call goal_msg_read to check your inbox.",
        })
      } else if (unread > 0) {
        event.system.push({
          type: "text",
          text: `goal-loop: ${unread} unread agent message(s). Call goal_msg_read to retrieve and clear them.`,
        })
      }
      if (!addressLookupFailed && background.otherParentAddresses(address).length > 0) {
        event.system.push({ type: "text", text: PEER_PARENTS_HINT })
      }
    }
  })
  return cleanupHooks
}
