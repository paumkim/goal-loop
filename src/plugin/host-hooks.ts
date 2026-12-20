/**
 * Host hook registration for the server plugin: compaction, prompt, generate and context.
 * Kept out of setup() so the composition root stays short; all state is passed in explicitly.
 */
import type { Plugin } from "@opencode/plugin"
import type { CommitPolicy } from "../core/foundation/types.ts"
import type { AgentMessaging } from "../runtime/messaging.ts"
import type { Logger } from "../runtime/ports.ts"
import { handleWorkDirective, researchOnlyText } from "./goal-loop/work-directive.ts"
import type { BeltStep } from "./goal-loop/work-belt.ts"
import type { WorkFlow } from "./goal-loop/work-flow.ts"
import { coordinatorFlow, directCommitRule, standingApprovalsBlock } from "../core/prompts/policy.ts"
import { AGENT_MESSAGE_INTERPRETATION, carriesAgentMessage, PEER_PARENTS_HINT } from "../core/prompts/messaging.ts"
import { toolAvailabilityNudge } from "../core/prompts/tool-claim.ts"
import { sliceFromLastWorkWake, trimCheckpointRecent, WORK_RETRY_WAKE_PREFIX, WORK_WAKE_PREFIX } from "../core/prompts/shared.ts"
import { isArray } from "../core/foundation/record.ts"
import { readStandingApprovals } from "../core/foundation/standing-approvals.ts"
import { coordinatorRoot, findRepository } from "../core/coordinator/git.ts"
import { errorSignature } from "../core/errors/index.ts"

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
  /** Work-loop watcher: bare `work` arms the idle watcher for the session. Optional for direct-hook tests. */
  readonly onWorkStart?: (sessionID: string) => void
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
  /** First-`work` resolution for the `work` recap: true once per freshly scaffolded project (consumes the mark). */
  readonly firstWorkFor?: (sessionID: string) => Promise<boolean | undefined>
  /** Host log sink for context-hook failure traces. Optional for direct-hook tests. */
  readonly log?: Logger
}

export async function registerHooks(deps: HookDeps): Promise<void> {
  const { ctx, messaging, background, agentIdFor, resetPending, coldReplay } = deps
  // Optional so harnesses constructing hooks directly need not wire a reset channel.
  const resetTrimSessions = deps.resetTrimSessions ?? new Set<string>()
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
  // ---- hooks
  const researchOnlySessions = new Set<string>()
  const researchOnlyTools = new Set(["read", "grep", "glob", "websearch", "webfetch"])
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
    if (isInjectedPrompt(event)) {
      if (isWorkWakePrompt(event)) researchOnlySessions.delete(event.sessionID)
      return
    }
    researchOnlySessions.delete(event.sessionID)
    // The bare `work` trigger (and its `stop`) is handled in its own module:
    // exact-match only, so ordinary prompts still fall through.
    if (await handleWorkDirective(event, {
      nestedHeadless: deps.nestedHeadless,
      ...(deps.onWorkStart ? { onWorkStart: deps.onWorkStart } : {}),
      ...(deps.belt ? { belt: deps.belt } : {}),
      ...(deps.beltFor ? { beltFor: deps.beltFor } : {}),
      ...(deps.handoffPendingFor ? { handoffPendingFor: deps.handoffPendingFor } : {}),
      ...(deps.firstWorkFor ? { firstWorkFor: deps.firstWorkFor } : {}),
      ...(deps.flow ? { flow: deps.flow } : {}),
      ...(deps.flowFor ? { flowFor: deps.flowFor } : {}),
    })) {
      if (event.prompt.text === researchOnlyText()) researchOnlySessions.add(event.sessionID)
    }
  })
  // Research-only sessions keep read-only tools. In-place deletion follows the SDK mutation pattern.
  await ctx.session.hook("generate", (event) => {
    if (!researchOnlySessions.has(event.sessionID)) return
    for (const name of Object.keys(event.tools)) if (!researchOnlyTools.has(name)) delete event.tools[name]
  })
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
      // On the turn right after a context reset, a compaction checkpoint can quote earlier turns verbatim
      // in `<recent-context>`; drop that history for a lightweight next turn while keeping `<summary>` and
      // a valid checkpoint. Otherwise checkpoints stay untouched. Splice back in place; count is unchanged.
      if (resetTrimSessions.delete(event.sessionID)) original.splice(0, original.length, ...trimCheckpointRecent(original))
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
}
