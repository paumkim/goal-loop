/**
 * Tier C external driver: the portable goal loop for harnesses without a
 * usable turn-end hook. Each turn is one stateless headless worker
 * generation (condition + last evaluator reason) and one headless evaluator
 * generation (condition + worker text), bounded by maxTurns. Unreadable
 * verdicts count as not_met once, then fail the run — a broken evaluator
 * must not spin forever.
 */
import type { GenerateFn, HarnessProvider } from "./types.ts";
import { evaluatorPrompt, parseVerdict, workerPrompt } from "./verdict.ts";

export type DriverStatus = "met" | "impossible" | "not_met" | "failed";

export interface DriverOutcome {
  readonly status: DriverStatus;
  readonly turns: number;
  readonly reason: string;
}

export interface DriverInput {
  readonly provider: HarnessProvider;
  readonly cwd: string;
  readonly condition: string;
  readonly maxTurns?: number;
  readonly model?: string;
  readonly signal?: AbortSignal;
  readonly generate: GenerateFn;
  readonly onTurn?: (turn: number, workerText: string, reason: string) => void;
}

/** Turns the driver runs when the caller names no usable cap. */
export const DEFAULT_MAX_TURNS = 8;

/**
 * The driver's hard turn bound: a finite, floored cap of at least one, or the default.
 * A caller can hand over NaN (a bad CLI number) or Infinity (1e999): NaN makes every
 * `turn <= maxTurns` comparison false and silently runs zero turns, and Infinity removes the
 * bound entirely, so neither is a usable cap.
 */
const turnCap = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(1, Math.floor(value)) : DEFAULT_MAX_TURNS;

export async function runGoalLoop(input: DriverInput): Promise<DriverOutcome> {
  const maxTurns = turnCap(input.maxTurns);
  let lastReason: string | undefined;
  let unreadableStreak = 0;
  for (let turn = 1; turn <= maxTurns; turn++) {
    if (input.signal?.aborted) return { status: "failed", turns: turn - 1, reason: "driver aborted" };
    let workerText: string;
    try {
      workerText = await input.generate(input.provider, {
        prompt: workerPrompt(input.condition, lastReason),
        cwd: input.cwd,
        ...(input.model ? { model: input.model } : {}),
        noTools: false,
      });
    } catch (error) {
      return { status: "failed", turns: turn - 1, reason: `worker generation failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    let verdictText: string;
    try {
      verdictText = await input.generate(input.provider, {
        prompt: evaluatorPrompt(input.condition, workerText),
        cwd: input.cwd,
        ...(input.model ? { model: input.model } : {}),
        noTools: true,
      });
    } catch (error) {
      return { status: "failed", turns: turn, reason: `evaluator generation failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    const verdict = parseVerdict(verdictText);
    if (verdict.verdict === "unreadable") {
      unreadableStreak++;
      lastReason = `Evaluator reply was unreadable (${verdict.reason}). Reply with a short summary of concrete evidence.`;
      input.onTurn?.(turn, workerText, lastReason);
      if (unreadableStreak >= 2) return { status: "failed", turns: turn, reason: `evaluator unreadable twice: ${verdict.reason}` };
      continue;
    }
    unreadableStreak = 0;
    input.onTurn?.(turn, workerText, verdict.reason);
    if (verdict.verdict === "met") return { status: "met", turns: turn, reason: verdict.reason };
    if (verdict.verdict === "impossible") return { status: "impossible", turns: turn, reason: verdict.reason };
    lastReason = verdict.reason;
  }
  return { status: "not_met", turns: maxTurns, reason: lastReason ?? "turn cap reached" };
}
