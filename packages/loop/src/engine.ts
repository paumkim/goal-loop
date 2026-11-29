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
}

export interface Decision {
  action: "work" | "spawn-planner" | "wait" | "idle" | "complete";
  goal?: Goal;
  reason: string;
}

export class Engine {
  constructor(public cfg: Config, public api: OpenCode, public now: () => number = Date.now) {}

  get queuePath(): string { return `${this.cfg.dir}/queue.jsonl`; }

  // One event. Called by the heartbeat automation and by loop done.
  tick(): Decision {
    const p = this.queuePath;
    const t = this.now();
    const completed = Q.count(p, "done");
    // The queue engine is bounded: unlike the old evaluator-driven loop it can never snowball.
    // Reaching the cap closes the loop before the planner is stocked or any goal is dispatched.
    if (completed >= this.cfg.maxLoops) {
      return { action: "complete", reason: `maxLoops ${this.cfg.maxLoops} reached; ${completed} completed` };
    }
    const recovered = Q.requeueStale(p, t, this.cfg.staleMs);
    const active = Q.activeGoal(p);

    // Stock the queue regardless of busy state: while one goal is being
    // worked, the next ones are already planned. Cooldown prevents a storm of
    // planner children when the planner fails to append anything.
    let spawned = false;
    if (Q.count(p, "queued") < this.cfg.minQueue && t - Q.lastPlan(p) >= this.cfg.planCooldownMs) {
      const child = this.api.createChild(this.cfg.parent, this.cfg.plannerAgent);
      this.api.prompt(child.id,
        `You are the loop planner. Scan the cwd repo and read ${p}. ` +
        `This loop is bounded to ${this.cfg.maxLoops} completed goals; ${completed} are done. ` +
        `Append up to ${this.cfg.minQueue} concrete, checkable next goals with: loop add "<text>" ` +
        `(or bun <repo>/packages/loop/bin/loop.mjs add "<text>"). ` +
        `Do not restate an existing or completed goal: each new goal must name work absent at HEAD. ` +
        `Reply with a short summary. Do not work the goals yourself.`,
        "steer");
      Q.notePlan(p, t);
      spawned = true;
    }

    // Live active goal = worker busy. Never double-dispatch.
    if (active && this.api.sessionExists(this.cfg.parent)) {
      return { action: "wait", reason: `active ${active.id}; worker alive${spawned ? "; planner spawned" : ""}` };
    }

    // Dead worker: nothing to dispatch to. Goals stay queued for a later live tick.
    if (!this.api.sessionExists(this.cfg.parent)) {
      return { action: "spawn-planner", reason: `worker dead; queued=${Q.count(p, "queued")}${recovered.length ? `; recovered=${recovered.length}` : ""}` };
    }

    const next = Q.nextQueued(p);
    if (!next) {
      return spawned
        ? { action: "spawn-planner", reason: `waiting on planner${recovered.length ? `; recovered=${recovered.length}` : ""}` }
        : { action: "idle", reason: `no queued goal${recovered.length ? `; recovered=${recovered.length}` : ""}` };
    }

    Q.markActive(p, next.id, t, this.cfg.parent);
    // delivery:"queue" drops into the worker's input queue; it wakes as the
    // next turn after the current one finishes, with no human in the loop.
    this.api.prompt(this.cfg.parent,
      `WORK GOAL [${next.id}]: ${next.text}\nWhen done: loop done ${next.id} "<summary>"`, "queue");
    return { action: "work", goal: next, reason: `dispatched ${next.id}` };
  }

  // Called by the worker at the end of a goal. Marks done, then immediately
  // runs a tick so the next goal is queued without waiting for the heartbeat.
  done(id: string, summary: string): Decision {
    if (!Q.markDone(this.queuePath, id, this.now(), summary)) {
      return { action: "idle", reason: `goal ${id} not active; ignored` };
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
      goalFile: p,
    };
  }
}
