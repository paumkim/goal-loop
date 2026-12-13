import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine, type Config, type OpenCode } from "../src/engine.ts";
import { errorText } from "../src/errors.ts";
import { Q } from "../src/queue.ts";

class FakeAPI implements OpenCode {
  children: { id: string; parent: string; agent: string }[] = [];
  prompts: { session: string; text: string; delivery: string }[] = [];
  alive = new Set<string>(["ses_parent"]);
  childSeq = 0;
  failCreate = false;
  failPrompt = false;
  failPromptHostile = false;
  failExists = false;
  failExistsHostile = false;

  createChild(parent: string, agent: string) {
    if (this.failCreate) throw new Error("createChild failed");
    const id = `ses_child_${++this.childSeq}`;
    this.children.push({ id, parent, agent });
    this.alive.add(id);
    return { id };
  }
  prompt(session: string, text: string, delivery: "queue" | "steer") {
    if (this.failPromptHostile) throw Object.create(null);
    if (this.failPrompt) throw new Error("prompt failed");
    this.prompts.push({ session, text, delivery });
  }
  sessionExists(id: string) {
    if (this.failExistsHostile) throw Object.create(null);
    if (this.failExists) throw new Error("session.list failed");
    return this.alive.has(id);
  }
}

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
function setup(overrides: Partial<Config> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "loop-e-"));
  scratchDirs.push(dir);
  const cfg: Config = {
    parent: "ses_parent", dir, minQueue: 3, staleMs: 60_000,
    plannerAgent: "general", planCooldownMs: 120_000, maxLoops: 5, ...overrides,
  };
  const api = new FakeAPI();
  let clock = 1_000_000;
  const engine = new Engine(cfg, api, () => clock);
  return { cfg, api, engine, advance: (ms: number) => (clock += ms), path: engine.queuePath };
}

function withCapturedWarns(run: () => void): string[] {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
  try {
    run();
  } finally {
    console.warn = originalWarn;
  }
  return warnings;
}

describe("engine tick", () => {
  test("empty queue spawns planner, does not dispatch work", () => {
    const { engine, api } = setup();
    const d = engine.tick();
    expect(d.action).toBe("spawn-planner");
    expect(api.children.length).toBe(1);
    expect(api.children[0].agent).toBe("general");
    expect(api.prompts.some((p) => p.delivery === "steer")).toBe(true);
    expect(api.prompts.some((p) => p.session === "ses_parent")).toBe(false);
  });

  test("planner cooldown prevents a spawn storm", () => {
    const { engine, api, advance } = setup({ minQueue: 3 });
    engine.tick();               // spawns planner
    advance(1_000);              // well inside cooldown
    engine.tick();
    expect(api.children.length).toBe(1);
    advance(130_000);            // past cooldown
    engine.tick();
    expect(api.children.length).toBe(2);
  });

  test("a failing planner spawn starts the cooldown instead of a spawn storm", () => {
    const { engine, api, advance } = setup({ minQueue: 3, planCooldownMs: 120_000 });
    api.failPrompt = true;               // createChild succeeds, prompt throws (orphan path)
    const first = engine.tick();          // empty queue -> planner attempt fails
    expect(first.reason).toContain("planner failed: prompt failed");
    expect(api.children.length).toBe(1);
    advance(1_000);                       // well inside cooldown
    engine.tick();
    expect(api.children.length).toBe(1);  // no second child spawned inside the cooldown
    advance(130_000);                     // past cooldown
    api.failPrompt = false;
    engine.tick();
    expect(api.children.length).toBe(2);  // retries resume after the window
  });

  test("a hostile planner prompt failure still marks the cooldown and never crashes tick", () => {
    const { engine, api, advance } = setup({ minQueue: 3, planCooldownMs: 120_000 });
    api.failPromptHostile = true;           // prompt throws a null-prototype value String() cannot render
    let decision!: ReturnType<Engine["tick"]>;
    const warnings = withCapturedWarns(() => { decision = engine.tick(); });
    expect(decision.reason).toContain("planner failed: [unprintable value]");
    expect(Q.count(engine.queuePath, "planner")).toBe(1);  // cooldown marker still recorded
    expect(api.children.length).toBe(1);
    expect(warnings.some((line) => line.includes("loop planner") && line.includes("[unprintable value]"))).toBe(true);
    advance(1_000);                          // well inside cooldown
    engine.tick();
    expect(api.children.length).toBe(1);     // no new child spawned inside the cooldown
  });

  test("a sessionExists hostile throw is fail-closed unknown and never crashes tick", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failExistsHostile = true;            // throws a null-prototype value String() cannot render
    let decision!: ReturnType<Engine["tick"]>;
    const warnings = withCapturedWarns(() => { decision = engine.tick(); });
    expect(decision.action).toBe("wait");
    expect(decision.reason).toContain("worker existence unknown");
    expect(warnings.some((line) => line.includes("loop worker liveness") && line.includes("[unprintable value]"))).toBe(true);
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(0);
    expect(Q.count(engine.queuePath, "queued")).toBe(1);
  });

  test("queued goal is dispatched to parent with delivery queue", () => {
    const { engine, api } = setup();
    engine.add("do the thing");
    engine.tick();
    const toParent = api.prompts.filter((p) => p.session === "ses_parent");
    expect(toParent.length).toBe(1);
    expect(toParent[0].delivery).toBe("queue");
    expect(toParent[0].text).toContain("do the thing");
    expect(Q.count(engine.queuePath, "active")).toBe(1);
  });

  test("active goal blocks a second dispatch", () => {
    const { engine, api } = setup();
    engine.add("g1");
    engine.tick();
    api.prompts.length = 0;
    expect(engine.tick().action).toBe("wait");
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(0);
  });

  test("crashed worker requeues stale and never prompts a dead session", () => {
    const { engine, api, advance } = setup();
    engine.add("g1");
    engine.tick();                          // dispatched, now active
    api.alive.delete("ses_parent");         // worker crashes
    api.prompts.length = 0;
    advance(120_000);                       // past stale threshold
    const d = engine.tick();
    expect(d.action).toBe("spawn-planner");
    expect(Q.count(engine.queuePath, "queued")).toBe(1);
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(0);
  });

  test("planner create failure is non-fatal: the worker is still fed", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failCreate = true;
    // Old behavior propagated the throw, leaving the goal queued and never dispatched (the live incident).
    const d = engine.tick();
    expect(d.action).toBe("work");
    expect(Q.count(engine.queuePath, "active")).toBe(1);
    expect(api.prompts.some((p) => p.session === "ses_parent")).toBe(true);
  });

  test("planner create failure with an empty queue does not throw or corrupt", () => {
    const { engine } = setup();
    const api = engine.api as FakeAPI;
    api.failCreate = true;
    const d = engine.tick();
    expect(["idle", "spawn-planner"]).toContain(d.action);
    expect(Q.count(engine.queuePath, "queued")).toBe(0);
    // The failed attempt still records the cooldown marker, so the next tick does not retry at once.
    expect(Q.count(engine.queuePath, "planner")).toBe(1);
  });

  test("planner create failure warns and names the failure in the decision reason", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failCreate = true;
    let decision!: ReturnType<Engine["tick"]>;
    const warnings = withCapturedWarns(() => { decision = engine.tick(); });
    // Still non-fatal (the worker is fed), but no longer silent: the heartbeat discards reasons,
    // so the warn is the trace there, and the reason carries it to CLI/start callers.
    expect(decision.action).toBe("work");
    expect(decision.reason).toContain("planner failed: createChild failed");
    expect(warnings.some((line) => line.includes("loop planner") && line.includes("createChild failed"))).toBe(true);
  });

  test("planner prompt failure on an empty queue warns instead of reading as plain idle", () => {
    const { engine, api } = setup();
    api.failPrompt = true;
    let decision!: ReturnType<Engine["tick"]>;
    const warnings = withCapturedWarns(() => { decision = engine.tick(); });
    expect(decision.action).toBe("idle");
    expect(decision.reason).toContain("planner failed: prompt failed");
    expect(warnings.some((line) => line.includes("loop planner") && line.includes("prompt failed"))).toBe(true);
  });

  test("a throwing planner-failure logger does not break the non-fatal planner path", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failCreate = true;
    const originalWarn = console.warn;
    console.warn = () => { throw new Error("logger failed"); };
    try {
      expect(engine.tick().action).toBe("work");
    } finally {
      console.warn = originalWarn;
    }
  });

  test("a dispatch prompt failure rolls the goal back to queued (recoverable)", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failPrompt = true;
    expect(() => engine.tick()).toThrow("prompt failed");
    // Rolled back, not stuck active with no delivery.
    expect(Q.count(engine.queuePath, "queued")).toBe(1);
    expect(Q.count(engine.queuePath, "active")).toBe(0);
    // Recoverable: once the transport works, the next tick dispatches it.
    api.failPrompt = false;
    expect(engine.tick().action).toBe("work");
    expect(Q.count(engine.queuePath, "active")).toBe(1);
  });

  test("a sessionExists error is not read as death and never dispatches", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failExists = true;
    const d = engine.tick();
    expect(d.action).toBe("wait");
    expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(0);
    expect(Q.count(engine.queuePath, "queued")).toBe(1);
  });

  test("a sessionExists error warns so a heartbeat caller that discards the decision still sees the stall", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failExists = true;
    let decision!: ReturnType<Engine["tick"]>;
    const warnings = withCapturedWarns(() => { decision = engine.tick(); });
    // Still fail-closed (no dispatch into the unknown), but no longer silent: the heartbeat
    // discards reasons, so the warn is its only trace when session.list is persistently broken.
    expect(decision.action).toBe("wait");
    expect(decision.reason).toContain("worker existence unknown");
    expect(warnings.some((line) => line.includes("loop worker liveness") && line.includes("session.list failed"))).toBe(true);
  });

  test("a throwing liveness-failure logger does not break the fail-closed path", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.failExists = true;
    const originalWarn = console.warn;
    console.warn = () => { throw new Error("logger failed"); };
    try {
      expect(engine.tick().action).toBe("wait");
    } finally {
      console.warn = originalWarn;
    }
  });

  test("a dead worker spawns no planner child", () => {
    const { engine, api } = setup();
    engine.add("g1");
    api.alive.delete("ses_parent");
    const d = engine.tick();
    expect(d.action).toBe("spawn-planner");
    expect(api.children.length).toBe(0);
    expect(Q.count(engine.queuePath, "queued")).toBe(1);
  });

  test("a stopped queue completes and never restocks", () => {
    const { engine, api, advance } = setup();
    engine.add("g1");
    Q.stop(engine.queuePath, 1_000);
    expect(engine.tick().action).toBe("complete");
    expect(Q.count(engine.queuePath, "queued")).toBe(0);
    advance(10_000_000);
    expect(engine.tick().action).toBe("complete");
    expect(api.children.length).toBe(0);
    expect(api.prompts.length).toBe(0);
  });

  test("markActive race loss returns wait without a second dispatch", () => {
    const { engine, api } = setup();
    engine.add("g1");
    // Simulate another writer having already claimed the goal: force markActive to fail.
    const realMarkActive = Q.markActive;
    Q.markActive = () => false;
    try {
      const d = engine.tick();
      expect(d.action).toBe("wait");
      expect(api.prompts.filter((p) => p.session === "ses_parent").length).toBe(0);
    } finally {
      Q.markActive = realMarkActive;
    }
  });

  test("a wrong done id while work remains reconciles instead of stalling", () => {
    const { engine, api } = setup({ minQueue: 1, planCooldownMs: 999_999 });
    engine.add("g1");
    engine.tick();
    api.prompts.length = 0;
    const d = engine.done("deadbeef", "wrong id");
    expect(d.reason).toContain("not active");
    // The real active goal is untouched and still blocks a double dispatch.
    expect(Q.count(engine.queuePath, "active")).toBe(1);
    expect(Q.count(engine.queuePath, "done")).toBe(0);
  });

  test("done marks complete then immediately dispatches next", () => {
    const { engine, api } = setup({ minQueue: 1, planCooldownMs: 999_999 });
    const first = engine.add("first");
    engine.tick();
    engine.add("second");
    api.prompts.length = 0;
    const d = engine.done(first.id, "finished");
    expect(Q.count(engine.queuePath, "done")).toBe(1);
    expect(d.action).toBe("work");
    expect(api.prompts.some((p) => p.session === "ses_parent" && p.text.includes("second"))).toBe(true);
  });

  test("done on a non-active goal is ignored", () => {
    const { engine } = setup();
    expect(engine.done("nope", "x").action).toBe("idle");
    expect(Q.count(engine.queuePath, "done")).toBe(0);
  });

  test("worker stays fed: while busy, queue is replenished", () => {
    const { engine, api, advance } = setup({ minQueue: 3 });
    engine.add("g1");
    engine.tick();
    expect(api.children.length).toBe(1); // planner spawned while worker busy
    // planner appends three goals
    engine.add("g2"); engine.add("g3"); engine.add("g4");
    advance(1);
    engine.tick();
    expect(Q.count(engine.queuePath, "queued")).toBeGreaterThanOrEqual(2);
  });

  test("closes at maxLoops and never spawns another planner or goal", () => {
    const { engine, api, advance } = setup({ maxLoops: 2, minQueue: 1, planCooldownMs: 0 });
    const g1 = engine.add("first");
    const g2 = engine.add("second");
    engine.add("third");
    expect(engine.tick().action).toBe("work");
    expect(engine.done(g1.id, "one").action).toBe("work");
    const final = engine.done(g2.id, "two");
    expect(final.action).toBe("complete");
    expect(final.reason).toContain("maxLoops 2");
    const beforeChildren = api.children.length;
    const beforePrompts = api.prompts.length;
    advance(1_000_000);
    expect(engine.tick().action).toBe("complete");
    expect(api.children.length).toBe(beforeChildren);
    expect(api.prompts.length).toBe(beforePrompts);
  });

  test("compact below the done count does not reopen a completed loop", () => {
    // README: maxLoops is a hard cap — once reached, tick stays complete until
    // init starts a new loop. Trimming done records must not lower the tally
    // the cap is derived from (the drop() guard's hole, via compact).
    const { engine, api, advance } = setup({ maxLoops: 2, minQueue: 1, planCooldownMs: 0 });
    const g1 = engine.add("first");
    const g2 = engine.add("second");
    expect(engine.tick().action).toBe("work");
    expect(engine.done(g1.id, "one").action).toBe("work");
    expect(engine.done(g2.id, "two").action).toBe("complete");
    Q.compact(engine.queuePath, 0);
    expect(engine.status().complete).toBe(true);
    expect(engine.status().done).toBe(2);
    const beforeChildren = api.children.length;
    const beforePrompts = api.prompts.length;
    advance(1_000_000);
    expect(engine.tick().action).toBe("complete");
    expect(api.children.length).toBe(beforeChildren);
    expect(api.prompts.length).toBe(beforePrompts);
  });

  test("planner receives the cap and the no-restatement guard", () => {
    const { engine, api } = setup({ maxLoops: 4, minQueue: 2 });
    engine.add("first");
    engine.tick();
    const toPlanner = api.prompts.find((p) => p.session !== "ses_parent");
    expect(toPlanner).toBeDefined();
    expect(toPlanner!.text).toContain("bounded to 4 completed goals");
    expect(toPlanner!.text).toContain("Do not restate an existing or completed goal");
  });

  test("start resets the tally, queues the objective and dispatches it now", () => {
    const { engine, api } = setup({ maxLoops: 2, minQueue: 1, planCooldownMs: 999_999 });
    const old = engine.add("old objective");
    engine.tick();
    engine.done(old.id, "old done");
    expect(engine.status().done).toBe(1);

    const { id, decision } = engine.start("new objective");
    expect(Q.count(engine.queuePath, "done")).toBe(0);
    expect(Q.count(engine.queuePath, "dropped")).toBe(0);
    expect(decision.action).toBe("work");
    expect(decision.goal!.text).toBe("new objective");
    expect(id).toBe(decision.goal!.id);
    expect(api.prompts.some((p) => p.session === "ses_parent" && p.text.includes("new objective"))).toBe(true);
  });

  test("status reports the bounded completion tally", () => {
    const { engine } = setup({ maxLoops: 3, minQueue: 1, planCooldownMs: 999_999 });
    const g1 = engine.add("first");
    expect(engine.status().remaining).toBe(3);
    engine.tick();
    engine.done(g1.id, "done");
    const s = engine.status();
    expect(s.done).toBe(1);
    expect(s.maxLoops).toBe(3);
    expect(s.remaining).toBe(2);
    expect(s.complete).toBe(false);
  });
});

describe("errorText", () => {
  test("ordinary values render as before", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("oops")).toBe("oops");
    expect(errorText(42)).toBe("42");
    expect(errorText(null)).toBe("null");
    expect(errorText(undefined)).toBe("undefined");
  });

  test("hostile values never throw and yield the unprintable fallback", () => {
    expect(() => errorText(Object.create(null))).not.toThrow();
    expect(errorText(Object.create(null))).toBe("[unprintable value]");

    const throwingToString = {
      toString() {
        throw new Error("no text");
      },
    };
    expect(() => errorText(throwingToString)).not.toThrow();
    expect(errorText(throwingToString)).toBe("[unprintable value]");

    const throwingMessage = new Error("placeholder");
    Object.defineProperty(throwingMessage, "message", {
      get() {
        throw new Error("no message");
      },
    });
    expect(() => errorText(throwingMessage)).not.toThrow();
    expect(errorText(throwingMessage)).toBe("[unprintable value]");
  });
});
