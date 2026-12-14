/**
 * Host hook registration for the server plugin: compaction, prompt, generate and context.
 * Kept out of setup() so the composition root stays short; all state is passed in explicitly.
 */
import type { Plugin } from "@opencode/plugin"
import type { GoalConfig } from "../core/foundation/config.ts"
import type { CommitPolicy } from "../core/foundation/types.ts"
import type { GoalController } from "../runtime/controller.ts"
import type { Evaluator } from "../runtime/evaluator.ts"
import type { QueueStartInput, QueueStartResult } from "./goal-loop/queue-adapter.ts"
import type { AgentMessaging } from "../runtime/messaging.ts"
import type { Logger } from "../runtime/ports.ts"
import { handleGoalLoopDirective } from "./goal-loop/raw-directive.ts"
import { handleWorkDirective, researchOnlyText } from "./goal-loop/work-directive.ts"
import type { BeltStep } from "./goal-loop/work-belt.ts"
import { EVALUATOR_AGENT_ID } from "../core/judging/evaluator-agent.ts"
import { backgroundReportKeys, backgroundResultIDs, carriesAgentMessage, carriesGoalGrammar, coordinatorFlow, finalReportDirective, standingApprovalsBlock, PEER_PARENTS_HINT, AGENT_MESSAGE_INTERPRETATION, systemReminder, TERMINAL_REMINDER, toolAvailabilityNudge } from "../core/prompts.ts"
import { compactGoalInstructions, stripGoalContext, stripGoalEvaluations, stripGoalNotes, isGoalEvaluationMessage } from "../core/prompts.ts"
import { sliceFromLastWorkWake, trimCheckpointRecent } from "../core/prompts/shared.ts"
import { isArray } from "../core/foundation/record.ts"
import { readStandingApprovals } from "../core/foundation/standing-approvals.ts"
import { coordinatorRoot, findRepository } from "../core/coordinator/git.ts"
import { errorSignature } from "../core/errors/index.ts"

interface HookDeps {
  readonly ctx: Plugin.Context
  readonly config: GoalConfig
  readonly controller: GoalController
  readonly evaluator: Evaluator
  /** Nested headless children are workers: a `/loop` directive becomes plain work text, never a new goal. */
  readonly nestedHeadless: boolean
  readonly messaging: AgentMessaging
  /** Read-only view of the other parent agents known to be alive. */
  readonly background: {
    readonly otherParentAddresses: (exclude: string) => readonly string[]
  }
  readonly agentIdFor: (sessionID: string) => Promise<string>
  readonly handleBareLoop: (sessionID: string) => Promise<"update" | "status">
  readonly startQueueLoop: (input: QueueStartInput) => QueueStartResult
  readonly stopQueueLoop: (sessionID: string) => boolean
  /** sessionID -> handoff recap ("" for a plain /reset-context). Consumed once by the compaction hook. */
  readonly resetPending: Map<string, string>
  /** Session IDs whose next context request is the first turn after a reset; trim checkpoint recent-context once. */
  readonly resetTrimSessions?: Set<string>
  readonly isInjectedPrompt: (event: { readonly prompt?: unknown; readonly metadata?: unknown }) => boolean
  readonly evaluatorChildren: Set<string>
  readonly seenBackgroundResults: Map<string, Set<string>>
  readonly isPluginReport: (message: unknown) => boolean
  readonly coldReplay: { summary: string; metadata: { recent: string } }
  /** Work-loop watcher: bare `work` arms the idle watcher for the session. Optional for direct-hook tests. */
  readonly onWorkStart?: (sessionID: string) => void
  /** Work-loop watcher: bare `stop` disarms the idle watcher for the session. */
  readonly onWorkStop?: (sessionID: string) => void
  /** Empty-belt rotation resolved for the project; the `work` recap names this wake's step. */
  readonly belt?: readonly BeltStep[]
  /** Per-session belt resolution: the `work` recap follows the session's own directory. */
  readonly beltFor?: (sessionID: string) => Promise<readonly BeltStep[]>
  /** Host log sink for context-hook failure traces. Optional for direct-hook tests. */
  readonly log?: Logger
}

export async function registerHooks(deps: HookDeps): Promise<void> {
  const { ctx, config, controller, evaluator, messaging, background, agentIdFor, resetPending, isInjectedPrompt, evaluatorChildren, seenBackgroundResults, isPluginReport, coldReplay } = deps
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
    // synthetic continuations) can reach it too while the parent session is moving, so they are filtered below:
    // a paused goal stays paused until the user actually speaks. The hook also carries the /loop directive:
    // harnesses that do not know the `/loop-<N>` spelling fall through to a plain prompt, and the plugin starts
    // the queue loop right here — the host awaits this hook before the prompt is admitted, and the mutated text
    // (directive stripped, count applied to this run only) is what the model sees. Unknown-count tokens (not
    // 1..1000) are not guessed: a warning is shown and the default is used.
    await ctx.session.hook("prompt", async (event) => {
      // Harness-owned children are prompted by the plugin itself (verdict/plan generations), not by the user.
      // Their prompts must never re-arm a goal or resume a paused one in that session.
      if (evaluatorChildren.has(event.sessionID)) return
      // An injected wake is not a user decision: no arming, no resume, no check-in reset. Without this guard,
      // every child report injected while the parent session was moving flipped a paused goal back to active.
      if (isInjectedPrompt(event)) return
      // The judge is a harness-owned evaluator subagent child: its full rubric is built in `nativeVerdict`,
      // not here. No worker delegation prompt to enrich, so every other prompt is left untouched.
      // Raw /loop directive handling is owned by the loop command's own module (../../plugin/goal-loop/),
      // not by this shared hook file. A plain prompt falls through to the normal onUserPrompt path below.
      researchOnlySessions.delete(event.sessionID)
      if (await handleGoalLoopDirective(event, deps)) return
      // The bare `work` trigger (and its `stop`) is handled the same way, in its own module:
      // exact-match only, so ordinary prompts still fall through.
      if (await handleWorkDirective(event, { nestedHeadless: deps.nestedHeadless, onWorkStart: deps.onWorkStart, onWorkStop: deps.onWorkStop, ...(deps.belt ? { belt: deps.belt } : {}), ...(deps.beltFor ? { beltFor: deps.beltFor } : {}) })) {
        if (event.prompt.text === researchOnlyText()) researchOnlySessions.add(event.sessionID)
        return
      }
      await controller.onUserPrompt(event.sessionID)
    })
    // Research-only sessions keep read-only tools; evaluator children lose every tool. Belt-and-braces
    // evaluator shaping covers a tool call in a verdict. In-place deletion follows the SDK mutation pattern.
    await ctx.session.hook("generate", (event) => {
      if (evaluatorChildren.has(event.sessionID)) {
        event.options.maxTokens = config.evaluator.maxOutputTokens
        for (const name of Object.keys(event.tools)) delete event.tools[name]
        return
      }
      if (researchOnlySessions.has(event.sessionID)) {
        for (const name of Object.keys(event.tools)) if (!researchOnlyTools.has(name)) delete event.tools[name]
      }
    })
    // One context hook, up to three injections: the standing system reminder (config-gated), the
    // one-shot post-compaction re-anchor (never gated — the ground truth must reach the model even
    // when the reminder is off; it is invisible on every request except the one after a landing),
    // and one ground-truth line for sessions whose goal already ended here (achieved / impossible /
    // cleared / failed) — the counter-instruction to a compaction summary that quotes the expired
    // `<goal>` kickoff. The first two are no-ops while no goal work is armed; the third is gated on the
    // request still carrying goal text, so it never becomes a session-long stale system line.
    await ctx.session.hook("context", async (event) => {
      const agentID = event.agent ?? ""
      trimEvaluatorPrefix()
      // One round-trip instead of two serial awaits: the durable goal-record check and the session address
      // lookup are independent and both are needed on every worker request. The harness child has no mailbox, so
      // it keeps only the cheap storage read and never pays for agentIdFor.
      const workerRequest = agentID !== EVALUATOR_AGENT_ID
      // A failed address lookup is unknown, not the session's own id: flag it so the unread hint below
      // takes its conservative-nudge branch instead of counting the child's (empty) inbox.
      let addressLookupFailed = false
      const [hadGoal, prefetchedAddress] = await Promise.all([
        controller.hasRecord(event.sessionID),
        workerRequest
          ? agentIdFor(event.sessionID).then(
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
          : Promise.resolve(undefined),
      ])
      const standingPolicy = controller.commitForSession(event.sessionID)
      const live = controller.live(event.sessionID) !== undefined
      injectStandingPolicy(standingPolicy)
      injectStandingApprovals()
      injectSystemReminder(standingPolicy)
      injectFinalReportDirective()
      shapeMessagesForContext()
      injectTerminalReminder()
      injectToolAvailabilityNudge()
      if (workerRequest) await injectMessagingHints()

      // CXXXVIII trims the judge's system prefix to its own identity so a ~7k-token AGENTS.md/SPEC.md block cannot
      // drown the rubric on small models (it caused foreign verdicts on 9router-go/KiloCode-Free). The trim is NOT
      // safe for the built-in `opencode` provider: that gateway rejects a trimmed judge in ~6ms with
      // `provider.free-limit` 429 while the worker and the plan generation on the same model keep running. Keep the full host
      // prefix for `opencode` children; every other provider keeps the narrow CXXXVIII prefix. The per-turn
      // <goal-evaluation> prompt carries the role and output contract either way.
      function trimEvaluatorPrefix(): void {
        if (agentID === EVALUATOR_AGENT_ID && event.model?.providerID !== "opencode" && isArray(event.system)) {
          const sys = event.system
          const identity = "You are the Evaluator, a subagent shipped by the goal-loop plugin"
          const kept = sys.filter((entry) => {
            const text = (entry as { text?: unknown } | undefined)?.text
            return typeof text === "string" && text.includes(identity)
          })
          // A host shape that carries the role elsewhere must not end up with an empty system array:
          // no match means leave the prefix untouched rather than dropping the output contract.
          if (kept.length > 0) sys.splice(0, sys.length, ...kept)
        }
      }

      // Standing activation rule: in a coordinator repo every worker request carries the claim-before-edit
      // flow, not only requests that happen to have a live goal and the system reminder enabled. Without this,
      // an agent can start editing on dev directly (no lease, no worktree) and never sees the rule until a goal
      // is armed. The harness child never edits files, so it keeps its own prompt clean.
      function injectStandingPolicy(policy: CommitPolicy): void {
        if (workerRequest && policy.required && policy.mode === "coordinator") {
          event.system.push({ type: "text", text: coordinatorFlow(policy) })
        }
      }

      // The user's already-granted actions, so a fresh or compacted session stops re-asking.
      // Read from the main checkout: a linked worktree's copy can lag the branch, and an
      // approval is a decision about the project, not about one lease. Capped by the store,
      // so this stays a few lines; an empty list injects nothing.
      function injectStandingApprovals(): void {
        const directory = ctx.location?.directory
        if (!workerRequest || directory === undefined) return
        const repository = findRepository(directory)
        const approvals = readStandingApprovals(repository ? coordinatorRoot(repository) : directory)
        if (approvals.length > 0) event.system.push({ type: "text", text: standingApprovalsBlock(approvals) })
      }

      function injectSystemReminder(policy: CommitPolicy): void {
        if (config.systemReminder) {
          const condition = controller.activeCondition(event.sessionID)
          if (condition) event.system.push({ type: "text", text: systemReminder(condition, policy) })
        }
      }

      // A terminal verdict's child completion wakes the owner. Give that one turn a single purpose:
      // one final report folding in the verdict, then stop. Consumed here, so no later user turn gets it.
      function injectFinalReportDirective(): void {
        if (workerRequest) {
          const finalReport = controller.consumeFinalReport(event.sessionID)
          if (finalReport) event.system.push({ type: "text", text: finalReportDirective(finalReport.status, finalReport.reason, finalReport.iterations) })
        }
      }

      // Goal messages are history, not instructions. While a goal is live the kickoff and the armed
      // continuations carry the state and must ride context; only notes are stripped. Once no live
      // goal exists for the session, every goal-grammar message is stripped — a finished goal's
      // "keep working" text must not ride any later request, including the one after a compaction.
      // Splice in place — the host holds the caller's array reference, so a rebound property could go unseen.
      function shapeMessagesForContext(): void {
        if (isArray(event.messages)) {
          const original = event.messages
          // Secondary bound only: the watcher resets cold plugin-side before a report wake
          // (mark + host compact, the `/reset-context` contract), so the post-reset checkpoint
          // is the carried context. This slice additionally drops pre-wake history for fallback
          // wakes whose text still anchors here (`sliceFromLastWorkWake`). Evaluator children
          // keep their full evidence digest.
          if (workerRequest) {
            const wakeSlice = sliceFromLastWorkWake(original)
            if (wakeSlice.length !== original.length) original.splice(0, original.length, ...wakeSlice)
          }
          // On the turn right after a context reset, a compaction checkpoint can quote earlier turns verbatim
          // in `<recent-context>`; drop that history for a lightweight next turn while keeping `<summary>` and
          // a valid checkpoint. Otherwise checkpoints stay untouched. Splice back in place; count is unchanged.
          if (resetTrimSessions.delete(event.sessionID)) original.splice(0, original.length, ...trimCheckpointRecent(original))
          let kept = live ? compactGoalInstructions(stripGoalNotes(original)) : stripGoalContext(original)
          // The evaluator's own voice is not evidence and must not accumulate in model-bound context.
          // On a working turn drop every <goal-evaluation> prompt; while an evaluation is in flight keep
          // only the most recent one — the live rubric the model must answer — and drop older echoes.
          kept = stripGoalEvaluations(kept, { keepLast: evaluator.isEvaluating(event.sessionID) || evaluatorChildren.has(event.sessionID) })
          // Synthetic plugin messages are not host completions; strip them so a stray one cannot teach the worker
          // its own verdict. Host-injected child reports ride in like normal subagent work (deduped just below).
          kept = kept.filter((message) => !isPluginReport(message))
          // Host subagent completions are wake signals, not instructions. A session whose goal ended drops every
          // one; a live goal session admits each report on first sight. A plain parent session has no goal record
          // at all — its children's reports are the evidence it must assemble, so they stay on *every* sight.
          // The host wakes that parent once per report and the wake turn can present the same report again; a
          // sight-based dedupe would strip the very prompt that turn was woken for, leaving no fresh user message
          // to answer. The wake then ends with zero output and the report is silently lost.
          // subagent-one-trip folds several reports into one block: the dedupe key is every child id in the block,
          // so a later block carrying one more child is fresh instead of hiding behind the first child's id.
          const seenReports = seenBackgroundResults.get(event.sessionID) ?? new Set<string>()
          seenBackgroundResults.set(event.sessionID, seenReports)
          kept = kept.filter((message) => {
            const keys = backgroundReportKeys(message)
            if (keys.length === 0) return true
            // Mark every key we see: a report that rode a terminal session is stale forever, so re-arming a goal
            // in the same session must not admit it as fresh (SPEC terminal-injection-dedupe). The key carries a
            // body digest: a reused harness child emits a distinct report each generation, so a new summary is
            // admitted once while an exact replay of an old one stays stripped in goal-owning sessions.
            const fresh = keys.some((key) => !seenReports.has(key))
            for (const key of keys) seenReports.add(key)
            // Only goal-owning sessions dedupe. A parent with no goal keeps the report on the wake turn too: it
            // is the evidence that turn exists to assemble, and stripping it silently loses the child's summary.
            return !hadGoal || (live && fresh)
          })
          if (kept.length !== original.length) {
            // Never dispatch a request that does not end on a user turn: strict providers reject it ("The
            // last message must have role=user."), and after a landing compaction the trailing turn can be
            // the only user message in the request (opencode folds the whole summary into it). If stripping
            // removed that trailing turn, keep it: a stale goal line is harmless history, while an invalid
            // request aborts the turn. Splice in place — the host holds the caller's array reference.
            const trailing = original[original.length - 1]
            // Never undo the use-and-forget strip by re-adding a trailing evaluation prompt merely to
            // satisfy the trailing-user repair — a working turn's trailing turn is its steer, not self-talk.
            const repairable =
              trailing !== undefined &&
              !isGoalEvaluationMessage(trailing) &&
              !isPluginReport(trailing) &&
              backgroundResultIDs(trailing).length === 0
                ? trailing
                : undefined
            const last = kept[kept.length - 1]
            const repaired = last?.role === "user" || repairable === undefined || last === repairable ? kept : [...kept, repairable]
            original.splice(0, original.length, ...repaired)
          }
        }
      }

      // The terminal ground-truth line is a counter-instruction, so it rides only a request that still
      // carries goal text: a compaction checkpoint quoting the expired `<goal>` kickoff, or a trailing
      // user turn the strict-provider repair kept. With no goal text left in the request there is nothing
      // to counter, and a line injected on every later request would be stale boilerplate for the rest of
      // the session — it is not injected.
      function injectTerminalReminder(): void {
        const stillCarriesGoal = isArray(event.messages) ? carriesGoalGrammar(event.messages) : false
        if (!live && stillCarriesGoal && controller.hasTerminalRecord(event.sessionID)) event.system.push({ type: "text", text: TERMINAL_REMINDER })
      }

      // A false "tool unavailable" claim is self-reinforcing: the model repeats it in every recap, so later
      // turns trust the recap over the actual tool list. One polite line naming the tool and the search remedy
      // breaks the loop. Scoped to the latest assistant turn (see toolAvailabilityNudge), so it rides exactly
      // one request and disappears as soon as a newer reply or tool call supersedes the claim.
      function injectToolAvailabilityNudge(): void {
        if (!workerRequest || !isArray(event.messages)) return
        const nudge = toolAvailabilityNudge(event.messages)
        if (nudge !== undefined) event.system.push({ type: "text", text: nudge })
      }

      // Unread hint and peer-parent signal for agent-to-agent messages. The unread nudge tells the recipient
      // to pull its inbox with goal_msg_read; the peer line surfaces goal_msg_send/read proactively when
      // another parent is alive, so workers coordinate without waiting to be told. Neither copies a message
      // body into context, so a retried generation cannot consume one twice. Harness children get neither
      // (no tools, no mailbox).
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
        if (carriesAgentMessage(event.messages) || unread === undefined || unread > 0) {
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
