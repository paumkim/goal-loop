/**
 * Hook-mode goal state: one JSON file per harness under
 * `<dir>/.goal-loop/harness/<id>-state.json` (the documented layout in
 * docs/harness-providers.md). Written atomically (temp + rename)
 * because a hook process can be killed mid-write. State is project data,
 * deliberately not a second registry: no daemon, no lock server. Reads
 * fall back to the pre-rename `<id>.json` name when the canonical file is
 * absent, so a goal armed before the rename still loads; writes and
 * clears always use the canonical name (clear removes both).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessId } from "./types.ts";

export const DEFAULT_MAX_CONTINUATIONS = 8;

export interface HarnessGoalState {
  readonly condition: string;
  readonly continuations: number;
  readonly maxContinuations: number;
  /** Set when the loop paused itself (cap or unreadable verdict); a paused goal allows stops. */
  readonly paused?: string;
  readonly lastReason?: string;
  readonly updatedAt: string;
}

export function statePath(dir: string, id: HarnessId): string {
  return join(dir, ".goal-loop", "harness", `${id}-state.json`);
}

/** Pre-rename state name; read-only fallback so armed goals survive the canonical rename. */
function legacyStatePath(dir: string, id: HarnessId): string {
  return join(dir, ".goal-loop", "harness", `${id}.json`);
}

/** Load state; a missing or malformed file reads as no state (allow-stop), never as a goal. */
export function loadState(dir: string, id: HarnessId): HarnessGoalState | undefined {
  const canonical = statePath(dir, id);
  const path = existsSync(canonical) || !existsSync(legacyStatePath(dir, id)) ? canonical : legacyStatePath(dir, id);
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    if (typeof record.condition !== "string" || !record.condition.trim()) return undefined;
    return {
      condition: record.condition,
      continuations: typeof record.continuations === "number" && Number.isFinite(record.continuations) && record.continuations > 0 ? Math.floor(record.continuations) : 0,
      maxContinuations: typeof record.maxContinuations === "number" && Number.isFinite(record.maxContinuations) && record.maxContinuations > 0 ? Math.max(1, Math.floor(record.maxContinuations)) : DEFAULT_MAX_CONTINUATIONS,
      ...(typeof record.paused === "string" ? { paused: record.paused } : {}),
      ...(typeof record.lastReason === "string" ? { lastReason: record.lastReason } : {}),
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
    };
  } catch {
    return undefined;
  }
}

export function saveState(dir: string, id: HarnessId, state: HarnessGoalState): void {
  const path = statePath(dir, id);
  mkdirSync(join(dir, ".goal-loop", "harness"), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

export function clearState(dir: string, id: HarnessId): void {
  for (const path of [statePath(dir, id), legacyStatePath(dir, id)]) {
    try {
      unlinkSync(path);
    } catch {
      // Already gone: clearing is idempotent.
    }
  }
}

export function armState(dir: string, id: HarnessId, condition: string, maxContinuations: number, now: () => number): HarnessGoalState {
  const state: HarnessGoalState = {
    condition,
    continuations: 0,
    maxContinuations,
    updatedAt: new Date(now()).toISOString(),
  };
  saveState(dir, id, state);
  return state;
}
