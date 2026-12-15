import type { GoalConfig } from "../core/foundation/config.ts"
import { safeCutIndex } from "../core/foundation/text-boundary.ts"
import {
  evaluateIndependently,
  REPAIR,
  STRICT_REPAIR,
  type EvaluationFacts,
} from "../core/prompts.ts"
import { renderTranscript } from "../core/judging/transcript.ts"
import type { CommitPolicy, ModelRef } from "../core/foundation/types.ts"
import { parseVerdict } from "../core/judging/verdict.ts"
import { isUsageLimitError, errorMessage, errorSignature } from "../core/errors/index.ts"
import type { EvaluationRequest, EvaluationResult, EvaluatorPort, Logger } from "./ports.ts"
import { truncate } from "../core/ui/format.ts"

interface EvaluatorDeps {
  /**
   * The verdict from the harness's `evaluator` subagent child for this turn: it builds the rubric, runs the child
   * and parses its text through the authoritative contract guard. The child is parented to the working session and
   * reused for every verdict, so no new top-level session is created. No worker delegation.
   */
  nativeVerdict?(sessionID: string, signal: AbortSignal, turn: number, ownerInFlight: boolean): Promise<EvaluationResult | undefined>
  /** Generation on a specific model. The host runs it on the same reused evaluator subagent child of `sessionID`. */
  modelGenerate(sessionID: string, model: ModelRef, prompt: string, signal: AbortSignal): Promise<string>
  /** Current model-visible context of a session (post-compaction). */
  context(sessionID: string, signal: AbortSignal): Promise<readonly unknown[]>
  /**
   * Resolve the parent session's current active model from the host (`ctx.session.get(...).model`). Optional
   * so legacy callers/tests — which only use pinned or session mode — need not supply it. Used only when
   * `config.inheritModel` is true; resolution is per generation so a mid-goal model switch is followed.
   */
  sessionModel?(sessionID: string, signal: AbortSignal): Promise<ModelRef | undefined>
}

export class EvaluationError extends Error {
  override readonly name: string = "EvaluationError"
}

/**
 * One generation outlived its per-attempt budget, or the SDK ignored the abort signal. Named so the
 * controller's retry notice reads "evaluator timed out after Ns" instead of a bare unreadable verdict,
 * and so a slow link retries with bounded backoff rather than hanging or failing as a parse error.
 */
export class EvaluationTimeoutError extends EvaluationError {
  override readonly name = "EvaluationTimeoutError"
}

/**
 * The worker's native `evaluator` report could not be read as this turn's verdict (failed read, foreign
 * contract, or unreadable body). Deliberately distinct from a real `not_met`: re-activating the worker cannot repair
 * a bad report, and fail-closing into the normal continuation path spun the goal in a wake→delegate→garbage loop.
 * The controller pauses on this error so the run stops with a diagnostic and a message can resume it.
 */
export class EvaluatorVerdictError extends EvaluationError {
  override readonly name = "EvaluatorVerdictError"
}

/**
 * The judge child was cancelled (or its session deleted) before it returned this turn's verdict — e.g. the
 * user pressed esc in the terminal's subagents view. A cancelled verdict is neither a bad report nor a
 * provider fault: retrying spawns a judge the user just stopped, and swallowing it left the goal evaluating
 * forever (the pill stuck on "goal checking"). The controller pauses the goal so the state converges with
 * one resumable diagnostic instead of a hang.
 */
export class EvaluationCancelledError extends EvaluationError {
  override readonly name = "EvaluationCancelledError"
}

/**
 * Evaluates a goal condition after each turn.
 *
 * Both modes produce the verdict in a real child turn of the plugin's `evaluator` agent (native delegation shape).
 * `session` mode embeds a newest-first digest of the live parent transcript in the child prompt, so the evaluator sees
 * full-fidelity evidence. `independent` mode builds the digest here and sends it to a pinned/inherited model, so
 * completion can be judged by a model other than the one doing the work. Independent failures fall back to session
 * mode once.
 */
export class Evaluator implements EvaluatorPort {
  private readonly inflight = new Map<string, number>()

  constructor(
    private readonly deps: EvaluatorDeps,
    private readonly config: GoalConfig["evaluator"],
    private readonly commit: CommitPolicy,
    private readonly log: Logger,
  ) {}

  /** In-flight contention flag consumed by the transcript hook; the judge now owns its own lifetime, so nothing here claims it. */
  isEvaluating(sessionID: string) {
    return (this.inflight.get(sessionID) ?? 0) > 0
  }

  /**
   * Judge a turn from the harness's evaluator subagent child only — no legacy fresh-session
   * generation path (that auxiliary call hit the free-tier gate). An unreadable/foreign/failed verdict throws
   * `EvaluatorVerdictError` so the controller pauses instead of re-arming the worker into a loop it cannot break;
   * a turn with no verdict at all still fails closed to `not_met`, giving the worker one more chance. In opt-in
   * `consensus: 2` mode a child `met` is not accepted until a second vote from the independent model also rules
   * `met`; any disagreement or dead second vote fails closed to `not_met`.
   */
  async evaluate(request: EvaluationRequest): Promise<EvaluationResult> {
    const signal = request.signal
    // The removed verdict budget used to reject here for an already-aborted caller. Keep that fail-fast
    // contract at the port boundary: an interrupted session must not prompt a judge that cannot land.
    if (signal.aborted) throw new EvaluationError("evaluation aborted before the verdict completed")
    // The harness's judge child is the only per-turn evaluator. An auxiliary generate call hit the
    // account-level free-tier gate (429), so it is no longer a verdict path. An unreadable/foreign/failed verdict
    // throws so the controller pauses the goal (no usable verdict to act on); a quota error is rethrown so the
    // controller pauses on the same recoverable basis. Neither returns a `not_met` that would dispatch another
    // worker turn against a judge it cannot repair — that was the loop. No verdict at all still fails closed so
    // the next turn can be judged.
    if (!this.deps.nativeVerdict) {
      return { verdict: "not_met", reason: "no usable verdict from the evaluator child; continuing" }
    }
    let result: EvaluationResult | undefined
    try {
      // The native verdict owns its own lifetime: the harness parks the wait on the judge child's
      // terminal event. A timer here would cut that child flow off and discard the verdict, so only the
      // caller's signal (user interrupt / session teardown) can end this wait. Other generation steps
      // still use their own budgets; this one is deliberately event-driven.
      result = await this.deps.nativeVerdict!(request.sessionID, signal, request.turn, request.ownerInFlight)
    } catch (error) {
      // An aborted caller, a quota failure or a cancelled judge child propagates unchanged. Every other
      // failure is an unreadable report: fail closed with a diagnostic instead of a not_met that would
      // re-arm against a broken judge. A cancel must keep its identity so the controller pauses instead of
      // classifying it as an unreadable verdict or retrying a judge the user stopped.
      if (signal.aborted || isUsageLimitError(error) || error instanceof EvaluationTimeoutError || error instanceof EvaluationCancelledError) throw error
      throw new EvaluatorVerdictError(`no usable evaluator subagent verdict: ${truncate(errorMessage(error), 200)}`)
    }
    // Boundary invariant: a verdict that resolves AFTER the caller aborted must not be returned. The pre-await
    // check and the catch's abort rethrow cover the other two windows; this closes the post-await one so a future
    // wait-mechanism refactor cannot silently drop the abort contract again.
    if (signal.aborted) throw new EvaluationError("evaluation aborted after the verdict completed")
    if (!result) {
      return { verdict: "not_met", reason: "no verdict for this turn; continuing" }
    }
    // An abstention is a defer, not a verdict: the gate already decided no judge was spawned. Pass it through
    // untouched so no consensus vote runs and the controller can settle no goal state. Genuine met/not_met
    // results have no abstain field and take the exact paths below.
    if (result.abstain) return result
    if (this.config.consensus !== 2 || result.verdict !== "met") return result
    // Opt-in second vote only — the default verdict path never generates. A separate evaluator model is required;
    // with the inherit sentinel both votes share the parent model (see docs/config.html).
    try {
      const model = await this.resolveModel(request.sessionID, signal)
      if (!model) throw new EvaluationError("independent model not available for consensus; pin evaluator.model or use the inherit sentinel")
      const facts = { turn: request.turn, elapsedMs: request.elapsedMs, ...(request.spend ? { spend: request.spend } : {}) }
      const second = await this.independentVerdict(request, facts, signal, model)
      if (second.verdict === "met") return result
      return {
        verdict: "not_met",
        reason: `consensus disagreement: native evaluator ruled met; independent evaluator ruled ${second.verdict}${second.reason ? ` (${second.reason})` : ""}; fail closed — met rejected`,
      }
    } catch (error) {
      if (signal.aborted || isUsageLimitError(error)) throw error
      return { verdict: "not_met", reason: `consensus: independent evaluator failed (${truncate(errorMessage(error), 120)}); fail closed — met rejected` }
    }
  }

  /**
   * Model for a judge generation: the pinned `model` when configured, otherwise — when the `inherit` sentinel is
   * set — the parent session's current model. Called per generation so a mid-goal `/model` switch is followed on the
   * very next generation. A missing or failing host port degrades to `undefined`, which fails a consensus second
   * vote closed; the inherit path itself never hard-fails. The model is resolved exactly once here — the host
   * does not look it up again when it spawns the child.
   */
  private async resolveModel(sessionID: string, signal: AbortSignal): Promise<ModelRef | undefined> {
    const pinned = this.config.model
    if (pinned) return pinned
    const port = this.deps.sessionModel
    if (!this.config.inheritModel || !port) return undefined
    try {
      // The host lookup rides the same native wait as the generation it precedes (caller abort only,
      // unless an explicit timeoutMs ceiling is set): a failure degrades below instead of hard-failing.
      const current = await this.underBudget((s) => port(sessionID, s), signal, "model resolution")
      if (!current) this.log.warn("inherited evaluator model: parent session has no active model")
      return current
    } catch (error) {
      if (signal.aborted) throw error
      this.log.warn("inherited evaluator model unavailable", { error: errorSignature(error) })
      return undefined
    }
  }

  /** Generation closure for a resolved evaluator model; the host runs it on the reused evaluator child. */
  private evaluatorGenerate(model: ModelRef, sessionID: string): (prompt: string, signal: AbortSignal) => Promise<string> {
    return (prompt, signal) => this.deps.modelGenerate(sessionID, model, prompt, signal)
  }

  private async independentVerdict(request: EvaluationRequest, facts: EvaluationFacts, signal: AbortSignal, model: ModelRef): Promise<EvaluationResult> {
    const messages = await this.underBudget((s) => this.deps.context(request.sessionID, s), signal, "transcript read")
    const transcript = renderTranscript(messages, { maxChars: this.config.maxTranscriptChars })
    const prompt = evaluateIndependently(request.condition, facts, transcript, request.commit ?? this.commit)
    return this.ask(this.evaluatorGenerate(model, request.sessionID), prompt, signal)
  }

  /**
   * Runs one generation the way a native OpenCode agent session runs: the reused evaluator child's own
   * terminal event ends the wait, and only the caller's abort (user interrupt / session change) can cut it
   * off — the host provider layer already bounds silence (header/chunk timeouts) and reports it as an
   * execution failure. A positive `evaluator.timeoutMs` opts back into a per-attempt wall-clock ceiling,
   * raced at the app layer because the SDK cannot be trusted to honour the signal on a slow response;
   * escalating attempts each get a fresh ceiling instead of sharing one, so a slow first attempt cannot
   * starve or empty-out the repair attempts. A ceiling abort is re-labelled a named
   * `EvaluationTimeoutError`; a caller abort propagates as an abort.
   */
  private async underBudget<T>(run: (signal: AbortSignal) => Promise<T>, caller: AbortSignal, scope: string): Promise<T> {
    const timeoutMs = this.config.timeoutMs
    const budget = timeoutMs > 0 ? AbortSignal.timeout(Math.min(timeoutMs, 2_147_483_647)) : undefined // clamp: delays overflow above 2^31-1 (Node throws)
    const describe = () => `evaluator timed out after ${Math.round(timeoutMs / 1_000)}s (${scope})`
    if (caller.aborted) throw new EvaluationError(`evaluation aborted before the ${scope} completed`)
    const signal = budget ? AbortSignal.any([caller, budget]) : caller
    return await new Promise<T>((resolve, reject) => {
      let settled = false
      const settle = (fn: () => void) => {
        if (settled) return
        settled = true
        signal.removeEventListener("abort", onAbort)
        fn()
      }
      const onAbort = () => {
        if (caller.aborted) settle(() => reject(new EvaluationError(`evaluation aborted during the ${scope}`)))
        else settle(() => reject(new EvaluationTimeoutError(describe())))
      }
      signal.addEventListener("abort", onAbort)
      run(signal).then(
        (value) => settle(() => resolve(value)),
        (error) => settle(() => {
          // A rejection that lands at/after the ceiling fired is the timeout, whatever shape the SDK throws
          // (an AbortError, or an empty-text resolution turned into an error upstream). Name it as one.
          if (budget?.aborted && !caller.aborted) reject(new EvaluationTimeoutError(describe()))
          else reject(error)
        }),
      )
    })
  }

  private async ask(generate: (prompt: string, signal: AbortSignal) => Promise<string>, prompt: string, caller: AbortSignal): Promise<EvaluationResult> {
    // Escalating retries: the second generation repeats the prompt plus REPAIR; the third adds
    // STRICT_REPAIR, which forbids tools and other text. An empty answer usually means the model
    // tried to call a tool, so the strict retry is the usual fix. Each attempt gets its own budget.
    const attempts = [prompt, `${prompt}\n\n${REPAIR}`, `${prompt}\n\n${STRICT_REPAIR}`]
    let text = ""
    for (const [index, next] of attempts.entries()) {
      text = await this.underBudget((signal) => generate(next, signal), caller, `attempt ${index + 1}/${attempts.length}`)
      const parsed = parseVerdict(text)
      if (parsed) return parsed
      // Never fail silently: every unreadable reply (especially an empty one) is recorded with its raw text so the
      // operator can see whether the evaluator emitted a tool call / reasoning with no text, garbage, or a truncated
      // verdict. The host strips tools from evaluator generations (see src/index.ts · generate hook); a bare "" here
      // means the provider still produced no text and is a provider/quirk to investigate, not a retry to hide.
      this.log.warn("evaluator reply unreadable; escalating", {
        attempt: index + 1,
        of: attempts.length,
        chars: text.length,
        preview: truncate(text, 200),
      })
      // An empty (or unreadable) reply escalates; only a genuine timeout/abort leaves this loop early.
    }
    throw new EvaluationError(
      `unreadable verdict after ${attempts.length} attempts: ${JSON.stringify(text.slice(0, safeCutIndex(text, 200)))} (no text event in the evaluator reply — usually a tool call or reasoning-only response; evaluator requests are sent toolless)`,
    )
  }
}
