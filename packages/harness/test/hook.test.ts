import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleStopHook } from "../src/hook.ts";
import { providerById } from "../src/registry.ts";
import { armState, loadState } from "../src/state.ts";
import type { GenerateFn } from "../src/types.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-hook-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const fakeVerdict = (verdict: string, reason = "because"): GenerateFn => async () => JSON.stringify({ verdict, reason });
const stdin = (text: string) => JSON.stringify({ hook_event_name: "Stop", last_assistant_message: text, session_id: "s1" });

describe("stop hook handler", () => {
  test("no armed state allows the stop and never generates", async () => {
    let generated = false;
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("done"),
      deps: { generate: async () => { generated = true; return ""; } },
    });
    expect(result.outcome).toBe("no-state");
    expect(result.stdout).toBe("{}");
    expect(generated).toBe(false);
  });

  test("a stop marker allows the stop without generating and keeps the armed state", async () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    mkdirSync(join(dir, ".goal-loop"), { recursive: true });
    writeFileSync(join(dir, ".goal-loop", "stopped"), "");
    let generated = false;
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("done"),
      deps: { generate: async () => { generated = true; return ""; } },
    });
    expect(result.outcome).toBe("allow-stopped");
    expect(result.stdout).toBe("{}");
    expect(generated).toBe(false);
    // start resumes the goal: the armed state survives the stop
    expect(loadState(dir, "claude-code")).toBeDefined();
  });

  test("not_met continues in the provider dialect and counts the continuation", async () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("I ran nothing yet"),
      deps: { generate: fakeVerdict("not_met", "no test output in evidence") },
    });
    expect(result.outcome).toBe("continue");
    const decision = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(decision.decision).toBe("block");
    expect(String(decision.reason)).toContain("no test output in evidence");
    expect(loadState(dir, "claude-code")?.continuations).toBe(1);
  });

  test("cline journal hook persists the verdict count and renders no continuation", async () => {
    armState(dir, "cline", "tests pass", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("cline"),
      dir,
      stdinText: stdin("I ran nothing yet"),
      deps: { generate: fakeVerdict("not_met", "no test output in evidence") },
    });
    expect(result.outcome).toBe("continue");
    expect(result.stdout).toBe("");
    const state = loadState(dir, "cline");
    expect(state?.continuations).toBe(1);
    expect(state?.lastReason).toBe("no test output in evidence");
  });

  test("met clears state and allows", async () => {
    armState(dir, "codex", "tests pass", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("codex"),
      dir,
      stdinText: stdin("bun test: 12 pass"),
      deps: { generate: fakeVerdict("met", "12 pass shown") },
    });
    expect(result.outcome).toBe("allow-met");
    expect(result.stdout).toBe("{}");
    expect(loadState(dir, "codex")).toBeUndefined();
  });

  test("met does not allow when state clearing fails", async () => {
    armState(dir, "codex", "tests pass", 8, () => 0);
    mkdirSync(join(dir, ".goal-loop", "harness", "codex.json"), { recursive: true });
    await expect(handleStopHook({
      provider: providerById("codex"),
      dir,
      stdinText: stdin("done"),
      deps: { generate: fakeVerdict("met", "done") },
    })).rejects.toThrow();
  });

  test("unreadable verdict pauses the goal and allows the stop", async () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("done"),
      deps: { generate: async () => "looks good to me" },
    });
    expect(result.outcome).toBe("allow-unreadable");
    expect(result.stdout).toBe("{}");
    expect(loadState(dir, "claude-code")?.paused).toContain("unreadable");
  });

  test("evaluator generation failure pauses instead of looping", async () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("done"),
      deps: { generate: async () => { throw new Error("binary missing"); } },
    });
    expect(result.outcome).toBe("allow-unreadable");
    expect(loadState(dir, "claude-code")?.paused).toContain("binary missing");
  });

  test("a hostile evaluator generation failure pauses with the unprintable fallback", async () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("done"),
      deps: { generate: async () => { throw Object.create(null); } },
    });
    expect(result.outcome).toBe("allow-unreadable");
    expect(loadState(dir, "claude-code")?.paused).toContain("[unprintable value]");
  });

  test("continuation cap pauses and allows", async () => {
    armState(dir, "claude-code", "tests pass", 1, () => 0);
    const deps = { generate: fakeVerdict("not_met", "still no") };
    const first = await handleStopHook({ provider: providerById("claude-code"), dir, stdinText: stdin("try 1"), deps });
    expect(first.outcome).toBe("continue");
    const second = await handleStopHook({ provider: providerById("claude-code"), dir, stdinText: stdin("try 2"), deps });
    expect(second.outcome).toBe("allow-cap");
    expect(loadState(dir, "claude-code")?.paused).toContain("cap");
  });

  test("paused state allows without generating again", async () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    await handleStopHook({ provider: providerById("claude-code"), dir, stdinText: stdin("x"), deps: { generate: async () => "junk" } });
    let generated = false;
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("x again"),
      deps: { generate: async () => { generated = true; return "{}"; } },
    });
    expect(result.outcome).toBe("allow-paused");
    expect(generated).toBe(false);
  });

  test("evidence reaches the evaluator prompt", async () => {
    armState(dir, "claude-code", "condition X", 8, () => 0);
    let seenPrompt = "";
    await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: stdin("my final summary text"),
      deps: {
        generate: async (_p, req) => {
          seenPrompt = req.prompt;
          expect(req.noTools).toBe(true);
          return JSON.stringify({ verdict: "met", reason: "ok" });
        },
      },
    });
    expect(seenPrompt).toContain("my final summary text");
    expect(seenPrompt).toContain("condition X");
  });

  test("impossible clears the armed state and allows the stop", async () => {
    armState(dir, "codex", "this condition contradicts itself", 8, () => 0);
    const result = await handleStopHook({
      provider: providerById("codex"),
      dir,
      stdinText: stdin("the condition cannot be met as stated"),
      deps: { generate: fakeVerdict("impossible", "contradictory condition") },
    });
    expect(result.outcome).toBe("allow-impossible");
    expect(result.stdout).toBe("{}");
    expect(loadState(dir, "codex")).toBeUndefined();
  });

  test("message.content text blocks are joined as evidence", async () => {
    armState(dir, "claude-code", "condition Y", 8, () => 0);
    let seenPrompt = "";
    const result = await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: JSON.stringify({
        hook_event_name: "Stop",
        message: {
          content: [
            { type: "text", text: "first part " },
            { type: "tool_use", name: "bash" },
            { type: "text", text: "second part" },
          ],
        },
        session_id: "s1",
      }),
      deps: {
        generate: async (_p, req) => {
          seenPrompt = req.prompt;
          return JSON.stringify({ verdict: "not_met", reason: "gap" });
        },
      },
    });
    expect(result.outcome).toBe("continue");
    expect(seenPrompt).toContain("first part second part");
  });

  test("message.content string is evidence", async () => {
    armState(dir, "claude-code", "condition Z", 8, () => 0);
    let seenPrompt = "";
    await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: JSON.stringify({ hook_event_name: "Stop", message: { content: "plain string evidence" }, session_id: "s1" }),
      deps: {
        generate: async (_p, req) => {
          seenPrompt = req.prompt;
          return JSON.stringify({ verdict: "met", reason: "ok" });
        },
      },
    });
    expect(seenPrompt).toContain("plain string evidence");
  });

  test("message.content of an unsupported type is ignored, not stringified into evidence", async () => {
    armState(dir, "claude-code", "condition W", 8, () => 0);
    let seenPrompt = "";
    await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: JSON.stringify({ hook_event_name: "Stop", message: { content: 42 }, session_id: "s1" }),
      deps: {
        generate: async (_p, req) => {
          seenPrompt = req.prompt;
          return JSON.stringify({ verdict: "met", reason: "ok" });
        },
      },
    });
    expect(seenPrompt).toContain("(the worker produced no text)");
    expect(seenPrompt).not.toContain("42");
  });

  test("a non-object message contributes no evidence", async () => {
    armState(dir, "claude-code", "condition V", 8, () => 0);
    let seenPrompt = "";
    await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: JSON.stringify({ hook_event_name: "Stop", message: ["not", "a", "record"], session_id: "s1" }),
      deps: {
        generate: async (_p, req) => {
          seenPrompt = req.prompt;
          return JSON.stringify({ verdict: "met", reason: "ok" });
        },
      },
    });
    expect(seenPrompt).toContain("(the worker produced no text)");
  });

  test("a non-string last_assistant_message falls back to message.content", async () => {
    armState(dir, "claude-code", "condition U", 8, () => 0);
    let seenPrompt = "";
    await handleStopHook({
      provider: providerById("claude-code"),
      dir,
      stdinText: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: 42, message: { content: "fallback evidence" }, session_id: "s1" }),
      deps: {
        generate: async (_p, req) => {
          seenPrompt = req.prompt;
          return JSON.stringify({ verdict: "met", reason: "ok" });
        },
      },
    });
    expect(seenPrompt).toContain("fallback evidence");
  });

  test("hook rejects a symlinked state directory before generating", async () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    const outsideState = join(outside, "claude-code-state.json");
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(project, ".goal-loop", "harness"));
    writeFileSync(outsideState, JSON.stringify({ condition: "tests pass", continuations: 0, maxContinuations: 8, updatedAt: "" }));
    let generated = false;

    await expect(handleStopHook({
      provider: providerById("claude-code"),
      dir: project,
      stdinText: stdin("done"),
      deps: { generate: async () => { generated = true; return ""; } },
    })).rejects.toThrow(/outside the project root/);
    expect(generated).toBe(false);
    expect(readFileSync(outsideState, "utf8")).toContain("tests pass");
  });
});
