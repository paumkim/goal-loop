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
});
