import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Q } from "../src/queue.ts";

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), "loop-q-"));
  scratchDirs.push(dir);
  return dir;
};

describe("queue event log", () => {
  test("add then nextQueued; id is stable and dedupes", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "fix the bug", 1);
    const b = Q.addGoal(p, "fix the bug", 2);
    expect(a.added).toBe(true);
    expect(b.added).toBe(false);
    expect(b.id).toBe(a.id);
    expect(Q.nextQueued(p)?.text).toBe("fix the bug");
  });

  test("corrupt lines are skipped, valid lines still load", () => {
    const p = join(tmp(), "queue.jsonl");
    writeFileSync(p, 'not json\n{"id":"x","text":"ok","state":"queued","at":1}\n{bad\n');
    expect(Q.load(p).length).toBe(1);
    expect(Q.nextQueued(p)?.text).toBe("ok");
  });

  test("corrupt lines warn once per distinct line, not once per read", () => {
    const p = join(tmp(), "queue.jsonl");
    // A corrupt line longer than the 120-unit warning cap, with an emoji straddling the cut:
    // the warning must drop the pair whole, never emit half of it.
    const splitPair = "x".repeat(119) + "\u{1F600}" + "y".repeat(40);
    // Same cap, but the cut lands after two consecutive unpaired highs: trimming one unit
    // would still leave a lone high half.
    const splitRun = "z".repeat(118) + "\uD800\uD800" + "w".repeat(40);
    writeFileSync(p, `not json\n{"id":"x","text":"ok","state":"queued","at":1}\n{"id":"y","state":"bogus"}\n${splitPair}\n${splitRun}\n`);
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    try {
      expect(Q.load(p)).toHaveLength(1);
      expect(Q.load(p)).toHaveLength(1);
      expect(Q.nextQueued(p)?.text).toBe("ok");
    } finally {
      console.warn = originalWarn;
    }
    expect(warnings.filter((line) => line.includes("unparseable"))).toHaveLength(3);
    expect(warnings.filter((line) => line.includes("shape-invalid"))).toHaveLength(1);
    const splitWarning = warnings.find((line) => line.includes("x".repeat(119))) ?? "";
    expect(splitWarning).not.toContain("\uD83D"); // the high half of the pair, never alone
    const runWarning = warnings.find((line) => line.includes("z".repeat(118))) ?? "";
    // A regex scan, not toContain: the matcher normalizes lone surrogates to U+FFFD, and the
    // decoded line legitimately ends in replacement characters.
    expect(runWarning).not.toMatch(/[\uD800-\uDFFF]/); // the whole run of unpaired highs, never one
  });

  test("shape-invalid lines are skipped and never shadow a valid event", () => {
    const p = join(tmp(), "queue.jsonl");
    writeFileSync(p, [
      JSON.stringify({ id: "keep", text: "keep me", state: "queued", at: 1 }),
      // Shape-invalid later events for the same id must not replace the valid queued one.
      JSON.stringify({ id: "keep", state: "done" }),
      "42",
      '"queued"',
      "[]",
      "null",
      JSON.stringify({ id: "x1", text: "t", state: "bogus", at: 2 }),
      JSON.stringify({ id: "x2", text: "t", state: "queued" }),
      JSON.stringify({ id: "x3", text: "t", state: "queued", at: "soon" }),
      '{"id":"x4","text":"t","state":"queued","at":1e999}',
      JSON.stringify({ id: "x5", state: "queued", at: 2 }),
      JSON.stringify({ id: "", text: "t", state: "queued", at: 2 }),
      JSON.stringify({ id: "x6", text: "t", state: "done", at: 2, summary: 42 }),
      JSON.stringify({ id: "x7", text: "t", state: "queued", at: 2, reason: null }),
    ].join("\n") + "\n");
    expect(Q.load(p)).toEqual([{ id: "keep", text: "keep me", state: "queued", at: 1 }]);
    expect(Q.nextQueued(p)?.text).toBe("keep me");
  });

  test("appending after a torn last line keeps the new event readable (stop survives a crash-torn tail)", () => {
    const queuePath = join(tmp(), "queue.jsonl");
    // A writer crash mid-append leaves a partial last line with no newline. The next append
    // must not glue onto it: a glued stop/done event is lost with the torn line.
    writeFileSync(queuePath, '{"id":"x","text":"half-wri');
    Q.stop(queuePath, 2);
    expect(Q.isStopped(queuePath)).toBe(true);
  });

  test("missing file yields an empty queue", () => {
    const p = join(tmp(), "queue.jsonl");
    expect(Q.load(p)).toEqual([]);
    expect(Q.nextQueued(p)).toBeUndefined();
  });

  test("an unreadable queue file surfaces the read failure instead of reading as empty", () => {
    const p = join(tmp(), "queue.jsonl");
    // A directory where the queue file should be: the read fails with EISDIR, not ENOENT.
    mkdirSync(p, { recursive: true });
    expect(() => Q.load(p)).toThrow(`loop queue: could not read queue at ${p}:`);
    expect(() => Q.count(p, "queued")).toThrow(`loop queue: could not read queue at ${p}:`);
    expect(() => Q.nextQueued(p)).toThrow(`loop queue: could not read queue at ${p}:`);
  });

  test("a queue under a regular file proves absence (ENOTDIR) and loads empty", () => {
    const dir = tmp();
    const fileAsDir = join(dir, "not-a-dir");
    writeFileSync(fileAsDir, "");
    expect(Q.load(join(fileAsDir, "queue.jsonl"))).toEqual([]);
  });

  test("a looped lock file fails loudly instead of proceeding unlocked after the timeout", () => {
    const p = join(tmp(), "queue.jsonl");
    const lockPath = `${p}.lock`;
    symlinkSync(lockPath, lockPath); // stat fails with ELOOP on any uid
    expect(() => Q.addGoal(p, "g", 1)).toThrow(`loop queue: could not acquire lock at ${lockPath}:`);
    expect(lstatSync(lockPath).isSymbolicLink()).toBe(true);
    expect(existsSync(p)).toBe(false);
  }, 15_000);

  test("last event per id wins", () => {
    const p = join(tmp(), "queue.jsonl");
    Q.addGoal(p, "g", 1);
    const id = Q.goalId("g");
    Q.markActive(p, id, 2, "w");
    Q.markDone(p, id, 3, "summary");
    expect(Q.load(p)[0].state).toBe("done");
    expect(Q.load(p)[0].summary).toBe("summary");
  });

  test("requeueStale only touches active goals older than ttl", () => {
    const p = join(tmp(), "queue.jsonl");
    Q.addGoal(p, "old", 100);
    Q.addGoal(p, "fresh", 1800);
    Q.markActive(p, Q.goalId("old"), 100, "w");
    Q.markActive(p, Q.goalId("fresh"), 1800, "w");
    const ids = Q.requeueStale(p, 2000, 500);
    expect(ids).toEqual([Q.goalId("old")]);
    expect(Q.load(p).find((g) => g.id === Q.goalId("old"))?.state).toBe("queued");
    expect(Q.load(p).find((g) => g.id === Q.goalId("fresh"))?.state).toBe("active");
  });

  test("compact keeps last maxDone goals and one planner marker", () => {
    const p = join(tmp(), "queue.jsonl");
    for (let i = 0; i < 5; i++) {
      Q.addGoal(p, `g${i}`, i);
      const id = Q.goalId(`g${i}`);
      Q.markActive(p, id, 10 + i, "w");
      Q.markDone(p, id, 20 + i, "ok");
    }
    Q.notePlan(p, 30);
    Q.notePlan(p, 31);
    const r = Q.compact(p, 2);
    expect(r.removed).toBe(3 + 1); // 3 old done + 1 old planner marker
    // Trimming records must not lower the completed tally: the engine derives
    // maxLoops completion from count("done"), so a dropping count would reopen
    // a loop the hard cap had already closed (same guard as `drop` above).
    expect(Q.count(p, "done")).toBe(5);
    expect(Q.count(p, "planner")).toBe(1);
  });

  test("compact keeps the most recently finished done goals, not the last first-seen", () => {
    const p = join(tmp(), "queue.jsonl");
    // First-seen order is first, second, third; finish order (by `at`) is second, third, first.
    Q.addGoal(p, "first", 0);
    Q.addGoal(p, "second", 1);
    Q.addGoal(p, "third", 2);
    Q.markActive(p, Q.goalId("first"), 10, "w");
    Q.markActive(p, Q.goalId("second"), 11, "w");
    Q.markActive(p, Q.goalId("third"), 12, "w");
    Q.markDone(p, Q.goalId("first"), 300, "ok");
    Q.markDone(p, Q.goalId("second"), 100, "ok");
    Q.markDone(p, Q.goalId("third"), 200, "ok");
    const r = Q.compact(p, 2);
    expect(r.removed).toBe(1);
    const doneIds = Q.load(p).filter((g) => g.state === "done" && g.id !== Q.DONE_TALLY_ID).map((g) => g.id).sort();
    expect(Q.count(p, "done")).toBe(3); // tally preserved across the trim
    expect(doneIds).toEqual([Q.goalId("first"), Q.goalId("third")].sort());
  });

  test("compact keeps the most recent planner marker by at, not the last first-seen", () => {
    const p = join(tmp(), "queue.jsonl");
    // First-seen order is 300, 100, 200; most recent by `at` (what lastPlan reads) is 300.
    Q.notePlan(p, 300);
    Q.notePlan(p, 100);
    Q.notePlan(p, 200);
    expect(Q.lastPlan(p)).toBe(300);
    const r = Q.compact(p, 20);
    expect(r.removed).toBe(2);
    expect(Q.lastPlan(p)).toBe(300);
    expect(Q.load(p).filter((g) => g.state === "planner").map((g) => g.id)).toEqual(["plan-300"]);
  });

  test("compact with a zero cap keeps no done goals, not all of them", () => {
    const p = join(tmp(), "queue.jsonl");
    for (let i = 0; i < 3; i++) {
      Q.addGoal(p, `g${i}`, i);
      const id = Q.goalId(`g${i}`);
      Q.markActive(p, id, 10 + i, "w");
      Q.markDone(p, id, 20 + i, "ok");
    }
    const r = Q.compact(p, 0);
    // `slice(-0)` is `slice(0)`: without an explicit zero case the cap kept every done goal.
    expect(r.removed).toBe(3);
    // No real done goal survives, but the completed tally does (see above).
    expect(Q.load(p).filter((g) => g.id !== Q.DONE_TALLY_ID)).toEqual([]);
    expect(Q.count(p, "done")).toBe(3);
  });

  test("repeated compacts keep the completed tally invariant, and reset clears it", () => {
    const p = join(tmp(), "queue.jsonl");
    for (let i = 0; i < 4; i++) {
      Q.addGoal(p, `g${i}`, i);
      const id = Q.goalId(`g${i}`);
      Q.markActive(p, id, 10 + i, "w");
      Q.markDone(p, id, 20 + i, "ok");
    }
    Q.compact(p, 2);
    expect(Q.count(p, "done")).toBe(4);
    Q.compact(p, 1);
    expect(Q.count(p, "done")).toBe(4);
    Q.compact(p, 0);
    expect(Q.count(p, "done")).toBe(4);
    // A goal completed after compacting still counts once, on top of the tally.
    Q.addGoal(p, "g4", 40);
    Q.markActive(p, Q.goalId("g4"), 41, "w");
    Q.markDone(p, Q.goalId("g4"), 42, "ok");
    expect(Q.count(p, "done")).toBe(5);
    Q.compact(p, 0);
    expect(Q.count(p, "done")).toBe(5);
    // The tally sentinel is not droppable: it is a done record, never a pending goal.
    expect(Q.drop(p, Q.DONE_TALLY_ID, 50, "cleanup")).toBe(false);
    expect(Q.count(p, "done")).toBe(5);
    // A fresh loop starts from zero, tally included.
    Q.reset(p);
    expect(Q.count(p, "done")).toBe(0);
  });

  test("compact clamps a negative cap to zero instead of keeping all but N", () => {
    const p = join(tmp(), "queue.jsonl");
    for (let i = 0; i < 3; i++) {
      Q.addGoal(p, `g${i}`, i);
      const id = Q.goalId(`g${i}`);
      Q.markActive(p, id, 10 + i, "w");
      Q.markDone(p, id, 20 + i, "ok");
    }
    const r = Q.compact(p, -2);
    expect(r.removed).toBe(3);
    expect(Q.count(p, "done")).toBe(3); // records trimmed, tally preserved
  });

  test("compact keeps a non-finite cap unbounded so a malformed value cannot wipe history", () => {
    const p = join(tmp(), "queue.jsonl");
    for (let i = 0; i < 2; i++) {
      Q.addGoal(p, `g${i}`, i);
      const id = Q.goalId(`g${i}`);
      Q.markActive(p, id, 10 + i, "w");
      Q.markDone(p, id, 20 + i, "ok");
    }
    expect(Q.compact(p, Number.NaN).removed).toBe(0);
    expect(Q.count(p, "done")).toBe(2);
  });

  test("drop lets the same goal be re-added", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g", 1);
    expect(Q.drop(p, a.id, 2, "no longer relevant")).toBe(true);
    const b = Q.addGoal(p, "g", 3);
    expect(b.added).toBe(true);
  });

  test("drop never rewrites a completed goal or the stop marker", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g", 1);
    Q.markActive(p, a.id, 2, "w");
    Q.markDone(p, a.id, 3, "ok");
    // A done goal is terminal: rewriting it would lower the completed count below maxLoops
    // and reopen a loop the README says stays complete until init/start.
    expect(Q.drop(p, a.id, 4, "cleanup")).toBe(false);
    expect(Q.count(p, "done")).toBe(1);
    Q.stop(p, 5);
    // The stop marker is terminal too: dropping it would un-stop the loop.
    expect(Q.drop(p, Q.STOP_ID, 6, "cleanup")).toBe(false);
    expect(Q.isStopped(p)).toBe(true);
  });

  test("reset clears every event so a restarted loop starts at zero", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g", 1);
    Q.markActive(p, a.id, 2, "w");
    Q.markDone(p, a.id, 3, "ok");
    expect(Q.count(p, "done")).toBe(1);
    Q.reset(p);
    expect(Q.load(p).length).toBe(0);
    expect(Q.count(p, "done")).toBe(0);
  });

  test("reset creates the queue directory when it does not exist", () => {
    const dir = join(tmp(), "nested", "loop");
    const p = join(dir, "queue.jsonl");
    expect(() => Q.reset(p)).not.toThrow();
    expect(Q.load(p)).toEqual([]);
    expect(Q.addGoal(p, "g", 1).added).toBe(true);
  });

  test("nextQueued is strict FIFO by add time even after a stale requeue", () => {
    const p = join(tmp(), "queue.jsonl");
    Q.addGoal(p, "later", 100);
    Q.addGoal(p, "earlier", 50);
    expect(Q.nextQueued(p)?.text).toBe("earlier");
    // A stale requeue re-stamps `at`, so the requeued goal goes to the back.
    Q.markActive(p, Q.goalId("earlier"), 60, "w");
    Q.requeueStale(p, 10_000, 10);
    expect(Q.nextQueued(p)?.text).toBe("later");
  });

  test("activeGoal is the earliest active goal by at, not the first-seen", () => {
    const p = join(tmp(), "queue.jsonl");
    // First-seen order is first, second; activation order by `at` is second (10), first (100).
    Q.addGoal(p, "first", 0);
    Q.addGoal(p, "second", 1);
    Q.markActive(p, Q.goalId("second"), 10, "w");
    Q.markActive(p, Q.goalId("first"), 100, "w");
    expect(Q.activeGoal(p)?.text).toBe("second");
    expect(Q.activeGoal(p)?.at).toBe(10);
  });

  test("requeue rolls an active goal back to queued and is a no-op otherwise", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g", 1);
    Q.markActive(p, a.id, 2, "w");
    Q.requeue(p, a.id, 3, "dispatch failed");
    expect(Q.load(p)[0].state).toBe("queued");
    Q.requeue(p, a.id, 4, "again"); // queued already: no duplicate
    expect(Q.count(p, "queued")).toBe(1);
  });

  test("two concurrent markActive calls dispatch the goal only once", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g", 1);
    // The lock plus the in-lock state re-check makes the second call fail even if it read `queued`.
    expect(Q.markActive(p, a.id, 2, "w1")).toBe(true);
    expect(Q.markActive(p, a.id, 3, "w2")).toBe(false);
    expect(Q.count(p, "active")).toBe(1);
  });

  test("a writer that times out leaves the live holder's lock in place", () => {
    const p = join(tmp(), "queue.jsonl");
    const lockPath = `${p}.lock`;
    writeFileSync(lockPath, ""); // a live writer's fresh lock
    // Acquisition waits out the default 5s window, then proceeds unlocked by design.
    expect(Q.addGoal(p, "g", 1).added).toBe(true);
    // Cleaning up a lock this caller never opened would let a third writer into the section while
    // the holder is still running.
    expect(existsSync(lockPath)).toBe(true);
    rmSync(lockPath, { force: true });
  }, 15_000);

  test("a stale lock from a crashed writer is reclaimed instead of waiting out the timeout", () => {
    const queuePath = join(tmp(), "queue.jsonl");
    const lockPath = `${queuePath}.lock`;
    writeFileSync(lockPath, "");
    const longAgo = new Date(Date.now() - 60_000);
    utimesSync(lockPath, longAgo, longAgo);
    const started = Date.now();
    expect(Q.addGoal(queuePath, "g", 1).added).toBe(true);
    // Reclaimed by the 15s staleness check, not after the 5s acquisition timeout.
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(existsSync(lockPath)).toBe(false);
  });

  test("an uncreatable lock directory fails loudly instead of running unlocked", () => {
    const blocker = join(tmp(), "blocked");
    writeFileSync(blocker, "not a directory");
    const queuePath = join(blocker, "queue.jsonl");
    expect(() => Q.addGoal(queuePath, "g", 1)).toThrow(`loop queue: could not acquire lock at ${queuePath}.lock:`);
  });

  test("stop drops pending goals, marks the queue stopped, and reset clears the marker", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g1", 1);
    Q.addGoal(p, "g2", 2);
    Q.markActive(p, a.id, 3, "w");
    Q.stop(p, 4);
    expect(Q.isStopped(p)).toBe(true);
    expect(Q.count(p, "active")).toBe(0);
    expect(Q.count(p, "queued")).toBe(0);
    expect(Q.count(p, "dropped")).toBe(2);
    Q.reset(p);
    expect(Q.isStopped(p)).toBe(false);
    expect(Q.load(p)).toEqual([]);
  });
});
