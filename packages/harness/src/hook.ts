/**
 * The shared turn-end hook handler (Tier B): Claude Code and Codex Stop
 * hooks land here. Reads the harness's stdin JSON, loads the armed goal
 * state, judges the last assistant message with one headless evaluator
 * generation, and renders allow/continue in the provider's dialect.
 * Fail-closed rules: no state -> allow; unreadable verdict -> pause the
 * goal and allow; continuation cap -> pause and allow. The handler never
 * blocks a stop twice on the same evidence without a fresh verdict.
 */
import type { GenerateFn, HarnessProvider } from "./types.ts";
import { clearState, loadState, saveState, type HarnessGoalState } from "./state.ts";
import { continuationReason, evaluatorPrompt, parseVerdict } from "./verdict.ts";
import { isGoalLoopStopped } from "./run-state.ts";
import { errorText } from "./errors.ts";

export type HookOutcome =
  | "no-state"
  | "allow-stopped"
  | "allow-met"
  | "allow-impossible"
  | "continue"
  | "allow-cap"
  | "allow-unreadable"
  | "allow-paused";

export interface HookResult {
  readonly stdout: string;
  readonly outcome: HookOutcome;
}

export interface HookDeps {
  readonly generate: GenerateFn;
  readonly now?: () => number;
}

function lastAssistantMessage(payload: Record<string, unknown>): string {
  const direct = payload.last_assistant_message;
  if (typeof direct === "string") return direct;
  const message = payload.message;
  if (message && typeof message === "object" && !Array.isArray(message)) {
    const record = message as Record<string, unknown>;
    const content = record.content;
    if (Array.isArray(content)) {
      return content
        .filter((b) => b && typeof b === "object" && (b as Record<string, unknown>).type === "text")
        .map((b) => String((b as Record<string, unknown>).text ?? ""))
        .join("");
    }
    if (typeof content === "string") return content;
  }
  return "";
}

export async function handleStopHook(input: {
  readonly provider: HarnessProvider;
  readonly dir: string;
  readonly stdinText: string;
  readonly deps: HookDeps;
}): Promise<HookResult> {
  const { provider, dir, deps } = input;
  const now = deps.now ?? Date.now;
  const allow = (outcome: HookOutcome): HookResult => ({ stdout: provider.renderStopDecision({ action: "allow" }), outcome });

  // `goal-loop stop` means no goal-loop work at all: allow the stop without spending an evaluator
  // generation. Armed state stays on disk, so `goal-loop start` resumes the goal on the next turn.
  if (isGoalLoopStopped(dir)) return allow("allow-stopped");

  const state = loadState(dir, provider.id);
  if (!state) return allow("no-state");
  if (state.paused) return allow("allow-paused");

  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(input.stdinText);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
  } catch {
    // A non-JSON payload carries no evidence; the verdict below abstains unreadable and pauses.
  }
  const evidence = lastAssistantMessage(payload);

  let verdictText: string;
  try {
    verdictText = await deps.generate(provider, {
      prompt: evaluatorPrompt(state.condition, evidence),
      cwd: dir,
      noTools: true,
    });
  } catch (error) {
    const reason = `evaluator generation failed: ${errorText(error)}`;
    saveState(dir, provider.id, { ...state, paused: reason, lastReason: reason, updatedAt: new Date(now()).toISOString() });
    return allow("allow-unreadable");
  }

  const verdict = parseVerdict(verdictText);
  if (verdict.verdict === "unreadable") {
    const reason = `evaluator reply unreadable (${verdict.reason}); goal paused`;
    saveState(dir, provider.id, { ...state, paused: reason, lastReason: reason, updatedAt: new Date(now()).toISOString() });
    return allow("allow-unreadable");
  }
  if (verdict.verdict === "met") {
    clearState(dir, provider.id);
    return allow("allow-met");
  }
  if (verdict.verdict === "impossible") {
    clearState(dir, provider.id);
    return allow("allow-impossible");
  }
  const continuations = state.continuations + 1;
  if (continuations > state.maxContinuations) {
    const reason = `continuation cap ${state.maxContinuations} reached (last verdict: ${verdict.reason}); goal paused`;
    saveState(dir, provider.id, { ...state, continuations, paused: reason, lastReason: verdict.reason, updatedAt: new Date(now()).toISOString() });
    return allow("allow-cap");
  }
  const next: HarnessGoalState = { ...state, continuations, lastReason: verdict.reason, updatedAt: new Date(now()).toISOString() };
  saveState(dir, provider.id, next);
  return {
    stdout: provider.renderStopDecision({ action: "continue", reason: continuationReason(state.condition, verdict.reason, continuations) }),
    outcome: "continue",
  };
}
