// Append-only event log for the loop queue.
//
// One JSON line per event. The last event for a goal id wins; line order is
// authoritative. This is the single source of truth shared by the worker
// (parent session) and the planner (general subagent).
//
// Why an event log instead of a mutable array: concurrent writers only append,
// so there are no locks, no lost updates, and a crash leaves a valid prefix.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";

export type GoalState = "queued" | "active" | "done" | "dropped" | "planner";

export interface Event {
  id: string;
  text: string;
  state: GoalState;
  at: number;
  reason?: string;
  summary?: string;
  worker?: string;
}

export type Goal = Event;

export function goalId(text: string): string {
  // Stable id from content: identical goals dedupe and survive restarts.
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function readRaw(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // missing file = empty queue
  }
}

export function load(path: string): Goal[] {
  const latest = new Map<string, Goal>();
  for (const line of readRaw(path).split("\n")) {
    if (!line.trim()) continue;
    let e: Event;
    try {
      e = JSON.parse(line) as Event;
    } catch {
      continue; // corrupt line: skip, never crash
    }
    if (!e || typeof e.id !== "string" || typeof e.state !== "string") continue;
    latest.set(e.id, e); // last event for an id wins
  }
  return [...latest.values()];
}

export function append(path: string, ev: Event): void {
  appendFileSync(path, JSON.stringify(ev) + "\n");
}

export function addGoal(path: string, text: string, now: number): { id: string; added: boolean } {
  const id = goalId(text);
  const existing = load(path).find((g) => g.id === id);
  if (existing && existing.state !== "dropped") return { id, added: false };
  append(path, { id, text, state: "queued", at: now });
  return { id, added: true };
}

export function nextQueued(path: string): Goal | undefined {
  return load(path).find((g) => g.state === "queued");
}

export function activeGoal(path: string): Goal | undefined {
  return load(path).find((g) => g.state === "active");
}

export function count(path: string, state: GoalState): number {
  return load(path).filter((g) => g.state === state).length;
}

export function markActive(path: string, id: string, now: number, worker: string): boolean {
  const g = load(path).find((x) => x.id === id);
  if (!g || g.state !== "queued") return false;
  append(path, { id, text: g.text, state: "active", at: now, worker });
  return true;
}

export function markDone(path: string, id: string, now: number, summary?: string): boolean {
  const g = load(path).find((x) => x.id === id);
  if (!g || g.state !== "active") return false;
  append(path, { id, text: g.text, state: "done", at: now, summary });
  return true;
}

export function drop(path: string, id: string, now: number, reason: string): void {
  const g = load(path).find((x) => x.id === id);
  if (g) append(path, { id, text: g.text, state: "dropped", at: now, reason });
}

/** Begin a fresh loop: drop every prior event so the completion tally starts at zero. */
export function reset(path: string): void {
  writeFileSync(path, "");
}

export function requeueStale(path: string, now: number, ttlMs: number): string[] {
  const stale = load(path).filter((g) => g.state === "active" && now - g.at > ttlMs);
  for (const g of stale) append(path, { id: g.id, text: g.text, state: "queued", at: now, reason: "stale" });
  return stale.map((g) => g.id);
}

export function lastPlan(path: string): number {
  const plans = load(path).filter((g) => g.state === "planner");
  return plans.length ? Math.max(...plans.map((p) => p.at)) : 0;
}

export function notePlan(path: string, now: number): void {
  append(path, { id: `plan-${now}`, text: "planner spawned", state: "planner", at: now });
}

export function compact(path: string, maxDone: number): { kept: number; removed: number } {
  const goals = load(path);
  const doneIds = new Set(goals.filter((g) => g.state === "done").slice(-maxDone).map((g) => g.id));
  const planIds = new Set(goals.filter((g) => g.state === "planner").slice(-1).map((g) => g.id));
  const keep = goals.filter(
    (g) => (g.state !== "done" || doneIds.has(g.id)) && (g.state !== "planner" || planIds.has(g.id)),
  );
  writeFileSync(path, keep.map((g) => JSON.stringify(g) + "\n").join(""));
  return { kept: keep.length, removed: goals.length - keep.length };
}

export const Q = {
  load, addGoal, nextQueued, activeGoal, count, markActive, markDone, drop, reset,
  requeueStale, lastPlan, notePlan, compact, append, goalId,
};
