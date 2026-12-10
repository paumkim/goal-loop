import { Q, type Goal } from "./queue.ts";

// The only thing this package talks to. Keeping it an interface means the
// decision engine is testable without a live OpenCode server.
export interface OpenCode {
  createChild(parentID: string, agent: string): { id: string };
  prompt(sessionID: string, text: string, delivery: "queue" | "steer"): void;
  sessionExists(sessionID: string): boolean;
}

export interface Config {
  parent: string;           // parent session id (the worker)
  dir: string;              // queue directory
  minQueue: number;         // keep at least this many queued goals
  staleMs: number;          // active older than this = crashed, requeue
  plannerAgent: string;     // built-in agent for the planner child
  planCooldownMs: number;   // min gap between planner spawns
  maxLoops: number;         // completed goals after which the loop closes
  cliPath?: string;         // absolute path to bin/loop.mjs (workers run outside the queue dir)
}

export interface Decision {
  action: "work" | "spawn-planner" | "wait" | "idle" | "complete";
  goal?: Goal;
  reason: string;
}

/** Result of a liveness probe, kept distinct from a plain boolean so a broken `session.list` call is
 *  never silently read as "worker dead" (which would stop dispatch forever). */
type Liveness = "alive" | "dead" | "unknown";

type PlannerOutcome = { spawned: boolean; failure?: string };

/** Decision-reason suffix for a planner stocking attempt: spawned, failed (with the error), or not attempted. */
function plannerSuffix(planner: PlannerOutcome): string {
  return planner.spawned ? "; planner spawned" : planner.failure ? `; planner failed: ${planner.failure}` : "";
}

export class Engine {
  constructor(public cfg: Config, public api: OpenCode, public now: () => number = Date.now) {}

  get queuePath(): string { return `${this.cfg.dir}/queue.jsonl`; }

  /** The command a worker/planner runs to talk back to this queue. Uses the absolute launcher and an
   *  explicit `--dir` so it resolves from a worktree or any cwd, not just where `loop` happens to be on PATH. */
  private command(verb: string): string {
    const cli = this.cfg.cliPath ?? "loop";
    const prog = cli.includes("/") ? `bun "${cli}"` : "loop";
    return `${prog} ${verb} --dir "${this.cfg.dir}"`;
  }

  // One event. Called by the heartbeat automation and by loop done.
  tick(): Decision {
    const p = this.queuePath;
    const t = this.now();
    // A stopped queue is closed until the next `start`/`init`: never re-stock it with planner work.
    if (Q.isStopped(p)) {
      return { action: "complete", reason: "loop stopped" };
    }
    const completed = Q.count(p, "done");
    // The queue engine is bounded: unlike the old evaluator-driven loop it can never snowball.
    // Reaching the cap closes the loop before the planner is stocked or any goal is dispatched.
    if (completed >= this.cfg.maxLoops) {
      return { action: "complete", reason: `maxLoops ${this.cfg.maxLoops} reached; ${completed} completed` };
    }
    const recovered = Q.requeueStale(p, t, this.cfg.staleMs);
    const suffix = recovered.length ? `; recovered=${recovered.length}` : "";
    const active = Q.activeGoal(p);
    const parent = this.parentLiveness();

    // Live active goal = worker busy. Never double-dispatch. Stocking the planner while busy keeps the
    // next goals ready; a planner failure here is non-fatal and never blocks the worker.
    if (active && parent !== "dead") {
      const planner = this.stockPlanner(p, t, completed);
      return { action: "wait", reason: `active ${active.id}; worker ${parent}${plannerSuffix(planner)}${suffix}` };
    }

    // Dead worker: nothing to dispatch to. Goals stay queued for a later live tick.
    if (parent === "dead") {
      return { action: "spawn-planner", reason: `worker dead; queued=${Q.count(p, "queued")}${suffix}` };
    }
    // A failed liveness probe must not dispatch into the unknown nor be mistaken for death.
    if (parent === "unknown") {
      return { action: "wait", reason: `worker existence unknown; queued=${Q.count(p, "queued")}${suffix}` };
    }

    const next = Q.nextQueued(p);
    if (!next) {
      const planner = this.stockPlanner(p, t, completed);
      return planner.spawned
        ? { action: "spawn-planner", reason: `waiting on planner${suffix}` }
        : { action: "idle", reason: `no queued goal${plannerSuffix(planner)}${suffix}` };
    }

    // Dispatch BEFORE any planner work and BEFORE returning: a planner failure can never starve the
    // worker, and the goal is marked active only after the prompt is accepted. A throwing prompt rolls
    // the goal back to `queued` so the next tick retries it instead of leaving a silent dead entry.
    if (!Q.markActive(p, next.id, t, this.cfg.parent)) {
      // Lost a race with another writer (planner add / concurrent tick). Recompute on the next tick.
      return { action: "wait", reason: `lost dispatch race for ${next.id}${suffix}` };
    }
    try {
      this.api.prompt(
        this.cfg.parent,
        `WORK GOAL [${next.id}]: ${next.text}\nWhen done: ${this.command(`done ${next.id} "<summary>"`)}`,
        "queue",
      );
    } catch (error) {
      Q.requeue(p, next.id, t, "dispatch failed");
      throw error;
    }
    // Stock the planner after the worker is fed. Non-fatal.
    const planner = this.stockPlanner(p, t, completed);
    return { action: "work", goal: next, reason: `dispatched ${next.id}${plannerSuffix(planner)}${suffix}` };
  }

  // Called by the worker at the end of a goal. Marks done, then immediately
  // runs a tick so the next goal is queued without waiting for the heartbeat.
  done(id: string, summary: string): Decision {
    if (!Q.markDone(this.queuePath, id, this.now(), summary)) {
      // A wrong or stale id must not stall the conveyor: if any work remains, reconcile with a tick.
      const p = this.queuePath;
      if (!Q.activeGoal(p) && !Q.nextQueued(p)) {
        return { action: "idle", reason: `goal ${id} not active; ignored` };
      }
      const d = this.tick();
      return { ...d, reason: `goal ${id} not active; reconciled: ${d.reason}` };
    }
    return this.tick();
  }

  add(text: string): { id: string; added: boolean } {
    return Q.addGoal(this.queuePath, text, this.now());
  }

  /** One-call replacement for arming a legacy loop: fresh tally, one objective queued, first goal dispatched. */
  start(objective: string): { id: string; decision: Decision } {
    Q.reset(this.queuePath);
    const { id } = this.add(objective);
    return { id, decision: this.tick() };
  }

  status(): Record<string, number | string | boolean> {
    const p = this.queuePath;
    const done = Q.count(p, "done");
    return {
      queued: Q.count(p, "queued"),
      active: Q.count(p, "active"),
      done,
      dropped: Q.count(p, "dropped"),
      planner: Q.count(p, "planner"),
      maxLoops: this.cfg.maxLoops,
      remaining: Math.max(0, this.cfg.maxLoops - done),
      complete: done >= this.cfg.maxLoops,
      stopped: Q.isStopped(p),
      goalFile: p,
    };
  }

  /** Stock the planner when the queue is low. Best-effort: a create/prompt failure never blocks or
   *  crashes dispatch, but it is traced — a fenced warn for heartbeat callers (which discard the
   *  decision) and the failure text in the outcome for CLI/start callers (which print the reason).
   *  Swallowing it silently read as plain "no queued goal"/"waiting" while the queue starved.
   *  A failed attempt still records the plan marker, so `planCooldownMs` bounds retries too:
   *  without it a broken planner is re-spawned on every tick (orphaning a child per attempt
   *  when the prompt is what throws), which is exactly the spawn storm the cooldown exists to stop. */
  private stockPlanner(p: string, t: number, completed: number): PlannerOutcome {
    if (Q.count(p, "queued") >= this.cfg.minQueue) return { spawned: false };
    if (t - Q.lastPlan(p) < this.cfg.planCooldownMs) return { spawned: false };
    try {
      const child = this.api.createChild(this.cfg.parent, this.cfg.plannerAgent);
      this.api.prompt(
        child.id,
        `You are the loop planner. Scan the repo and read ${p}. ` +
        `This loop is bounded to ${this.cfg.maxLoops} completed goals; ${completed} are done. ` +
        `Append up to ${this.cfg.minQueue} concrete, checkable next goals with: ` +
        this.command(`add "<text>"`) + `. ` +
        `Do not restate an existing or completed goal: each new goal must name work absent at HEAD. ` +
        `Reply with a short summary. Do not work the goals yourself.`,
        "steer",
      );
      Q.notePlan(p, t);
      return { spawned: true };
    } catch (error) {
      const failure = error instanceof Error ? error.message : String(error);
      try {
        Q.notePlan(p, t);
      } catch {
        // Cooldown marking is best-effort: a queue-write failure must not break the non-fatal path.
      }
      try {
        console.warn("loop planner spawn failed; queue will not be restocked until the cooldown expires and a retry succeeds", { error: failure });
      } catch {
        // Logging is best-effort: a throwing logger must not break the non-fatal planner path.
      }
      return { spawned: false, failure };
    }
  }

  private parentLiveness(): Liveness {
    try {
      return this.api.sessionExists(this.cfg.parent) ? "alive" : "dead";
    } catch (error) {
      // Fail closed as "unknown" (never dispatch, never read as death), but trace it: the
      // heartbeat discards the decision, so a persistently broken session.list would otherwise
      // stall the queue as a silent "worker existence unknown" wait every beat. Fenced, like
      // the planner warn above, so a throwing logger cannot break the fail-closed path.
      try {
        console.warn("loop worker liveness probe failed; dispatch paused until it succeeds", { error: error instanceof Error ? error.message : String(error) });
      } catch {
        // Logging is best-effort: a throwing logger must not break the fail-closed path.
      }
      return "unknown";
    }
  }
}
