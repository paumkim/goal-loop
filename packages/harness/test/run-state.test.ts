/**
 * The harness-side stop-marker read: same contract as `goal-loop stop` (global marker under
 * the config dir, project marker under `.goal-loop/`), duplicated because this package is
 * self-contained.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isGoalLoopStopped } from "../src/run-state.ts";

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "harness-run-state-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const marker = (file: string): void => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "");
};

describe("isGoalLoopStopped", () => {
  test("false when neither marker exists", () => {
    const home = scratch();
    expect(isGoalLoopStopped(scratch(), { HOME: home })).toBe(false);
  });

  test("the project marker stops that project only", () => {
    const home = scratch();
    const project = scratch();
    marker(join(project, ".goal-loop", "stopped"));
    expect(isGoalLoopStopped(project, { HOME: home })).toBe(true);
    expect(isGoalLoopStopped(scratch(), { HOME: home })).toBe(false);
  });

  test("the global marker stops every project", () => {
    const home = scratch();
    marker(join(home, ".config", "goal-loop", "stopped"));
    expect(isGoalLoopStopped(scratch(), { HOME: home })).toBe(true);
  });

  test("an absolute XDG_CONFIG_HOME selects the global marker dir; a relative one is ignored", () => {
    const home = scratch();
    const xdg = scratch();
    marker(join(xdg, "goal-loop", "stopped"));
    expect(isGoalLoopStopped(scratch(), { HOME: home, XDG_CONFIG_HOME: xdg })).toBe(true);
    expect(isGoalLoopStopped(scratch(), { HOME: home, XDG_CONFIG_HOME: "relative/xdg" })).toBe(false);
  });
});
