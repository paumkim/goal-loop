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
    for (const id of ["opencode", "claude-code", "codex", "pi", "kilo", "cline", "kiro", "img"]) expect(text).toContain(id);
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

  test("install --harness img exits 2 with the unidentified-target reason", async () => {
    const { io, out } = capture();
    expect(await main(["install", "--harness", "img"], io)).toBe(2);
    expect(out.join("")).toContain("not identified");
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

  test("detect --json emits the eight detections", async () => {
    const { io, out } = capture();
    expect(await main(["detect", "--json"], io)).toBe(0);
    const parsed = JSON.parse(out.join("")) as Array<{ id: string }>;
    expect(parsed).toHaveLength(8);
  });

  test("doctor --harness img reports not on PATH and exits 1", async () => {
    const { io, out } = capture();
    expect(await main(["doctor", "--harness", "img"], io)).toBe(1);
    expect(out.join("")).toContain("img: not on PATH");
  });
});
