import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { armState, clearState, loadState, saveState } from "../src/state.ts";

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

  test("a malformed state file reads as no state instead of throwing", () => {
    mkdirSync(stateDir(), { recursive: true });
    writeFileSync(canonical("codex"), "{not json\n", "utf8");
    expect(loadState(dir, "codex")).toBeUndefined();
  });

  test("armState and saveState fold hostile caps instead of writing them verbatim", () => {
    expect(armState(dir, "codex", "x", Infinity, () => 0).maxContinuations).toBe(8);
    expect(JSON.parse(readFileSync(canonical("codex"), "utf8")).maxContinuations).toBe(8);
    expect(armState(dir, "codex", "x", -100, () => 0).maxContinuations).toBe(8);
    expect(armState(dir, "codex", "x", 2.7, () => 0).maxContinuations).toBe(2);
    saveState(dir, "codex", { condition: "x", continuations: -100, maxContinuations: Infinity, updatedAt: "" });
    const raw = JSON.parse(readFileSync(canonical("codex"), "utf8"));
    expect(raw.continuations).toBe(0);
    expect(raw.maxContinuations).toBe(8);
    expect(loadState(dir, "codex")?.continuations).toBe(0);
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

  test("clearState surfaces a non-absence removal failure", () => {
    mkdirSync(canonical("codex"), { recursive: true });
    expect(() => clearState(dir, "codex")).toThrow();
    expect(existsSync(canonical("codex"))).toBe(true);
  });

  test("arm and save reject a symlinked harness directory without outside writes", () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(project, ".goal-loop", "harness"));
    const state = { condition: "x", continuations: 0, maxContinuations: 8, updatedAt: "" };

    expect(() => armState(project, "codex", "x", 8, () => 0)).toThrow(/outside the project root/);
    expect(() => saveState(project, "codex", state)).toThrow(/outside the project root/);
    expect(readdirSync(outside)).toEqual([]);
  });

  test("disarm rejects a symlinked harness directory and leaves outside state intact", () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    const outsideState = join(outside, "codex-state.json");
    mkdirSync(join(project, ".goal-loop"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(project, ".goal-loop", "harness"));
    writeFileSync(outsideState, "keep");

    expect(() => clearState(project, "codex")).toThrow(/outside the project root/);
    expect(readFileSync(outsideState, "utf8")).toBe("keep");
  });

  test("save rejects a symlinked atomic temporary path", () => {
    const project = join(dir, "project");
    const outside = join(dir, "outside");
    const directory = join(project, ".goal-loop", "harness");
    const outsideState = join(outside, "state.json");
    const path = join(directory, "codex-state.json");
    mkdirSync(directory, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(outsideState, "keep");
    symlinkSync(outsideState, `${path}.tmp-${process.pid}`);
    const state = { condition: "x", continuations: 0, maxContinuations: 8, updatedAt: "" };

    expect(() => saveState(project, "codex", state)).toThrow(/outside the project root/);
    expect(readFileSync(outsideState, "utf8")).toBe("keep");
    expect(existsSync(path)).toBe(false);
  });
});
