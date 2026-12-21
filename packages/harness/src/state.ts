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
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessId } from "./types.ts";
import { assertProjectPathContained } from "./project-path-containment.ts";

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

/** Fold a counter to a usable bound: only finite positive counts survive (floored), anything else is 0. */
function foldContinuations(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** Fold a continuation cap likewise; an unusable cap falls back to the default so the cap cannot vanish. */
function foldMaxContinuations(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.max(1, Math.floor(value)) : DEFAULT_MAX_CONTINUATIONS;
}

/** Load state; a missing or malformed file reads as no state (allow-stop), never as a goal. */
export function loadState(dir: string, id: HarnessId): HarnessGoalState | undefined {
  const canonical = statePath(dir, id);
  const legacy = legacyStatePath(dir, id);
  assertProjectPathContained(dir, canonical);
  const canonicalExists = existsSync(canonical);
  let path = canonical;
  if (!canonicalExists) {
    assertProjectPathContained(dir, legacy);
    if (existsSync(legacy)) path = legacy;
  }
  if (!existsSync(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    if (typeof record.condition !== "string" || !record.condition.trim()) return undefined;
    return {
      condition: record.condition,
      continuations: foldContinuations(record.continuations),
      maxContinuations: foldMaxContinuations(record.maxContinuations),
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
  const directory = join(dir, ".goal-loop", "harness");
  const tmp = `${path}.tmp-${process.pid}`;
  assertProjectPathContained(dir, directory);
  assertProjectPathContained(dir, path);
  assertProjectPathContained(dir, tmp);
  mkdirSync(directory, { recursive: true });
  // Writers fold like readers: a caller-supplied Infinity/-100 must not persist a cap the reader then has to rescue.
  const safe: HarnessGoalState = { ...state, continuations: foldContinuations(state.continuations), maxContinuations: foldMaxContinuations(state.maxContinuations) };
  writeFileSync(tmp, `${JSON.stringify(safe, null, 2)}\n`, "utf8");
  assertProjectPathContained(dir, path);
  renameSync(tmp, path);
}

export function clearState(dir: string, id: HarnessId): void {
  const paths = [statePath(dir, id), legacyStatePath(dir, id)];
  // Validate both before the first removal so a later unsafe path cannot cause a partial clear.
  for (const path of paths) assertProjectPathContained(dir, path);
  // force ignores only missing paths; other removal failures still throw.
  for (const path of paths) {
    rmSync(path, { force: true });
  }
}

export function armState(dir: string, id: HarnessId, condition: string, maxContinuations: number, now: () => number): HarnessGoalState {
  const state: HarnessGoalState = {
    condition,
    continuations: 0,
    maxContinuations: foldMaxContinuations(maxContinuations),
    updatedAt: new Date(now()).toISOString(),
  };
  saveState(dir, id, state);
  return state;
}
