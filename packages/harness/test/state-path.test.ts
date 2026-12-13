import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { armState, clearState, loadState } from "../src/state.ts";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-state-path-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const stateDir = () => join(dir, ".goal-loop", "harness");
const canonical = (id: string) => join(stateDir(), `${id}-state.json`);
const legacy = (id: string) => join(stateDir(), `${id}.json`);
const writeState = (path: string, condition: string) => {
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ condition, continuations: 2, maxContinuations: 8, updatedAt: "" })}\n`, "utf8");
};

describe("harness state path (documented <id>-state.json)", () => {
  test("armState writes the documented -state.json path and loadState round-trips it", () => {
    armState(dir, "claude-code", "tests pass", 8, () => 0);
    expect(existsSync(canonical("claude-code"))).toBe(true);
    expect(existsSync(legacy("claude-code"))).toBe(false);
    expect(loadState(dir, "claude-code")?.condition).toBe("tests pass");
  });

  test("a hand-written file at the documented path loads", () => {
    writeState(canonical("codex"), "documented layout");
    expect(loadState(dir, "codex")?.condition).toBe("documented layout");
  });

  test("a hand-written file with hostile numeric caps folds to usable bounds", () => {
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(canonical("codex"), '{"condition":"x","continuations":-100,"maxContinuations":1e999,"updatedAt":""}\n', "utf8");
    const state = loadState(dir, "codex");
    expect(state?.continuations).toBe(0);
    expect(state?.maxContinuations).toBe(8);
  });

  test("a legacy <id>.json still loads when the canonical file is absent", () => {
    writeState(legacy("codex"), "armed before the rename");
    expect(loadState(dir, "codex")?.condition).toBe("armed before the rename");
  });

  test("the canonical file wins when both names exist", () => {
    writeState(legacy("codex"), "legacy");
    writeState(canonical("codex"), "canonical");
    expect(loadState(dir, "codex")?.condition).toBe("canonical");
  });

  test("clearState removes both the canonical and the legacy file", () => {
    writeState(legacy("codex"), "legacy");
    writeState(canonical("codex"), "canonical");
    clearState(dir, "codex");
    expect(existsSync(canonical("codex"))).toBe(false);
    expect(existsSync(legacy("codex"))).toBe(false);
    clearState(dir, "codex");
    expect(loadState(dir, "codex")).toBeUndefined();
  });
});
