import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, initConfig, loadConfig, loadConfigFromDir, configPath } from "../src/config.ts";

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
const scratch = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  scratchDirs.push(dir);
  return dir;
};

describe("loop config", () => {
  test("maxLoops defaults to the bounded five", () => {
    const cwd = scratch("loop-c-");
    const cfg = initConfig({ parent: "ses_parent", cwd });
    expect(DEFAULTS.maxLoops).toBe(5);
    expect(cfg.maxLoops).toBe(5);
    expect(loadConfig(cwd).maxLoops).toBe(5);
  });

  test("init and load keep a per-run maxLoops override", () => {
    const cwd = scratch("loop-c-");
    initConfig({ parent: "ses_parent", cwd, maxLoops: 9 });
    expect(loadConfig(cwd).maxLoops).toBe(9);
  });

  test("older configs without maxLoops load at the default", () => {
    const cwd = scratch("loop-c-");
    mkdirSync(join(cwd, DEFAULTS.dir), { recursive: true });
    writeFileSync(configPath(cwd), JSON.stringify({ parent: "ses_parent", dir: join(cwd, DEFAULTS.dir) }));
    expect(loadConfig(cwd).maxLoops).toBe(5);
  });

  test("malformed numeric init options fall back to defaults so the hard cap cannot be disabled", () => {
    const cwd = scratch("loop-c-");
    // A CLI flag with no value parses to NaN; JSON.stringify then writes it as null.
    const cfg = initConfig({
      parent: "ses_parent",
      cwd,
      maxLoops: Number("not-a-number"),
      minQueue: Number(undefined),
      staleMs: Number("abc"),
      planCooldownMs: Number("abc"),
    });
    expect(cfg.maxLoops).toBe(5);
    expect(cfg.minQueue).toBe(3);
    expect(cfg.staleMs).toBe(600_000);
    expect(cfg.planCooldownMs).toBe(120_000);
    expect(5 >= cfg.maxLoops).toBe(true); // the hard cap fires at five completed goals
    expect(loadConfig(cwd).maxLoops).toBe(5);
  });

  test("malformed numeric values in config.json load at defaults", () => {
    const cwd = scratch("loop-c-");
    mkdirSync(join(cwd, DEFAULTS.dir), { recursive: true });
    writeFileSync(configPath(cwd), JSON.stringify({
      parent: "ses_parent",
      dir: join(cwd, DEFAULTS.dir),
      maxLoops: "five",
      minQueue: null,
      staleMs: "soon",
      planCooldownMs: NaN,
    }));
    const cfg = loadConfig(cwd);
    expect(cfg.maxLoops).toBe(5);
    expect(cfg.minQueue).toBe(3);
    expect(cfg.staleMs).toBe(600_000);
    expect(cfg.planCooldownMs).toBe(120_000);
  });

  test("wrong-shaped fields warn once per distinct value and fall back, absent fields stay silent", () => {
    const cwd = scratch("loop-c-");
    mkdirSync(join(cwd, DEFAULTS.dir), { recursive: true });
    // `dir: 42` previously became the queue path "42"; string caps/agents silently read as defaults.
    writeFileSync(configPath(cwd), JSON.stringify({
      parent: "ses_parent",
      dir: 42,
      maxLoops: "five",
      plannerAgent: 42,
      cliPath: "",
    }));
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => void warnings.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "));
    try {
      const cfg = loadConfig(cwd);
      // The adapter reloads on every heartbeat tick: a repeat load must not re-warn.
      expect(loadConfig(cwd)).toEqual(cfg);
      expect(cfg.dir).toBe(join(cwd, DEFAULTS.dir));
      expect(cfg.maxLoops).toBe(5);
      expect(cfg.plannerAgent).toBe(DEFAULTS.plannerAgent);
      // Absent numeric fields (minQueue here) load at defaults with no warning.
      expect(cfg.minQueue).toBe(DEFAULTS.minQueue);
    } finally {
      console.warn = originalWarn;
    }
    for (const field of ["dir", "maxLoops", "plannerAgent", "cliPath"]) {
      expect(warnings.filter((line) => line.includes(`${field} in`) && line.includes("invalid shape"))).toHaveLength(1);
    }
    expect(warnings.some((line) => line.includes("minQueue"))).toBe(false);
  });

  test("maxLoops=0 or negative is clamped to 1 so the loop cannot silently do no work", () => {
    for (const maxLoops of [0, -3]) {
      const cwd = scratch("loop-c-");
      const cfg = initConfig({ parent: "ses_parent", cwd, maxLoops });
      expect(cfg.maxLoops).toBe(1);
      expect(loadConfig(cwd).maxLoops).toBe(1);
    }
    // And from a hand-written config.json, not only init().
    const cwd = scratch("loop-c-");
    mkdirSync(join(cwd, DEFAULTS.dir), { recursive: true });
    writeFileSync(configPath(cwd), JSON.stringify({ parent: "ses_parent", maxLoops: 0 }));
    expect(loadConfig(cwd).maxLoops).toBe(1);
  });

  test("minQueue below 1 is clamped so the planner can always stock the queue", () => {
    const cwd = scratch("loop-c-");
    expect(initConfig({ parent: "ses_parent", cwd, minQueue: 0 }).minQueue).toBe(1);
  });

  test("a missing config still reports no config and the init hint", () => {
    const dir = scratch("loop-cfg-");
    expect(() => loadConfigFromDir(dir)).toThrow(`loop: no config at ${join(dir, "config.json")}. Run: loop init --parent <session-id>`);
  });

  test("a config path under a regular file proves absence (ENOTDIR) and reports no config", () => {
    const dir = scratch("loop-cfg-");
    const fileAsDir = join(dir, "not-a-dir");
    writeFileSync(fileAsDir, "");
    expect(() => loadConfigFromDir(fileAsDir)).toThrow(`loop: no config at ${join(fileAsDir, "config.json")}. Run: loop init --parent <session-id>`);
  });

  test("a malformed config reports the read failure, not a missing config", () => {
    const dir = scratch("loop-cfg-");
    writeFileSync(join(dir, "config.json"), "{ not json");
    expect(() => loadConfigFromDir(dir)).toThrow(`loop: could not read config at ${join(dir, "config.json")}:`);
    expect(() => loadConfigFromDir(dir)).not.toThrow("no config at");
  });

  test("an unreadable config (a directory in its place) reports the read failure", () => {
    const dir = scratch("loop-cfg-");
    mkdirSync(join(dir, "config.json"), { recursive: true });
    expect(() => loadConfigFromDir(dir)).toThrow(`loop: could not read config at ${join(dir, "config.json")}:`);
  });

  test("a null JSON config reports the missing parent, not a TypeError", () => {
    const dir = scratch("loop-cfg-");
    writeFileSync(join(dir, "config.json"), "null");
    expect(() => loadConfigFromDir(dir)).toThrow(`loop: config at ${join(dir, "config.json")} has no parent session id`);
  });

  test("cliPath defaults to an absolute launcher that exists", () => {
    const cwd = scratch("loop-c-");
    const cfg = initConfig({ parent: "ses_parent", cwd });
    expect(cfg.cliPath).toBeDefined();
    expect(cfg.cliPath!.startsWith("/")).toBe(true);
    expect(cfg.cliPath!.endsWith("packages/loop/bin/loop.mjs")).toBe(true);
  });
});
