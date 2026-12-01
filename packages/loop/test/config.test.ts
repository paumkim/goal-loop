import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, initConfig, loadConfig, configPath } from "../src/config.ts";

describe("loop config", () => {
  test("maxLoops defaults to the bounded five", () => {
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
    const cfg = initConfig({ parent: "ses_parent", cwd });
    expect(DEFAULTS.maxLoops).toBe(5);
    expect(cfg.maxLoops).toBe(5);
    expect(loadConfig(cwd).maxLoops).toBe(5);
  });

  test("init and load keep a per-run maxLoops override", () => {
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
    initConfig({ parent: "ses_parent", cwd, maxLoops: 9 });
    expect(loadConfig(cwd).maxLoops).toBe(9);
  });

  test("older configs without maxLoops load at the default", () => {
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
    mkdirSync(join(cwd, DEFAULTS.dir), { recursive: true });
    writeFileSync(configPath(cwd), JSON.stringify({ parent: "ses_parent", dir: join(cwd, DEFAULTS.dir) }));
    expect(loadConfig(cwd).maxLoops).toBe(5);
  });

  test("malformed numeric init options fall back to defaults so the hard cap cannot be disabled", () => {
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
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
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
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

  test("maxLoops=0 or negative is clamped to 1 so the loop cannot silently do no work", () => {
    for (const maxLoops of [0, -3]) {
      const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
      const cfg = initConfig({ parent: "ses_parent", cwd, maxLoops });
      expect(cfg.maxLoops).toBe(1);
      expect(loadConfig(cwd).maxLoops).toBe(1);
    }
    // And from a hand-written config.json, not only init().
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
    mkdirSync(join(cwd, DEFAULTS.dir), { recursive: true });
    writeFileSync(configPath(cwd), JSON.stringify({ parent: "ses_parent", maxLoops: 0 }));
    expect(loadConfig(cwd).maxLoops).toBe(1);
  });

  test("minQueue below 1 is clamped so the planner can always stock the queue", () => {
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
    expect(initConfig({ parent: "ses_parent", cwd, minQueue: 0 }).minQueue).toBe(1);
  });

  test("cliPath defaults to an absolute launcher that exists", () => {
    const cwd = mkdtempSync(join(tmpdir(), "loop-c-"));
    const cfg = initConfig({ parent: "ses_parent", cwd });
    expect(cfg.cliPath).toBeDefined();
    expect(cfg.cliPath!.startsWith("/")).toBe(true);
    expect(cfg.cliPath!.endsWith("packages/loop/bin/loop.mjs")).toBe(true);
  });
});
