/**
 * The harness-owned subagent child plus the report helpers shared with the prompt/context hooks.
 * One harness child per working session serves the verdict, loop steps and the arm-time planner: planning must not
 * create its own session. The child is parented to that working session, so it stays in the session family and
 * appears in the terminal's subagents view while it runs. Its completion is registered as internal plumbing and
 * the event router's wake guard drops the extra turn; the harness still reads verdict and plan text from the
 * child's own event stream. Lifecycle lives in ./host-child.ts.
 */
import type { Plugin } from "@opencode/plugin"
import type { GoalConfig } from "../../core/config.ts"
import type { Delivery, Logger, EmitterPort, PromptAttachments } from "../../runtime/ports.ts"
import type { GoalController } from "../../runtime/controller.ts"
import type { ModelRef } from "../../core/types.ts"
import type { PlannedGoal } from "../../core/planner.ts"
import { ABSTENTION_REASON, evaluationAbstention } from "../../core/evaluation-gate.ts"
import { errorMessage, isUsageLimitError } from "../../core/errors.ts"
import { EVALUATOR_AGENT_ID, EVALUATOR_AGENT_TITLE, isSubagentReport } from "../../core/evaluator-agent.ts"
import { PLANNER_AGENT_ID, needsDistillation, parsePlanReply, planGoalRequest, provenanceLine } from "../../core/planner.ts"
import { backgroundResultIDs, nativeEvaluationRequest, nextGoalInSession, stripGoalEvaluations } from "../../core/prompts.ts"
import { LOOP_PLANNER_AGENT_ID, LOOP_PLANNER_AGENT_TITLE } from "../../core/prompts/planner.ts"
import { currentTurnStart, hasParentReport, renderParentSummary, withoutSubagentReports } from "../../core/transcript.ts"
import { abortRunHandler, spawnHostChild, type ChildEvent } from "../../host-child.ts"
import { classifyJudgeText } from "../../core/judge-dispatch.ts"
import { EvaluatorVerdictError } from "../../runtime/evaluator.ts"

interface HarnessDeps {
  readonly ctx: Plugin.Context
  readonly config: GoalConfig
  readonly log: Logger
  readonly lifetime: AbortController
  readonly probe: boolean
  /** Nested headless children are workers, not goal owners: they never spawn a judge or planner child. */
  readonly nestedHeadless: boolean
  readonly controller: () => GoalController
  readonly background: () => { noteInternal(id: string, agentID: string): void; internalAgentOf(id: string): string | undefined }
  readonly emit: () => EmitterPort
  readonly noteInternal: (id: string, agentID: string) => void
  readonly asEvaluatorError: (value: unknown) => Error
  readonly settle: (ms: number, signal: AbortSignal) => Promise<void>
  readonly planScopeFor: (stored: { condition: string; scope: "trivial" | "code" } | undefined, condition: string) => "trivial" | "code" | undefined
  readonly EVALUATION_SUMMARY_CHARS: number
  readonly EVALUATION_SETTLE_MS: number
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
}

/** One arming entry point for the command and prompt-hook paths: distill -> kickoff -> arm, written once. */
export interface ArmInput extends PromptAttachments {
  readonly sessionID: string
  readonly raw: string
  readonly loop: boolean
  readonly maxLoops?: number
  readonly invalidCount?: string
  readonly delivery?: Delivery
  /** The host already admitted the user's prompt; mutate its text instead of sending a synthetic kickoff. */
  readonly admitted: boolean
  /** Install the single kickoff text on the host event before the record is armed. */
  readonly setKickoff?: (text: string) => void
  /** Command path wiring: index.ts keeps the controller dispatch at the composition root. */
  readonly dispatch?: (input: Parameters<GoalController["command"]>[0]) => Promise<void>
}

/** One harness subagent child per working session, reused by the judge, loop steps and arm-time planner. */
export const evaluatorChildBySession = new Map<string, string>()
/**
 * On a goal-loop `met` the harness spawns a nested planner child with its OWN session under the evaluator child
 * session. Keyed by that evaluator session id so the nested planner is a distinct, reusable session — not the
 * evaluator child re-prompted with a second role, which produced the redundant completion turns.
 */
export const plannerChildByEvaluator = new Map<string, string>()

/** A transient host blip must not park an unattended goal: retry a few times with a short backoff, then fail closed. */
const EVALUATOR_SPAWN_ATTEMPTS = 3
const EVALUATOR_SPAWN_DELAY_MS = 400
export function createHarness(deps: HarnessDeps) {
  const { ctx, config, log, lifetime, probe, nestedHeadless, controller, background, emit, noteInternal, asEvaluatorError, settle, planScopeFor, EVALUATION_SUMMARY_CHARS, EVALUATION_SETTLE_MS, sleep } = deps
    // The harness owns one evaluator child per working session, shared by the verdict, loop steps and arm-time
    // planner generations. It is parented to that session, so it appears in the terminal's subagents view; the
    // wake guard drops the folded completion turn and the harness reads the verdict / plan from the child's own
    // event stream.
    // `Evaluator.evaluate` decides: `met` ends the goal (or
    // arms the next loop iteration), `not_met` is the only path that dispatches a continuation steer. Tracked so the
    // generate/context hooks can shape the children's generations without touching worker sessions.
    const evaluatorChildren = new Set<string>()
    const plannerChildren = new Set<string>()
    /** Host subagent reports are wake signals, not instructions. Per session, admit each report id at most once
     * while a goal is live; once the goal ends, drop them all. Without this a completed report rides every later
     * request and retriggers a no-op wake cycle (stale report -> no edit -> turn ends -> same report injected). */
    const seenBackgroundResults = new Map<string, Set<string>>()
    /** Strip synthetic plugin messages that impersonate an evaluator/planner completion report. Host-injected
     * reports are ordinary subagent work now, but a synthetic duplicate must not teach the worker its own verdict
     * or treat the planner's raw JSON as fresh evidence in the digest (specs/archive/workstreams.md CXLI). */
    const isPluginReport = (message: unknown) => {
      if (!message || typeof message !== "object") return false
      const m = message as Record<string, unknown>
      if (m.type !== "synthetic") return false
      return (
        isSubagentReport(m.metadata, EVALUATOR_AGENT_ID) ||
        isSubagentReport(m.metadata, PLANNER_AGENT_ID) ||
        isSubagentReport(m.metadata, LOOP_PLANNER_AGENT_ID)
      )
    }
    /** A harness-child completion is not fresh evidence for the judge's digest. `isPluginReport` catches the
     * agent-tagged synthetic shape; this catches a report by the child id registered with the background tracker.
     * The worker's model-bound context keeps these reports — only the digest excludes them. */
    const isInternalChildReport = (message: unknown) =>
      backgroundResultIDs(message).some((id) => background().internalAgentOf(id) !== undefined)
    /**
     * An injected wake is wake plumbing, not a user decision. While the goal-owning parent keeps moving, the
     * harness admits each child completion report into its inbox and the plugin's own continuations arrive as
     * synthetic steers; both can surface on the prompt hook. Treating either as a user prompt resumed a paused
     * goal on every wake (and could re-arm a loop from a quoted directive). Accept both host shapes: a synthetic
     * message type, a subagent/goal source tag, or a `<background-result>` body.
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
     * One generation on the working session's evaluator child. The child is parented to that session, so it lives
     * in the session family and shows in the terminal's subagents view. The host folds its completion into the
     * owner, but the event router's wake guard drops that plumbing turn; the harness reads the verdict from the
     * child's own event stream via the `observe` callback. The child is reused across generations and registered
     * by id so `busy()` never counts it as delegated work.
     */
    const spawnEvaluator = async (
      sessionID: string,
      model: ModelRef,
      prompt: string,
      signal: AbortSignal,
      condition?: string,
      /** Auto-hook: on a goal-loop `met`, plan the next goal in a nested child of this evaluator session. */
      onMet?: (evaluatorSessionID: string, model: ModelRef, verdict: string) => Promise<string | undefined>,
    ): Promise<{ text: string; id: string; planned?: string; dispatched?: ReturnType<typeof classifyJudgeText> }> => {
      let planned: string | undefined
      let dispatched: ReturnType<typeof classifyJudgeText> | undefined
      const { text, id, failure } = await spawnHostChild({
        host: ctx,
        cache: evaluatorChildBySession,
        active: evaluatorChildren,
        noteInternal: (child, agent) => noteInternal(child, agent),
        sessionID,
        // Parented to the worker: the evaluator is a real child session and shows in the terminal's subagents
        // view while it runs. The event router's childParents/wakePending/wakeRunning guard suppresses the
        // folded completion turn; the verdict text itself is read from this child's own event stream.
        parentID: sessionID,
        agentID: EVALUATOR_AGENT_ID,
        title: EVALUATOR_AGENT_TITLE,
        model,
        text: prompt,
        signal,
        observe: (run) => {
          const onAbort = abortRunHandler(run, () => run.text())
          // An external abort is the evaluator's own timeout/interrupt, not a provider failure.
          if (signal.aborted) onAbort()
          else signal.addEventListener("abort", onAbort, { once: true })
          let childActive = false
          void (async () => {
            // The event stream can drop mid-verdict (host RPC reconnect). A single for-await that falls off its
            // end used to settle on partial/empty text: the verdict still classified as `met`, but the auto-hook
            // that arms the next loop iteration only runs on a terminal event, so the goal stalled at v1.
            // Re-subscribe while this generation is actually emitting; an ended bus with no verdict from this
            // child is a real outcome (e.g. a judge that never ran), not a drop to spin on.
            while (!run.signal.aborted) {
              try {
                for await (const evt of ctx.event.subscribe({ signal: run.signal })) {
                  const data = (evt as ChildEvent).data ?? {}
                  if (data.sessionID !== run.id) continue
                  if (evt.type === "session.execution.started") childActive = true
                  if (evt.type === "session.text.delta") { childActive = true; run.append(String(data.delta ?? "")) }
                  // The child is reused for every verdict and loop step. A succeeded with no started/delta from
                  // THIS generation is the previous verdict replaying; consuming it would finish this wait with
                  // stale (or empty) text and dispatch the same completion a second time. A failure is always this
                  // prompt's outcome, even when the host reports it before any started/delta event.
                  if (evt.type === "session.execution.succeeded" && !childActive) continue
                  if (evt.type === "session.execution.succeeded") {
                    run.abort()
                    // Auto-hook, scoped to this evaluator child: a goal-loop verdict of `met` parks the
                    // verdict wait while the nested planner (its own session under this one) plans the next
                    // goal. No second evaluation prompt and no evaluator completion turn is emitted.
                    // One guarded parse for both the verdict result and the auto-hook. Parsing here with the
                    // armed condition means a cached/stale `met` for another goal cannot trigger the planner.
                    dispatched = classifyJudgeText({ kind: "verdict", condition }, run.text())
                    if (onMet && /<goal-evaluation>[\s\S]*<iteration>/.test(prompt) && dispatched.kind === "verdict" && dispatched.verdict === "met") {
                      try { planned = await onMet(run.id, model, run.text()) }
                      catch (error) { log.warn("evaluator-session auto-plan failed", { sessionID, error: errorMessage(error) }) }
                    }
                    run.finish(run.text())
                    return
                  }
                  if (evt.type === "session.execution.failed") {
                    if (!signal.aborted) { run.fail(data.error ?? data.reason ?? data.message ?? "judge execution failed"); run.abort() }
                    return
                  }
                }
              } catch {
                // Stream dropped: re-subscribe until the child itself reports a terminal event.
              }
              if (run.signal.aborted) break
              // No started/delta from this generation means there is no verdict in flight to recover.
              // Otherwise keep reconnecting until the child's own terminal event lands: a retry ceiling
              // here would settle on partial text and drop a met verdict together with its planner report,
              // just as the removed verdict timer did. Only caller abort ends a genuinely hung stream.
              if (!childActive) break
              await sleep(500, run.signal).catch(() => undefined)
            }
            // Only a real end-of-verdict (abort or no work in flight) settles without a terminal.
            run.finish(run.text())
          })()
          return () => signal.removeEventListener("abort", onAbort)
        },
        promptRejected: (run, error) => {
          if (signal.aborted) return
          run.fail(error)
          run.abort()
        },
      })
      // The host folds the child's completion into the goal owner, but the wake guard drops that plumbing turn.
      // The harness reads the verdict from this child's own event stream. Throw after the text is collected so
      // callers can classify a quota error and pause instead of retrying.
      if (failure !== undefined) throw asEvaluatorError(failure)
      return { text, id, planned, dispatched }
    }

    // Evaluator self-talk and harness-child completions are not fresh evidence: strip every <goal-evaluation>
    // prompt and any evaluator/planner report from the digest, so a child's own words cannot be scored as the
    // parent's work. The worker's model-bound context keeps those reports (they ride like normal subagent work).
    const evaluatorContext = async (sessionID: string, signal: AbortSignal) =>
      stripGoalEvaluations((await ctx.session.context({ sessionID }, { signal })).filter((message) => !isPluginReport(message) && !isInternalChildReport(message)))

    /**
     * Resolve the model and spawn the evaluator child with a bounded retry. A transient host error (model lookup,
     * session create or prompt rejection) used to throw on the first attempt; the controller then paused the
     * goal, so an unattended loop needed a user message to resume. Retry short, surfacing each attempt, and
     * leave quota errors and verdict-content errors alone — those already fail closed through their own paths.
     */
    const spawnEvaluatorWithRetry = async (
      sessionID: string,
      prompt: string,
      signal: AbortSignal,
      condition: string,
      onMet?: (evaluatorSessionID: string, model: ModelRef, verdict: string) => Promise<string | undefined>,
    ) => {
      let last: unknown
      for (let attempt = 1; attempt <= EVALUATOR_SPAWN_ATTEMPTS; attempt++) {
        if (signal.aborted) throw new Error("evaluation aborted before the evaluator child was ready")
        try {
          const model = await sessionModel(sessionID, signal)
          if (!model) throw new Error("evaluator child model unavailable: session has no active model")
          return await spawnEvaluator(sessionID, model, prompt, signal, condition, onMet)
        } catch (error) {
          if (signal.aborted || isUsageLimitError(error)) throw error
          last = error
          if (attempt === EVALUATOR_SPAWN_ATTEMPTS) break
          emit().notice({ sessionID, kind: "set", level: "warning", title: "goal-loop", message: `Evaluator child unavailable (${attempt}/${EVALUATOR_SPAWN_ATTEMPTS}); retrying…` })
          log.warn("evaluator child spawn failed; retrying", { sessionID, attempt, error: errorMessage(error) })
          await sleep(EVALUATOR_SPAWN_DELAY_MS, signal).catch(() => undefined)
        }
      }
      throw last
    }

    /**
     * Nested next-goal planner: a child with its OWN session, parented to the GOAL OWNER, not to the evaluator
     * session. Spawned automatically on a goal-loop `met` while that verdict's wait is parked. Parenting it to
     * the evaluator made the host fold its completion into the evaluator session, which then spawned another
     * judge for the planner's report instead of handing the plan to the owner. The agent is the plugin's toolless
     * `planner`; the host may not spawn its built-in primary-mode `plan` agent as a subagent, so this is the one
     * supported way to plan without re-prompting the evaluator itself.
     */
    const planNextInEvaluatorSession = async (
      evaluatorSessionID: string,
      ownerSessionID: string,
      prompt: string,
      model: ModelRef,
      signal: AbortSignal,
    ): Promise<string | undefined> => {
      let childActive = false
      try {
        const { text, failure } = await spawnHostChild({
          host: ctx,
          cache: plannerChildByEvaluator,
          active: plannerChildren,
          noteInternal: (child, agent) => noteInternal(child, agent),
          sessionID: evaluatorSessionID,
          // Parent to the goal owner so the host folds the plan into the owner's transcript directly. The router
          // registers this child as internal plumbing, so neither the owner nor the evaluator judges its report.
          parentID: ownerSessionID,
          agentID: LOOP_PLANNER_AGENT_ID,
          title: LOOP_PLANNER_AGENT_TITLE,
          model,
          text: prompt,
          signal,
          observe: (run) => {
            const onAbort = abortRunHandler(run, () => run.text())
            if (signal.aborted) onAbort()
            else signal.addEventListener("abort", onAbort, { once: true })
            void (async () => {
              // A dropped stream must not settle on partial text: that partial string becomes the
              // next loop condition. Mirror the verdict observer — reconnect while this generation
              // is in flight, and settle only on the child's own terminal event or caller abort.
              while (!run.signal.aborted) {
                try {
                  for await (const evt of ctx.event.subscribe({ signal: run.signal })) {
                    const data = (evt as ChildEvent).data ?? {}
                    if (data.sessionID !== run.id) continue
                    if (evt.type === "session.execution.started") childActive = true
                    if (evt.type === "session.text.delta") { childActive = true; run.append(String(data.delta ?? "")) }
                    if (evt.type === "session.execution.succeeded" && !childActive) continue
                    if (evt.type === "session.execution.succeeded") { run.abort(); run.finish(run.text()); return }
                    if (evt.type === "session.execution.failed") {
                      if (!signal.aborted) run.fail(data.error ?? data.reason ?? data.message ?? "next-goal planner failed")
                      run.abort()
                      return
                    }
                  }
                } catch {
                  // Stream dropped: re-subscribe until the planner's own terminal event lands.
                }
                if (run.signal.aborted) break
                if (!childActive) break
                await sleep(500, run.signal).catch(() => undefined)
              }
              run.finish(run.text())
            })()
            return () => signal.removeEventListener("abort", onAbort)
          },
          promptRejected: (run, error) => { if (!signal.aborted) { run.fail(error); run.abort() } },
        })
        if (failure !== undefined) throw failure
        const raw = text.trim()
        if (!raw) return undefined
        // The planner agent now returns the plain condition line plus its SCOPE tag. Only the condition
        // arms the next iteration; a reply without a usable scope still carries a usable condition.
        return parsePlanReply(raw)?.text ?? raw
      } catch (error) {
        log.warn("evaluator-session next-goal planner failed", { evaluatorSessionID, error: errorMessage(error) })
        return undefined
      }
    }

    // The harness judges every turn itself: build the authoritative rubric from this turn's work, run it on the
    // evaluator child of the worker, then pass that child's text through the same contract guard a native
    // `<subagent>` report used to pass. Foreign / echo-mismatch / unreadable text throws, so `Evaluator.evaluate`
    // classifies it as an `EvaluatorVerdictError` instead of trusting a stale verdict.
    const nativeVerdict = async (sessionID: string, signal: AbortSignal, _turn: number, ownerInFlight: boolean) => {
      // A nested headless instance shares the owner's working directory and plugin storage, so it can adopt
      // the owner's live record on restore. It still must not judge it: the live terminal's evaluator is
      // the single verdict authority. Defer before any judge child is spawned or goal state is touched.
      if (nestedHeadless) {
        return { verdict: "not_met" as const, reason: ABSTENTION_REASON["nested-headless"], abstain: "nested-headless" as const }
      }
      // `sessionID` is always the goal-owning parent: descendant sessions never spawn a verdict (the harness
      // injects their reports back into the parent instead). The parent's reply is the evidence; the bundled
      // Planner subagent's distilled condition and scope ride the request through `armedPlanScopes` below.
      const condition = controller().activeCondition(sessionID)
      if (!condition?.trim()) {
        // Empty <condition> is the harness-owned empty-request trigger. Abstain before the judge child is
        // spawned: no verdict text is generated and the controller settles no goal state (see the abstain
        // branch in GoalController.evaluate). The old `return undefined` fell through to a not_met, which
        // advanced the turn on a request with nothing to judge.
        return { verdict: "not_met" as const, reason: ABSTENTION_REASON["empty-condition"], abstain: "empty-condition" as const }
      }
      // A finished child's report wakes the idle parent but is not the parent's work. Strip every
      // <background-result> message before building the digest and the summaryReported signal, so a
      // drain re-evaluation cannot score the child's report as this turn's finished work.
      const judgeContext = async () => withoutSubagentReports(await evaluatorContext(sessionID, signal))
      const digest = (ctx: readonly unknown[]) =>
        renderParentSummary(ctx, { maxChars: EVALUATION_SUMMARY_CHARS, since: currentTurnStart(ctx) })
      let ctx = await judgeContext()
      let since = currentTurnStart(ctx)
      let summary = digest(ctx)
      if (!summary.trim()) {
        // The worker's reply can still be landing at turn end. Give it a bounded window and re-read so the judge
        // scores the turn's real output instead of an empty summary.
        await settle(EVALUATION_SETTLE_MS, signal)
        ctx = await judgeContext()
        since = currentTurnStart(ctx)
        summary = digest(ctx)
      }
      // The earliest point where the whole request is visible: condition, fresh evidence (the finished turn's
      // digest), active-session state, and whether the goal owner is still running and has written its report.
      // Abstain before spawning the judge child, so an incomplete request emits no verdict at all. While the
      // parent is still active without a summary the judge backs off; a genuine report-bearing turn keeps the
      // exact prompt and reason it always had.
      const abstention = evaluationAbstention({
        condition,
        hasFreshEvidence: Boolean(summary.trim()),
        activeSessions: await controller().isActive(sessionID),
        // Supplied by the evaluate trigger: at gate time `onExecutionSucceeded` has already cleared
        // `running`, so re-reading ownerActive() here always reported idle and made this backoff dead code.
        parentActive: ownerInFlight,
        // `ctx` already has injected child reports blanked, so an idle parent's wake turn cannot satisfy
        // this signal with a delegated worker's summary.
        summaryReported: hasParentReport(ctx, since),
      })
      if (abstention) return { verdict: "not_met" as const, reason: ABSTENTION_REASON[abstention], abstain: abstention }
      const parent = controller().live(sessionID)
      const planScope = planScopeFor(armedPlanScopes.get(sessionID), condition)
      const loop = parent?.loopEnabled
        ? {
            objective: parent.loopObjective ?? condition,
            iteration: parent.loopIteration ?? 1,
            maxLoops: parent.loopMaxLoops ?? config.maxLoops,
            history: parent.loopHistory ?? [],
          }
        : undefined
      // Auto-hook: the evaluator session itself plans the next goal on a `met` loop verdict. The planner is a
      // nested child of that evaluator session with its own session; the verdict wait stays parked until it lands.
      // The final iteration closes the loop cleanly; no next goal to plan, so do not spawn a child for it.
      const onMet = loop && parent && loop.iteration < loop.maxLoops
        ? async (evaluatorSessionID: string, model: ModelRef, verdict: string) => {
            return planNextInEvaluatorSession(
              evaluatorSessionID,
              sessionID,
              nextGoalInSession({
                objective: loop.objective,
                history: loop.history,
                latestSummary: summary,
                latestCondition: condition,
                latestVerdict: verdict,
                requiredCount: { landed: loop.iteration, maxLoops: loop.maxLoops },
              }),
              model,
              signal,
            )
          }
        : undefined
      const prompt = nativeEvaluationRequest({
        condition,
        summary,
        ...(planScope ? { armPlanScope: planScope } : {}),
        nonce: Math.random().toString(36).slice(2, 10),
        ...(loop ? { loop } : {}),
      })
      const { text, planned, dispatched } = await spawnEvaluatorWithRetry(sessionID, prompt, signal, condition, onMet)
      // One dispatch point for all evaluator text (docs/judge-flow.md). A verdict request can only yield a verdict;
      // a message reply or unreadable text here is a fail-closed EvaluatorVerdictError, never a silent not_met.
      // Reuse the guarded parse from the terminal event; only a stream that ended without one needs a parse here.
      // A verdict request can only yield a verdict or unreadable text (the classifier's verdict branch);
      // the declared return type also admits `reply`, but that is only reachable for a message request.
      const verdict = (dispatched ?? classifyJudgeText({ kind: "verdict", condition }, text)) as Extract<
        ReturnType<typeof classifyJudgeText>,
        { kind: "verdict" | "unreadable" }
      >
      if (verdict.kind === "verdict") {
        return {
          verdict: verdict.verdict,
          reason: verdict.reason,
          ...(planned && verdict.verdict === "met" ? { plannedCondition: planned } : {}),
        }
      }
      // Evaluator.evaluate prefixes this once with "no usable evaluator subagent verdict:".
      throw new EvaluatorVerdictError(verdict.reason)
    }

    // Resolve per generation so a /model switch mid-goal is followed on the next verdict.
    const sessionModel = async (sessionID: string, signal: AbortSignal): Promise<ModelRef | undefined> => {
      const current = (await ctx.session.get({ sessionID }, { signal })).model
      return current ? { providerID: current.providerID, id: current.id, ...(current.variant ? { variant: current.variant } : {}) } : undefined
    }

    // Arm-time planner: one short, toolless child reads only the raw (often pasted) /goal body and returns one
    // concise condition. That text IS the kickoff and the armed condition; scope is its only structured tag.
    // Failure, quota or timeout falls back to the raw text. A failed planner leaves no new plan, so an old entry
    // must never be applied to the next goal: the stored condition has to match the condition actually being
    // judged. See planScopeFor.
    const armedPlanScopes = new Map<string, { condition: string; scope: "trivial" | "code" }>()
    // No timer: the plan is the evaluator child's own summary report. Delivery is gated on that child's terminal
    // event, so a slow generation is never cut off mid-plan and the raw kickoff cannot land before the report.
    // `lifetime.signal` is the only abort — it fires on plugin teardown, not on elapsed planning time.
    const planGoal = async (sessionID: string, raw: string): Promise<PlannedGoal | undefined> => {
      // Unit tests mock the host but cannot deliver a planner child's completion; planning is a host-only step.
      if (nestedHeadless || probe || process.env.NODE_ENV === "test" || lifetime.signal.aborted || !raw.trim()) return undefined
      // Show the goal bar during the planning window: the record is armed only after planning completes, so
      // without this transient snapshot the first arm offered nothing but the background toast (screenshot 165841).
      controller().showPlanning(sessionID, raw.trim())
      const model = await sessionModel(sessionID, lifetime.signal).catch(() => undefined)
      if (!model) {
        controller().endPlanning(sessionID)
        emit().notice({ sessionID, kind: "set", level: "warning", title: "goal-loop", message: "Goal planner unavailable (no active model); using the original goal text." })
        return undefined
      }
      emit().notice({ sessionID, kind: "set", level: "info", title: "goal-loop", message: "Distilling goal into a concise condition…" })
      // Planning runs on the same reused, parented child as the verdict and loop steps — no separate session.
      // The plan request carries its own role/contract (planGoalRequest), so the child's evaluator identity does not
      // change what this generation produces. Registering the id keeps busy() from counting it as delegated work.
      let childActive = false
      try {
        const { text } = await spawnHostChild({
          host: ctx,
          cache: evaluatorChildBySession,
          active: plannerChildren,
          noteInternal: (child, agent) => noteInternal(child, agent),
          sessionID,
          // Same parented child as the verdict: it stays in the worker's session family and shows in the terminal.
          // The wake guard drops the folded completion turn. planGoal awaits the child's own terminal event before
          // the kickoff; the distilled text is consumed here, never from a completion report.
          parentID: sessionID,
          agentID: EVALUATOR_AGENT_ID,
          title: EVALUATOR_AGENT_TITLE,
          model,
          text: planGoalRequest(raw),
          signal: lifetime.signal,
          // Created on the evaluator agent but registered as the planner: the event router suppresses only
          // evaluator completions, so a planner completion must still reach the owner's first /goal work turn
          // (SPEC: goal-flow-e2e-reliability). The single-source kickoff does not reintroduce a verdict channel.
          internalAgent: PLANNER_AGENT_ID,
          observe: (run) => {
            // Plugin teardown, not a countdown, is the only reason to stop waiting. A dropped event stream
            // re-subscribes until the child itself reports a terminal event; nothing else releases the caller.
            const onAbort = abortRunHandler(run, () => undefined)
            if (lifetime.signal.aborted) onAbort()
            else lifetime.signal.addEventListener("abort", onAbort, { once: true })
            void (async () => {
              while (!run.signal.aborted) {
                try {
                  for await (const evt of ctx.event.subscribe({ signal: run.signal })) {
                    const data = (evt as ChildEvent).data ?? {}
                    if (data.sessionID !== run.id) continue
                    if (evt.type === "session.execution.started") childActive = true
                    if (evt.type === "session.text.delta") { childActive = true; run.append(String(data.delta ?? "")) }
                    // Only a succeeded from THIS generation ends the wait: a reused child can replay the previous
                    // one. A failure or interrupt is always a real outcome even when no started/delta preceded it.
                    // Skipping a genuine terminal event used to strand the raw /goal kickoff until a hard ceiling.
                    if (evt.type === "session.execution.succeeded" && !childActive) continue
                    if (evt.type === "session.execution.succeeded") { run.finish(); return }
                    if (evt.type === "session.execution.failed" || evt.type === "session.execution.interrupted") { run.fail("planner execution failed"); return }
                  }
                } catch {
                  // Stream dropped: re-subscribe until the child itself reports a terminal event.
                }
                if (run.signal.aborted) break
                // A reconnect before the child's first started/delta has no in-flight generation to
                // recover: without this guard a reused evaluator child on a dead bus polls forever.
                if (!childActive) break
                await sleep(500, run.signal).catch(() => undefined)
              }
              run.finish()
            })()
            return () => lifetime.signal.removeEventListener("abort", onAbort)
          },
          promptRejected: (run) => {
            // The host refused to admit the child prompt at all: there is no execution to wait for.
            if (!childActive) run.fail("planner prompt refused")
          },
        })
        // The planner is the parented, shared child (see above): its folded completion is dropped by the wake
        // guard, and the plan is consumed here from the child's own event stream. The goal bar and durable record
        // carry the outcome too. The reused child stays navigable after it finishes. arm() awaits this before the
        // kickoff, so the distilled text is never delivered mid-plan.
        return parsePlanReply(text)
      } catch (error) {
        log.warn("goal planner failed", { error: String(error) })
        emit().notice({ sessionID, kind: "set", level: "warning", title: "goal-loop", message: `Goal planner failed (${errorMessage(error).slice(0, 120)}); using the original goal text.` })
        return undefined
      } finally {
        // Lift the check-in suppression whether the planner landed, failed or was interrupted. A successful arm
        // replaces the runtime anyway; a failed plan restores the still-live wait's schedule.
        controller().endPlanning(sessionID)
      }
    }

  /**
   * The single arming path. Distil only when the raw body needs it, then use that one text for both the kickoff
   * and the condition. The requester's words survive as one provenance line, never as a competing channel.
   */
  const arm = async (input: ArmInput): Promise<{ text: string; status: string }> => {
    const planned = needsDistillation(input.raw) ? await planGoal(input.sessionID, input.raw) : undefined
    const text = (planned?.text ?? input.raw).trim()
    if (planned) armedPlanScopes.set(input.sessionID, { condition: text, scope: planned.scope })
    else armedPlanScopes.delete(input.sessionID)
    const provenance = provenanceLine(text, input.raw)
    if (input.admitted) {
      // The host is already admitting the user's prompt: replace its text with the distilled kickoff before the
      // record is armed, so the first turn the model sees and the condition the judge reads are the same words.
      input.setKickoff?.([text, provenance].filter(Boolean).join("\n"))
      const record = await controller().armFromPrompt({
        sessionID: input.sessionID,
        condition: text,
        ...(input.maxLoops !== undefined ? { maxLoops: input.maxLoops } : {}),
        ...(input.invalidCount !== undefined ? { invalidCount: input.invalidCount } : {}),
      })
      return { text, status: record.status }
    }
    const dispatch = input.dispatch ?? ((args: Parameters<GoalController["command"]>[0]) => controller().command(args))
    await dispatch({
      sessionID: input.sessionID,
      text: input.raw, // command classification only; the condition below is the single source of truth
      condition: text,
      provenance,
      delivery: input.delivery ?? "steer",
      loop: input.loop,
      planned: true,
      ...(input.files ? { files: input.files } : {}),
      ...(input.agents ? { agents: input.agents } : {}),
      ...(input.skills ? { skills: input.skills } : {}),
    })
    return { text, status: "active" }
  }

  return { evaluatorChildren, plannerChildren, plannerChildByEvaluator, seenBackgroundResults, isPluginReport, isInjectedPrompt, spawnEvaluator, evaluatorContext, nativeVerdict, sessionModel, planGoal, armedPlanScopes, arm }
}
