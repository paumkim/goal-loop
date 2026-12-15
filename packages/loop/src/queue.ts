// Append-only event log for the loop queue.
//
// One JSON line per event. The last event for a goal id wins; line order is
// authoritative. This is the single source of truth shared by the worker
// (parent session), the planner (general subagent) and a heartbeat tick.
//
// Concurrent writers only append. Every read-check-append pair goes through a
// short directory lock (`<queue>.lock`) so two writers cannot both observe
// `queued` and both dispatch the same goal: append-only alone is not atomic,
// because a check-then-append is a race. A crash leaves only the lock file,
// which the next writer reclaims once it is stale.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, openSync, closeSync, readSync, unlinkSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { errorText } from "./errors.ts";
import { safeHead } from "./text.ts";

export type GoalState = "queued" | "active" | "done" | "dropped" | "planner" | "stopped";

export interface Event {
  id: string;
  text: string;
  state: GoalState;
  at: number;
  reason?: string;
  summary?: string;
  worker?: string;
  /** Sentinel-only (DONE_TALLY_ID): completed goals this record stands for after compact trimmed theirs. */
  completed?: number;
}

export type Goal = Event;

/** Every state a writer can append; `load` rejects anything else as shape-invalid. */
const GOAL_STATES: ReadonlySet<string> = new Set(["queued", "active", "done", "dropped", "planner", "stopped"]);

/** Sentinel id for the stop marker. Never a real goal: goalId() is a hex content hash. */
export const STOP_ID = "__loop_stopped__";

/** Sentinel id for the compact tally. Never a real goal, for the same reason as STOP_ID. */
export const DONE_TALLY_ID = "__loop_done_tally__";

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
  } catch (error) {
    // Only a genuinely absent queue file is an empty queue. Any other read failure (a directory
    // in its place, a permission error) must surface instead of reading as "no goals": callers
    // would otherwise dispatch on a phantom-empty queue, report zeroed status, and never learn
    // why. Corrupt lines inside a readable file still skip in `load` below.
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return "";
    throw new Error(`loop queue: could not read queue at ${path}: ${errorText(error)}`, { cause: error });
  }
}

/** Shape gate for one parsed queue line: every writer above appends the full Event shape, so a parseable line missing `text`/`at`, with an unknown `state`, or with a non-string optional field is corruption, not a goal — skipping it keeps the last valid event for its id instead of dispatching undefined text or sorting by NaN. */
function isEvent(value: unknown): value is Event {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  return (
    typeof e.id === "string" && e.id !== "" &&
    typeof e.text === "string" &&
    typeof e.state === "string" && GOAL_STATES.has(e.state) &&
    typeof e.at === "number" && Number.isFinite(e.at) &&
    (e.reason === undefined || typeof e.reason === "string") &&
    (e.summary === undefined || typeof e.summary === "string") &&
    (e.worker === undefined || typeof e.worker === "string") &&
    (e.completed === undefined || (typeof e.completed === "number" && Number.isFinite(e.completed) && e.completed >= 0))
  );
}

/** Corrupt-line warnings already emitted, keyed by path + reason + line: `load` runs on every tick, so each distinct corrupt line warns once per process instead of once per read. */
const corruptLineWarned = new Set<string>();

function warnCorruptLine(path: string, line: string, reason: string): void {
  const key = `${path} ${reason} ${line}`;
  if (corruptLineWarned.has(key)) return;
  corruptLineWarned.add(key);
  try {
    console.warn(`loop queue: skipping ${reason} line in ${path}: ${safeHead(line, 120)}`);
  } catch {
    /* logging is best-effort: a throwing logger must not break the read */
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
      warnCorruptLine(path, line, "unparseable"); // corrupt line: skip, never crash — but leave a trace
      continue;
    }
    if (!isEvent(e)) {
      warnCorruptLine(path, line, "shape-invalid");
      continue;
    }
    latest.set(e.id, e); // last event for an id wins
  }
  return [...latest.values()];
}

/** True when the file's last byte is not "\n" — a crash mid-append left a torn last line. The next
 *  JSONL append must separate first, or the new event glues onto the torn line and is lost with it
 *  (a queued goal reads as absent; a `stopped`/`done` marker never lands). Missing/empty needs no
 *  separator; any other probe failure also reads as none so the append itself surfaces it as before. */
function tailNeedsSeparator(path: string): boolean {
  let handle: number | undefined;
  try {
    handle = openSync(path, "r");
    const size = statSync(path).size;
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    readSync(handle, last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } catch {
    return false;
  } finally {
    if (handle !== undefined) {
      try { closeSync(handle); } catch { /* probe close failure never blocks the append */ }
    }
  }
}

export function append(path: string, ev: Event): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, (tailNeedsSeparator(path) ? "\n" : "") + JSON.stringify(ev) + "\n");
}

function sleepMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* no Atomics here: fall through to a tight retry */
  }
}

/** Run `fn` holding an exclusive lock on the queue. Cross-process safe via an atomic `open(..., "wx")`.
 *  On timeout against a genuinely held lock the caller proceeds unlocked rather than deadlocking;
 *  the lock is reclaimed if a crashed writer left it behind. Only `EEXIST` from the exclusive open
 *  is contention: any other failure to create the lock (unwritable or looped lock path, a queue
 *  directory that cannot be created) fails loudly instead of silently running unlocked, where two
 *  writers could both dispatch the same goal. */
function withLock<T>(path: string, fn: () => T, timeoutMs = 5_000): T {
  const lockPath = `${path}.lock`;
  const start = Date.now();
  let handle: number | undefined;
  const lockFailure = (error: unknown): Error =>
    new Error(`loop queue: could not acquire lock at ${lockPath}: ${errorText(error)}`, { cause: error });
  for (;;) {
    try {
      mkdirSync(dirname(path), { recursive: true });
    } catch (error) {
      throw lockFailure(error);
    }
    try {
      handle = openSync(lockPath, "wx");
      break;
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== "EEXIST") throw lockFailure(error);
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 15_000) {
          unlinkSync(lockPath); // stale lock from a crashed writer
          continue;
        }
      } catch (holderError) {
        // ENOENT/ENOTDIR: released between the failed open and this stat; retry at once.
        // Anything else (ELOOP/EACCES on the lock) leaves the holder unknown, and proceeding
        // unlocked after the timeout would break the mutual exclusion this lock exists for.
        const holderCode = (holderError as { code?: unknown } | null)?.code;
        if (holderCode === "ENOENT" || holderCode === "ENOTDIR") continue;
        throw lockFailure(holderError);
      }
      if (Date.now() - start >= timeoutMs) break;
      sleepMs(2);
    }
  }
  try {
    return fn();
  } finally {
    // Only a caller that opened the lock owns the file. The timeout path proceeds unlocked by
    // design, so it must not unlink the live holder's lock: doing so would let a third writer into
    // the critical section while the holder is still running.
    if (handle !== undefined) {
      try { closeSync(handle); } catch { /* already closed */ }
      try { unlinkSync(lockPath); } catch { /* already gone */ }
    }
  }
}

export function addGoal(path: string, text: string, now: number): { id: string; added: boolean } {
  const id = goalId(text);
  return withLock(path, () => {
    const existing = load(path).find((g) => g.id === id);
    if (existing && existing.state !== "dropped") return { id, added: false };
    append(path, { id, text, state: "queued", at: now });
    return { id, added: true };
  });
}

/** Strict FIFO: the queued goal with the earliest `at`. A stale requeue sorts by its requeue time. */
export function nextQueued(path: string): Goal | undefined {
  return load(path)
    .filter((g) => g.state === "queued")
    .sort((a, b) => a.at - b.at)[0];
}

/** Earliest active goal by `at`, like `nextQueued`'s FIFO: `load` order is first-seen, not activation order. */
export function activeGoal(path: string): Goal | undefined {
  return load(path)
    .filter((g) => g.state === "active")
    .sort((a, b) => a.at - b.at)[0];
}

/** Completed total a tally sentinel stands for; a bare sentinel (no `completed`) stands for one. */
function tallyOf(g: Goal): number {
  return g.completed === undefined ? 1 : Math.max(0, Math.floor(g.completed));
}

export function count(path: string, state: GoalState): number {
  // The tally sentinel stands for every done record compact trimmed, so as a
  // done goal it contributes its preserved total rather than one — that is
  // what keeps the engine's maxLoops completion count invariant under compact.
  return load(path).reduce(
    (n, g) => n + (g.state === state ? (state === "done" && g.id === DONE_TALLY_ID ? tallyOf(g) : 1) : 0),
    0,
  );
}

export function markActive(path: string, id: string, now: number, worker: string): boolean {
  return withLock(path, () => {
    const g = load(path).find((x) => x.id === id);
    if (!g || g.state !== "queued") return false; // re-verify inside the lock: no double dispatch
    append(path, { id, text: g.text, state: "active", at: now, worker });
    return true;
  });
}

export function markDone(path: string, id: string, now: number, summary?: string): boolean {
  return withLock(path, () => {
    const g = load(path).find((x) => x.id === id);
    if (!g || g.state !== "active") return false;
    append(path, { id, text: g.text, state: "done", at: now, summary });
    return true;
  });
}

/**
 * Drop one pending goal (queued or active) by id. Returns whether anything was dropped.
 * Terminal goals are never rewritten: a done goal's `dropped` event would lower the completed
 * count below `maxLoops` and reopen a completed loop, and dropping the stop marker would
 * un-stop a stopped one. Both stay closed until `reset`/`start`, as the README promises.
 */
export function drop(path: string, id: string, now: number, reason: string): boolean {
  return withLock(path, () => {
    const g = load(path).find((x) => x.id === id);
    if (!g || (g.state !== "queued" && g.state !== "active")) return false;
    append(path, { id, text: g.text, state: "dropped", at: now, reason });
    return true;
  });
}

/** Roll an active goal back to queued (e.g. a dispatch that failed after markActive). */
export function requeue(path: string, id: string, now: number, reason: string): void {
  withLock(path, () => {
    const g = load(path).find((x) => x.id === id);
    if (g && g.state === "active") append(path, { id, text: g.text, state: "queued", at: now, reason });
  });
}

/** Begin a fresh loop: drop every prior event (including a stop marker) so the tally starts at zero. */
export function reset(path: string): void {
  withLock(path, () => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  });
}

export function requeueStale(path: string, now: number, ttlMs: number): string[] {
  return withLock(path, () => {
    const stale = load(path).filter((g) => g.state === "active" && now - g.at > ttlMs);
    for (const g of stale) append(path, { id: g.id, text: g.text, state: "queued", at: now, reason: "stale" });
    return stale.map((g) => g.id);
  });
}

export function lastPlan(path: string): number {
  const plans = load(path).filter((g) => g.state === "planner");
  return plans.length ? Math.max(...plans.map((p) => p.at)) : 0;
}

export function notePlan(path: string, now: number): void {
  withLock(path, () => append(path, { id: `plan-${now}`, text: "planner spawned", state: "planner", at: now }));
}

/** True once the loop has been stopped and not since restarted. */
export function isStopped(path: string): boolean {
  return load(path).some((g) => g.id === STOP_ID && g.state === "stopped");
}

/** Stop the loop: drop everything still pending and leave a marker the engine reads as `complete`. */
export function stop(path: string, now: number, reason = "stopped"): void {
  withLock(path, () => {
    for (const g of load(path)) {
      if (g.state === "queued" || g.state === "active") {
        append(path, { id: g.id, text: g.text, state: "dropped", at: now, reason });
      }
    }
    append(path, { id: STOP_ID, text: "loop stopped", state: "stopped", at: now, reason });
  });
}

export function compact(path: string, maxDone: number): { kept: number; removed: number } {
  return withLock(path, () => {
    const goals = load(path);
    const prior = goals.find((g) => g.id === DONE_TALLY_ID);
    const priorTally = prior?.state === "done" ? tallyOf(prior) : 0;
    const doneGoals = goals.filter((g) => g.state === "done" && g.id !== DONE_TALLY_ID);
    // `slice(-0)` returns the whole input, so a zero cap needs its own arm: maxDone is a maximum,
    // and 0 means keep no completed goals. A negative cap clamps to 0 instead of keeping all but N;
    // a non-finite cap stays unbounded, as before, so a malformed value cannot wipe the history.
    const keepDone = Number.isFinite(maxDone) ? Math.max(0, Math.floor(maxDone)) : doneGoals.length;
    // `load` returns first-seen order, so keep the most recently finished by `at`, not by position.
    const doneIds = new Set((keepDone === 0 ? [] : doneGoals.sort((a, b) => a.at - b.at).slice(-keepDone)).map((g) => g.id));
    // Same by-`at` rule as done goals (and `lastPlan`): keep the most recent planner marker, not the last first-seen.
    const planIds = new Set(goals.filter((g) => g.state === "planner").sort((a, b) => a.at - b.at).slice(-1).map((g) => g.id));
    const keep = goals.filter(
      (g) => g.id !== DONE_TALLY_ID && (g.state !== "done" || doneIds.has(g.id)) && (g.state !== "planner" || planIds.has(g.id)),
    );
    // Trimming done records must not lower the completed tally: completion is
    // derived from count("done"), so a dropping count would reopen a loop the
    // hard maxLoops cap had closed — the same hole `drop` refuses above. The
    // removed records fold into one tally sentinel (like STOP_ID, bookkeeping,
    // not a goal), so count("done") is invariant under compact.
    const tally = priorTally + (doneGoals.length - keep.filter((g) => g.state === "done").length);
    const tallyEvent: Event | undefined = tally > 0 ? {
      id: DONE_TALLY_ID,
      text: `compacted completions (${tally})`,
      state: "done",
      at: goals.reduce((m, g) => Math.max(m, g.at), 0),
      completed: tally,
    } : undefined;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, [...keep, ...(tallyEvent ? [tallyEvent] : [])].map((g) => JSON.stringify(g) + "\n").join(""));
    // kept/removed count real goals; the sentinel is rewritten bookkeeping, not a kept goal.
    return { kept: keep.length, removed: goals.length - (prior ? 1 : 0) - keep.length };
  });
}

export const Q = {
  load, addGoal, nextQueued, activeGoal, count, markActive, markDone, drop, reset,
  requeueStale, lastPlan, notePlan, compact, append, goalId, requeue, isStopped, stop, STOP_ID, DONE_TALLY_ID,
};
