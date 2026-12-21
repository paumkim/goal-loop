import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import goalLoopExtension, { errorText, finalTextFromPiJsonl, isGoalLoopStopped, parseVerdictReply } from "../pi-extension/goal-loop.ts";

interface FakePi {
  handlers: Map<string, (event: any, ctx: any) => any>;
  commands: Map<string, { handler: (args: string, ctx: any) => any }>;
  sent: string[];
  entries: Array<{ customType: string; data: unknown }>;
  execCalls: Array<{ command: string; args: string[] }>;
  execResult: { stdout: string; stderr: string; code: number; killed: boolean; truncated: boolean };
}

function fakePi(execStdout = ""): FakePi {
  const pi: FakePi = {
    handlers: new Map(),
    commands: new Map(),
    sent: [],
    entries: [],
    execCalls: [],
    execResult: {
      stdout: execStdout,
      stderr: "",
      code: 0,
      killed: false,
      truncated: false,
    },
  };
  (pi as any).on = (event: string, handler: any) => {
    pi.handlers.set(event, handler);
    return () => {};
  };
  (pi as any).registerCommand = (name: string, options: any) => pi.commands.set(name, options);
  (pi as any).sendUserMessage = (content: string) => pi.sent.push(content);
  (pi as any).appendEntry = (customType: string, data?: unknown) => pi.entries.push({ customType, data });
  (pi as any).exec = async (command: string, args: string[]) => {
    pi.execCalls.push({ command, args });
    return pi.execResult;
  };
  return pi;
}

const settleEvent = (entries: unknown[] = []) => ({
  type: "agent_before_settle",
  entries,
  continue: false,
  outcome: "completed",
  context: {
    contextMessages: [
      { role: "user", content: "work" },
      { role: "assistant", content: [{ type: "text", text: "I changed files and ran tests." }] },
    ],
  },
});

const ctxWith = (entries: unknown[] = []) => ({
  cwd: "/proj",
  sessionManager: { getEntries: () => entries },
  ui: { notify: () => {} },
});

const notifyCapture = () => {
  const notes: string[] = [];
  const ctx = {
    cwd: "/proj",
    sessionManager: { getEntries: () => [] },
    ui: { notify: (text: string) => notes.push(text) },
  };
  return { ctx, notes };
};

const judgeStdout = (verdict: string, reason: string) =>
  [JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: JSON.stringify({ verdict, reason }) }] } })].join("\n");

describe("pi extension pure helpers", () => {
  test("finalTextFromPiJsonl takes the last assistant message_end", () => {
    const stdout = [
      JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "first" }] } }),
      JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "second" }] } }),
    ].join("\n");
    expect(finalTextFromPiJsonl(stdout)).toBe("second");
  });

  test("errorText renders ordinary errors and never throws on hostile values", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("oops")).toBe("oops");
    expect(() => errorText(Object.create(null))).not.toThrow();
    expect(errorText(Object.create(null))).toBe("[unprintable value]");
    expect(
      errorText({
        toString() {
          throw new Error("no text");
        },
      }),
    ).toBe("[unprintable value]");
    const throwingMessage = new Error("placeholder");
    Object.defineProperty(throwingMessage, "message", {
      get() {
        throw new Error("no message");
      },
    });
    expect(errorText(throwingMessage)).toBe("[unprintable value]");
  });

  test("parseVerdictReply is fail-closed", () => {
    expect(parseVerdictReply('{"verdict":"met","reason":"ok"}').verdict).toBe("met");
    expect(parseVerdictReply("looks done").verdict).toBe("unreadable");
    expect(parseVerdictReply('{"verdict":"pass","reason":"ok"}').verdict).toBe("unreadable");
  });

  test("finalTextFromPiJsonl skips malformed JSONL lines", () => {
    const stdout = [
      "not json at all",
      JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "kept" }] } }),
      "{broken",
    ].join("\n");
    expect(finalTextFromPiJsonl(stdout)).toBe("kept");
  });

  test("parseVerdictReply rejects a balanced object that is not JSON", () => {
    const reply = parseVerdictReply("{verdict: met}");
    expect(reply.verdict).toBe("unreadable");
    expect(reply.reason).toContain("did not parse");
  });
});

describe("pi extension /goal flow", () => {
  test("/goal arms and kicks off the worker turn", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("tests pass", ctxWith());
    expect(pi.sent[0]).toContain("tests pass");
    expect(pi.entries[0]?.data).toMatchObject({ condition: "tests pass" });
  });

  test("agent_before_settle continues with the evaluator gap on not_met", async () => {
    const pi = fakePi(judgeStdout("not_met", "no test output in evidence"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("all tests pass", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent([{ type: "custom", customType: "other" }]), ctxWith());
    expect(result.continue).toBe(true);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[1].content).toContain("no test output in evidence");
    expect(pi.execCalls[0]?.args).toContain("--no-tools");
    expect(pi.execCalls[0]?.args.join(" ")).toContain("all tests pass");
    expect(pi.execCalls[0]?.args.join(" ")).toContain("I changed files and ran tests.");
  });

  test("two consecutive unreadable evaluator replies disarm the goal", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const first = await handler(settleEvent(), ctxWith());
    expect(first.continue).toBe(true);
    const second = await handler(settleEvent(), ctxWith());
    expect(second.continue).toBeUndefined();
    expect(second.entries[0].display).toBe(true);
    expect(second.entries[0].content).toContain("evaluator unreadable twice");
    expect(pi.entries[pi.entries.length - 1]?.data).toEqual({ condition: null });
    expect(await handler(settleEvent(), ctxWith())).toBeUndefined();
    expect(pi.execCalls).toHaveLength(2);
  });

  test("met clears the goal with a visible note and no continuation", async () => {
    const pi = fakePi(judgeStdout("met", "12 pass shown"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("all tests pass", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent(), ctxWith());
    expect(result.continue).toBeUndefined();
    expect(result.entries[0].display).toBe(true);
    expect(result.entries[0].content).toContain("condition met");
    expect(pi.entries[pi.entries.length - 1]?.data).toEqual({ condition: null });
  });

  // The hostile exec throw must resolve through the settle handler (rendering it inside the
  // catch previously threw again). The first unreadable is then converted to a generic
  // continuation, so the original reason never reaches an entry/note — pinning the fallback
  // text itself is the direct errorText test above.
  test("an exec hostile throw completes without throwing through the settle handler", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    (pi as any).exec = async () => {
      throw Object.create(null);
    };
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent(), ctxWith());
    expect(result.continue).toBe(true);
    expect(result.entries[0].display).toBe(false);
    expect(result.entries[0].content).toContain("the evaluator reply was unreadable");
    expect(pi.entries[pi.entries.length - 1]?.data).toMatchObject({ condition: "some goal" });
  });

  test("no armed goal means the settle handler is a no-op and never execs", async () => {
    const pi = fakePi(judgeStdout("not_met", "x"));
    goalLoopExtension(pi as any);
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent(), ctxWith());
    expect(result).toBeUndefined();
    expect(pi.execCalls).toHaveLength(0);
  });

  test("session_start restores the armed goal from custom entries", async () => {
    const pi = fakePi(judgeStdout("met", "ok"));
    goalLoopExtension(pi as any);
    const start = pi.handlers.get("session_start") as (e: any, c: any) => any;
    start({}, ctxWith([{ type: "custom", customType: "goal-loop-goal", data: { condition: "restored goal", continuations: 2, maxContinuations: 8 } }]));
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent(), ctxWith());
    expect(pi.execCalls[0]?.args.join(" ")).toContain("restored goal");
    expect(result.entries[0].content).toContain("condition met");
  });

  test("session restart preserves the unreadable reply streak", async () => {
    const firstPi = fakePi();
    goalLoopExtension(firstPi as any);
    const arm = firstPi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await arm.handler("some goal", ctxWith());
    const firstSettle = firstPi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const first = await firstSettle(settleEvent(), ctxWith());
    expect(first.continue).toBe(true);
    const persistedState = firstPi.entries[firstPi.entries.length - 1]?.data;
    expect(persistedState).toMatchObject({ condition: "some goal", unreadableStreak: 1 });

    const resumedPi = fakePi();
    goalLoopExtension(resumedPi as any);
    const start = resumedPi.handlers.get("session_start") as (e: any, c: any) => any;
    start({}, ctxWith([{ type: "custom", customType: "goal-loop-goal", data: persistedState }]));
    const resumedSettle = resumedPi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const second = await resumedSettle(settleEvent(), ctxWith());
    expect(second.continue).toBeUndefined();
    expect(second.entries[0].content).toContain("evaluator unreadable twice");
    expect(resumedPi.entries[resumedPi.entries.length - 1]?.data).toEqual({ condition: null });
  });

  test("session_start ignores an invalid restored unreadable streak", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const start = pi.handlers.get("session_start") as (e: any, c: any) => any;
    start({}, ctxWith([{ type: "custom", customType: "goal-loop-goal", data: { condition: "restored goal", unreadableStreak: Infinity } }]));
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent(), ctxWith());
    expect(result.continue).toBe(true);
    expect(pi.entries[pi.entries.length - 1]?.data).toMatchObject({ condition: "restored goal", unreadableStreak: 1 });
  });

  test("session_start folds hostile restored counters to usable bounds", async () => {
    const pi = fakePi(judgeStdout("met", "ok"));
    goalLoopExtension(pi as any);
    const notes: string[] = [];
    const ctx = {
      cwd: "/proj",
      sessionManager: { getEntries: () => [{ type: "custom", customType: "goal-loop-goal", data: { condition: "hostile goal", continuations: -100, maxContinuations: Infinity } }] },
      ui: { notify: (text: string) => notes.push(text) },
    };
    const start = pi.handlers.get("session_start") as (e: any, c: any) => any;
    start({}, ctx);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("", ctx);
    expect(notes.join("\n")).toContain("(0/8 continuations)");
  });

  // SPEC: "/goal with no arguments shows status" — bare /goal must not disarm.
  test("bare /goal shows status and keeps the armed goal judging", async () => {
    const pi = fakePi(judgeStdout("not_met", "no test output in evidence"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    const { ctx, notes } = notifyCapture();
    await command.handler("some goal", ctx);
    await command.handler("", ctx);
    expect(notes.join("\n")).toContain("some goal");
    expect(pi.entries).toHaveLength(1);
    expect(pi.entries[0]?.data).toMatchObject({ condition: "some goal" });
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const settleOutcome = await handler(settleEvent(), ctx);
    expect(settleOutcome.continue).toBe(true);
    expect(pi.execCalls).toHaveLength(1);
  });

  test("bare /goal with nothing armed says so and persists nothing", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    const { ctx, notes } = notifyCapture();
    await command.handler("  ", ctx);
    expect(notes.join("\n")).toContain("no goal armed");
    expect(pi.entries).toHaveLength(0);
    expect(pi.sent).toHaveLength(0);
  });

  test("/goal clear disarms; later settle is a no-op", async () => {
    const pi = fakePi(judgeStdout("not_met", "x"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    await command.handler("clear", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    expect(await handler(settleEvent(), ctxWith())).toBeUndefined();
    expect(pi.execCalls).toHaveLength(0);
  });

  // The installed instruction block (packages/harness/src/instructions.ts) promises
  // "Typing exactly `stop` ... disarms the goal" — for Pi that word arrives as an
  // ordinary user prompt, not a /goal command, so the settle handler must disarm
  // on it before spending an evaluator generation.
  test.each(["stop", "Stop", " stop "])("bare typed %j disarms at settle without an evaluator generation", async (typed) => {
    const pi = fakePi(judgeStdout("not_met", "x"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(
      { ...settleEvent(), context: { contextMessages: [{ role: "user", content: typed }, { role: "assistant", content: [{ type: "text", text: "Stopped." }] }] } },
      ctxWith(),
    );
    expect(pi.execCalls).toHaveLength(0);
    expect(result.continue).toBeUndefined();
    expect(result.entries[0].display).toBe(true);
    expect(result.entries[0].content).toContain("disarmed");
    expect(pi.entries[pi.entries.length - 1]?.data).toEqual({ condition: null });
    expect(await handler(settleEvent(), ctxWith())).toBeUndefined();
    expect(pi.execCalls).toHaveLength(0);
  });

  test("bare stop sent as text blocks also disarms at settle", async () => {
    const pi = fakePi(judgeStdout("not_met", "x"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(
      { ...settleEvent(), context: { contextMessages: [{ role: "user", content: [{ type: "text", text: "stop" }] }, { role: "assistant", content: "ok" }] } },
      ctxWith(),
    );
    expect(pi.execCalls).toHaveLength(0);
    expect(result.entries[0].content).toContain("disarmed");
  });

  test("a user prompt merely containing stop still gets judged", async () => {
    const pi = fakePi(judgeStdout("not_met", "no test output in evidence"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(
      { ...settleEvent(), context: { contextMessages: [{ role: "user", content: "please stop when the tests pass" }, { role: "assistant", content: [{ type: "text", text: "done so far" }] }] } },
      ctxWith(),
    );
    expect(pi.execCalls).toHaveLength(1);
    expect(result.continue).toBe(true);
  });

  // The Pi extension accepts the clear aliases stop/off/reset/none/cancel case-insensitively
  // and must disarm on them instead of arming a goal called "stop".
  test.each(["stop", "off", "reset", "none", "cancel", "CLEAR", "Stop"])("/goal %s alias disarms; later settle is a no-op", async (alias) => {
    const pi = fakePi(judgeStdout("not_met", "x"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("some goal", ctxWith());
    await command.handler(alias, ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    expect(await handler(settleEvent(), ctxWith())).toBeUndefined();
    expect(pi.execCalls).toHaveLength(0);
    expect(pi.sent).toHaveLength(1); // only the initial arm kickoff; the alias sent nothing
    expect(pi.entries[pi.entries.length - 1]?.data).toEqual({ condition: null });
  });

  test("settle reads evidence from event.messages when context is absent", async () => {
    const pi = fakePi(judgeStdout("not_met", "no test output in evidence"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("all tests pass", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(
      { ...settleEvent(), context: undefined, messages: [{ role: "user", content: "work" }, { role: "assistant", content: "I changed files and ran tests." }] },
      ctxWith(),
    );
    expect(pi.execCalls[0]?.args.join(" ")).toContain("I changed files and ran tests.");
    expect(result.continue).toBe(true);
  });

  test("settle with no context and no messages judges empty evidence", async () => {
    const pi = fakePi(judgeStdout("not_met", "no test output in evidence"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("all tests pass", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler({ ...settleEvent(), context: undefined, messages: undefined }, ctxWith());
    expect(pi.execCalls[0]?.args.join(" ")).toContain("(the worker produced no text)");
    expect(result.continue).toBe(true);
  });

  test("settle treats a text-less assistant block array as empty evidence", async () => {
    const pi = fakePi(judgeStdout("not_met", "no test output in evidence"));
    goalLoopExtension(pi as any);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("all tests pass", ctxWith());
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(
      { ...settleEvent(), context: { contextMessages: [{ role: "user", content: "work" }, { role: "assistant", content: [{ type: "thinking", thinking: "hmm" }] }] } },
      ctxWith(),
    );
    expect(pi.execCalls[0]?.args.join(" ")).toContain("(the worker produced no text)");
    expect(result.continue).toBe(true);
  });

  test("session_start survives a throwing entry read and stays unarmed", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const start = pi.handlers.get("session_start") as (e: any, c: any) => any;
    const notes: string[] = [];
    const ctx = {
      cwd: "/proj",
      sessionManager: { getEntries: () => { throw new Error("boom"); } },
      ui: { notify: (text: string) => notes.push(text) },
    };
    expect(() => start({}, ctx)).not.toThrow();
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("", ctx);
    expect(notes.join("\n")).toContain("no goal armed");
  });

  test("session_start discards a restored goal when a later entry is invalid", async () => {
    const pi = fakePi();
    goalLoopExtension(pi as any);
    const start = pi.handlers.get("session_start") as (e: any, c: any) => any;
    const notes: string[] = [];
    const ctx = {
      cwd: "/proj",
      sessionManager: {
        getEntries: () => [
          { type: "custom", customType: "goal-loop-goal", data: { condition: "first goal" } },
          { type: "custom", customType: "goal-loop-goal", data: { condition: "   " } },
        ],
      },
      ui: { notify: (text: string) => notes.push(text) },
    };
    start({}, ctx);
    const command = pi.commands.get("goal") as { handler: (args: string, ctx: any) => any };
    await command.handler("", ctx);
    expect(notes.join("\n")).toContain("no goal armed");
  });

  test("settle disarms once the restored continuation cap is reached", async () => {
    const pi = fakePi(judgeStdout("not_met", "still broken"));
    goalLoopExtension(pi as any);
    const start = pi.handlers.get("session_start") as (e: any, c: any) => any;
    start({}, ctxWith([{ type: "custom", customType: "goal-loop-goal", data: { condition: "capped goal", continuations: 1, maxContinuations: 1 } }]));
    const handler = pi.handlers.get("agent_before_settle") as (e: any, c: any) => any;
    const result = await handler(settleEvent(), ctxWith());
    expect(result.continue).toBeUndefined();
    expect(result.entries[0].content).toContain("continuation cap 1 reached");
    expect(pi.entries[pi.entries.length - 1]?.data).toEqual({ condition: null });
  });
});

describe("stop marker", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
  });
  const scratch = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "pi-extension-run-state-"));
    dirs.push(dir);
    return dir;
  };

  test("isGoalLoopStopped reads the project marker", () => {
    const home = scratch();
    const project = scratch();
    expect(isGoalLoopStopped(project, { HOME: home })).toBe(false);
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    writeFileSync(join(project, ".goal-loop", "stopped"), "");
    expect(isGoalLoopStopped(project, { HOME: home })).toBe(true);
  });

  test("isGoalLoopStopped fails closed for a looping project marker symlink", () => {
    const home = scratch();
    const project = scratch();
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    symlinkSync("stopped", join(project, ".goal-loop", "stopped"));
    expect(isGoalLoopStopped(project, { HOME: home })).toBe(true);
  });

  test("a symlink to an existing marker counts as present", () => {
    const home = scratch();
    const project = scratch();
    const target = join(project, "existing-marker");
    writeFileSync(target, "");
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    symlinkSync(target, join(project, ".goal-loop", "stopped"));
    expect(isGoalLoopStopped(project, { HOME: home })).toBe(true);
  });

  test("a global stop marker registers no command and no handler", () => {
    const home = scratch();
    mkdirSync(join(home, "goal-loop"), { recursive: true });
    writeFileSync(join(home, "goal-loop", "stopped"), "");
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = home;
    try {
      const pi = fakePi();
      goalLoopExtension(pi as any);
      expect(pi.commands.size).toBe(0);
      expect(pi.handlers.size).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });

  test("a dangling global marker symlink registers no command or handler", () => {
    const home = scratch();
    mkdirSync(join(home, "goal-loop"), { recursive: true });
    symlinkSync(join(home, "missing-target"), join(home, "goal-loop", "stopped"));
    const saved = process.env.XDG_CONFIG_HOME;
    process.env.XDG_CONFIG_HOME = home;
    try {
      const pi = fakePi();
      goalLoopExtension(pi as any);
      expect(pi.commands.size).toBe(0);
      expect(pi.handlers.size).toBe(0);
    } finally {
      if (saved === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = saved;
    }
  });
});
