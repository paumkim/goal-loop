import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Q } from "../src/queue.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "loop-q-"));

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

  test("missing file yields an empty queue", () => {
    const p = join(tmp(), "queue.jsonl");
    expect(Q.load(p)).toEqual([]);
    expect(Q.nextQueued(p)).toBeUndefined();
  });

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
    expect(Q.count(p, "done")).toBe(2);
    expect(Q.count(p, "planner")).toBe(1);
  });

  test("drop lets the same goal be re-added", () => {
    const p = join(tmp(), "queue.jsonl");
    const a = Q.addGoal(p, "g", 1);
    Q.drop(p, a.id, 2, "no longer relevant");
    const b = Q.addGoal(p, "g", 3);
    expect(b.added).toBe(true);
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
});
