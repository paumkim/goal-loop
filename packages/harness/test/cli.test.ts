import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, type CliIo } from "../src/cli.ts";

let dir = "";
const savedCwd = process.cwd();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-cli-"));
  process.chdir(dir);
});
afterEach(() => {
  process.chdir(savedCwd);
  rmSync(dir, { recursive: true, force: true });
});

function capture(stdinText = ""): { io: CliIo; out: string[] } {
  const out: string[] = [];
  return {
    out,
    io: {
      write: (text) => out.push(text),
      line: (text) => out.push(`${text}\n`),
      readStdin: async () => stdinText,
    },
  };
}

describe("cli", () => {
  test("list shows all eight harness ids with tiers", async () => {
    const { io, out } = capture();
    expect(await main(["list"], io)).toBe(0);
    const text = out.join("");
    for (const id of ["opencode", "claude-code", "codex", "pi", "kilo", "cline", "kiro", "oh-my-pi"]) expect(text).toContain(id);
    expect(text).toContain("tier A");
  });

  test("unknown harness id exits 2 naming valid ids", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "aider"], io)).toBe(2);
    expect(out.join("")).toContain('unknown harness "aider"');
  });

  test("install --harness opencode explains the plugin installer owns it", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "opencode"], io)).toBe(0);
    expect(out.join("")).toContain("bin/goal-loop.mjs");
  });

  test("install --harness oh-my-pi merges instructions and reports the family-inferred note", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "oh-my-pi"], io)).toBe(0);
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(true);
    expect(out.join("")).toContain("Pi-family");
  });

  test("arm refuses harnesses without a stop-hook tier", async () => {
    const { io, out } = capture();
    expect(await main(["arm", "--harness", "kilo", "some goal"], io)).toBe(2);
    expect(out.join("")).toContain("no stop-hook tier");
  });

  test("arm + hook round-trip through the CLI io", async () => {
    const armCap = capture();
    expect(await main(["arm", "--harness", "claude-code", "tests pass"], armCap.io)).toBe(0);
    const state = JSON.parse(readFileSync(join(dir, ".goal-loop", "harness", "claude-code.json"), "utf8")) as Record<string, unknown>;
    expect(state.condition).toBe("tests pass");
    expect(existsSync(join(dir, ".goal-loop", "harness", "claude-code.json"))).toBe(true);
  });

  test("unknown flag exits 2 naming the flag instead of silently defaulting", async () => {
    const { io, out } = capture();
    // A typo'd --max-turn must not fall back to the default turn cap.
    expect(await main(["goal", "--harness", "kilo", "--max-turn", "3", "fix the parser"], io)).toBe(2);
    expect(out.join("")).toContain("unknown flag: --max-turn");
  });

  test("unknown flag does not swallow the next positional", async () => {
    const { io, out } = capture();
    expect(await main(["goal", "--harness", "kilo", "--jsonn", "fix bug"], io)).toBe(2);
    const text = out.join("");
    expect(text).toContain("unknown flag: --jsonn");
    expect(text).not.toContain("goal needs a condition");
  });

  test("unknown --flag=value and --boolean=value exit 2", async () => {
    const unknown = capture();
    expect(await main(["detect", "--jsonn=true"], unknown.io)).toBe(2);
    expect(unknown.out.join("")).toContain("unknown flag: --jsonn");
    const booleanValue = capture();
    expect(await main(["detect", "--json=true"], booleanValue.io)).toBe(2);
    expect(booleanValue.out.join("")).toContain("--json does not take a value");
  });

  test("goal rejects an unusable --max-turns before generating", async () => {
    for (const bad of ["abc", "0"]) {
      const { io, out } = capture();
      expect(await main(["goal", "--harness", "kilo", "condition", "--max-turns", bad], io)).toBe(2);
      expect(out.join("")).toContain(`--max-turns must be a positive number, got "${bad}"`);
    }
  });

  test("detect --json emits the eight detections", async () => {
    const { io, out } = capture();
    expect(await main(["detect", "--json"], io)).toBe(0);
    const parsed = JSON.parse(out.join("")) as Array<{ id: string }>;
    expect(parsed).toHaveLength(8);
  });

  test("doctor --harness oh-my-pi reports not on PATH and exits 1", async () => {
    const { io, out } = capture();
    expect(await main(["doctor", "--harness", "oh-my-pi"], io)).toBe(1);
    expect(out.join("")).toContain("oh-my-pi: not on PATH");
  });
});
