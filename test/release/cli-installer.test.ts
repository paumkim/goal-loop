/**
 * Tests for bin/goal-loop.mjs — the install/uninstall CLI for the
 * goal-loop plugin on OpenCode v2.
 *
 * Every test operates on throwaway directories created under the OS temp dir.
 * The real ~/.config/opencode is never touched: scope resolution and home
 * detection are driven by an injected env, never by process.env.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, chmodSync, statSync, symlinkSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync, execFileSync } from "node:child_process";
import { join, isAbsolute, resolve } from "node:path";
import {
  PLUGIN_SPEC,
  resolveScope,
  install,
  uninstall,
  status,
  runCli,
  feedback,
  probeOpencodeVersion,
  opencodeVersionTooOld,
  readUpdatePrefs,
  workFlowConfigPath,
  selectionFromConfig,
  readSelection,
  applySelection,
  describeSelection,
  parseMenuChoice,
  flow,
} from "../../bin/goal-loop.mjs";
import { readFeedbackInbox } from "../../script/diag/feedback-inbox.ts";

/** Scratch dirs this file created, removed when the file ends. (`process.on("exit")` never fires under `bun test`.) */
const scratchDirs: string[] = [];
afterAll(() => {
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
});
function fakeHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "goal-loop-test-home-"));
  scratchDirs.push(dir);
  return dir;
}

function envFor(home: string, xdg?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH ?? "" };
  if (xdg !== undefined) env.XDG_CONFIG_HOME = xdg;
  return env;
}

function writeGlobalConfig(home: string, file: string, content: string): string {
  const dir = join(home, ".config", "opencode");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, file);
  writeFileSync(p, content);
  return p;
}

const STRICT = `{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "test/model"\n}\n`;

describe("resolveScope (detection)", () => {
  test("global scope uses XDG_CONFIG_HOME when set", () => {
    const home = fakeHome();
    const xdg = join(home, "xdg");
    const r = resolveScope(["--global"], { env: envFor(home, xdg), cwd: home });
    expect(r.dir).toBe(join(xdg, "opencode"));
    expect(r.file).toBe(join(xdg, "opencode", "opencode.jsonc"));
    rmSync(home, { recursive: true, force: true });
  });

  test("global scope falls back to ~/.config/opencode", () => {
    const home = fakeHome();
    const r = resolveScope([], { env: envFor(home), cwd: home });
    expect(r.dir).toBe(join(home, ".config", "opencode"));
    rmSync(home, { recursive: true, force: true });
  });

  test("global prefers an existing opencode.jsonc over opencode.json, else opencode.json, else creates opencode.jsonc", () => {
    const home = fakeHome();
    const both = join(home, ".config", "opencode");
    mkdirSync(both, { recursive: true });
    writeFileSync(join(both, "opencode.json"), "{}");
    writeFileSync(join(both, "opencode.jsonc"), "{}");
    expect(resolveScope([], { env: envFor(home), cwd: home }).file).toBe(join(both, "opencode.jsonc"));
    rmSync(join(both, "opencode.jsonc"));
    expect(resolveScope([], { env: envFor(home), cwd: home }).file).toBe(join(both, "opencode.json"));
    rmSync(join(both, "opencode.json"));
    expect(resolveScope([], { env: envFor(home), cwd: home }).file).toBe(join(both, "opencode.jsonc"));
    rmSync(home, { recursive: true, force: true });
  });

  test("project scope follows v2 discovery: opencode.json, then opencode.jsonc, then .opencode/ variants, first existing wins", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    mkdirSync(join(proj, ".opencode"), { recursive: true });
    writeFileSync(join(proj, ".opencode", "opencode.jsonc"), "{}");
    expect(resolveScope(["--project"], { env: envFor(home), cwd: proj }).file).toBe(join(proj, ".opencode", "opencode.jsonc"));
    writeFileSync(join(proj, "opencode.json"), "{}");
    expect(resolveScope(["--project"], { env: envFor(home), cwd: proj }).file).toBe(join(proj, "opencode.json"));
    writeFileSync(join(proj, "opencode.jsonc"), "{}");
    // v2 discovery checks opencode.json before opencode.jsonc — first existing wins
    expect(resolveScope(["--project"], { env: envFor(home), cwd: proj }).file).toBe(join(proj, "opencode.json"));
    rmSync(home, { recursive: true, force: true });
  });

  test("project scope with no existing config creates ./opencode.json (the binary's project default)", () => {
    const home = fakeHome();
    const proj = join(home, "proj2");
    mkdirSync(proj, { recursive: true });
    expect(resolveScope(["--project"], { env: envFor(home), cwd: proj }).file).toBe(join(proj, "opencode.json"));
    rmSync(home, { recursive: true, force: true });
  });
});

describe("install", () => {
  test("creates the global config when none exists (skeleton with $schema and plugins entry)", () => {
    const home = fakeHome();
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const file = join(home, ".config", "opencode", "opencode.jsonc");
    const text = readFileSync(file, "utf8");
    expect(text).toContain(PLUGIN_SPEC);
    expect(text).toContain("$schema");
    expect(r.stdout).toContain("restart opencode");
    rmSync(home, { recursive: true, force: true });
  });

  test("a fresh install prints the one next step: open the project and type `work`", () => {
    const home = fakeHome();
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("type `work`");
    const again = install([], { env: envFor(home), cwd: home });
    expect(again.code).toBe(0);
    expect(again.stdout).toContain("already installed");
    expect(again.stdout).toContain("type `work`");
    rmSync(home, { recursive: true, force: true });
  });

  test("adds the entry to an existing strict-JSON config, preserving unrelated keys", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.json", STRICT);
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain('"model": "test/model"');
    expect(text).toContain(PLUGIN_SPEC);
    expect(JSON.parse(text).plugins).toEqual([PLUGIN_SPEC]);
    rmSync(home, { recursive: true, force: true });
  });

  test("preserves comments and trailing commas in a JSONC config", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(
      home,
      "opencode.jsonc",
      `{\n  // user comment\n  "model": "test/model",\n  "plugins": [\n    "some-other-plugin", // trailing comma, keep me\n  ],\n}\n`,
    );
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("// user comment");
    expect(text).toContain("some-other-plugin");
    expect(text).toContain(PLUGIN_SPEC);
    rmSync(home, { recursive: true, force: true });
  });

  test("accepts a UTF-8 BOM before the first key and keeps it through install and uninstall", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `\uFEFF{\n  "model": "test/model"\n}\n`);
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const installed = readFileSync(file, "utf8");
    expect(installed.startsWith("\uFEFF")).toBe(true);
    expect(installed).toContain(PLUGIN_SPEC);
    const u = uninstall([], { env: envFor(home), cwd: home });
    expect(u.code).toBe(0);
    const restored = readFileSync(file, "utf8");
    expect(restored.startsWith("\uFEFF")).toBe(true);
    expect(restored).not.toContain(PLUGIN_SPEC);
    rmSync(home, { recursive: true, force: true });
  });

  test("backs up the original file next to it (timestamped .bak) before writing", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT.replace("opencode.json", "x"));
    const before = readFileSync(file, "utf8");
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const baks = readdirSync(join(home, ".config", "opencode")).filter((f) => f.startsWith("opencode.jsonc.") && f.endsWith(".bak"));
    expect(baks.length).toBe(1);
    expect(readFileSync(join(home, ".config", "opencode", baks[0]!), "utf8")).toBe(before);
    rmSync(home, { recursive: true, force: true });
  });

  test("is idempotent: second run is 'already installed', exit 0, file byte-identical", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const file = join(home, ".config", "opencode", "opencode.jsonc");
    const first = readFileSync(file, "utf8");
    const r2 = install([], { env: envFor(home), cwd: home });
    expect(r2.code).toBe(0);
    expect(r2.stdout.toLowerCase()).toContain("already installed");
    expect(readFileSync(file, "utf8")).toBe(first);
    rmSync(home, { recursive: true, force: true });
  });

  test("recognises the object form { package: ... } as already installed", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(
      home,
      "opencode.jsonc",
      `{\n  "plugins": [\n    { "package": "${PLUGIN_SPEC}", "options": {} }\n  ]\n}\n`,
    );
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("already installed");
    expect(readFileSync(file, "utf8")).toContain('"options": {}');
    rmSync(home, { recursive: true, force: true });
  });

  test("recognises a local goal-loop checkout as already installed", () => {
    const home = fakeHome();
    const local = join(home, "goal-loop");
    const file = writeGlobalConfig(
      home,
      "opencode.jsonc",
      `{\n  "plugins": [\n    "${local}"\n  ]\n}\n`,
    );
    const before = readFileSync(file, "utf8");
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("already installed");
    expect(readFileSync(file, "utf8")).toBe(before);
    rmSync(home, { recursive: true, force: true });
  });

  test("--dry-run reports but writes nothing (no file, no backup)", () => {
    const home = fakeHome();
    const r = install(["--dry-run"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(existsSync(join(home, ".config", "opencode", "opencode.jsonc"))).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });

  test("--dry-run on an existing config previews the add and keeps the bytes", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    const r = install(["--dry-run"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`dry-run: would add ${PLUGIN_SPEC} to ${file}`);
    expect(readFileSync(file, "utf8")).toBe(STRICT);
    expect(readdirSync(join(home, ".config", "opencode")).filter((n) => n.endsWith(".bak"))).toEqual([]);
    rmSync(home, { recursive: true, force: true });
  });

  test("never writes outside the project scope for --project", () => {
    const home = fakeHome();
    const proj = join(home, "proj3");
    mkdirSync(proj, { recursive: true });
    const xdg = join(home, "xdg");
    const r = install(["--project"], { env: envFor(home, xdg), cwd: proj });
    expect(r.code).toBe(0);
    expect(existsSync(join(proj, "opencode.json"))).toBe(true);
    expect(existsSync(join(xdg, "opencode"))).toBe(false);
    expect(existsSync(join(home, ".config", "opencode"))).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });

  test("project install rejects an opencode.json symlink to an outside file", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    const outside = join(home, "outside");
    const target = join(outside, "opencode.json");
    const link = join(proj, "opencode.json");
    mkdirSync(proj, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(target, STRICT);
    symlinkSync(target, link);

    expect(() => install(["--project"], { env: envFor(home), cwd: proj })).toThrow(/outside the project root/);
    expect(readFileSync(target, "utf8")).toBe(STRICT);
    expect(readdirSync(outside)).toEqual(["opencode.json"]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });

  test("project install rejects a dangling opencode.json link", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    const outside = join(home, "outside");
    const target = join(outside, "opencode.json");
    const link = join(proj, "opencode.json");
    mkdirSync(proj, { recursive: true });
    mkdirSync(outside, { recursive: true });
    symlinkSync(target, link);

    expect(() => install(["--project"], { env: envFor(home), cwd: proj })).toThrow(/canonicalize/);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(outside)).toEqual([]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });

  test("project install guards the derived backup path", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    const outside = join(home, "outside");
    const actual = join(proj, "actual.json");
    mkdirSync(proj, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(actual, STRICT);
    symlinkSync(outside, join(proj, ".opencode"));
    symlinkSync(actual, join(outside, "opencode.json"));

    expect(() => install(["--project"], { env: envFor(home), cwd: proj })).toThrow(/outside the project root/);
    expect(readFileSync(actual, "utf8")).toBe(STRICT);
    expect(readdirSync(outside)).toEqual(["opencode.json"]);
    rmSync(home, { recursive: true, force: true });
  });

  test("project install guards the derived atomic temporary path", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    const outside = join(home, "outside");
    const file = join(proj, "opencode.json");
    const outsideTarget = join(outside, "target");
    const fixedNow = 1_700_000_000_000;
    mkdirSync(proj, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(outsideTarget, "keep");
    symlinkSync(outsideTarget, `${file}.tmp-${process.pid}-${fixedNow}`);
    const realNow = Date.now;
    Date.now = () => fixedNow;
    try {
      expect(() => install(["--project"], { env: envFor(home), cwd: proj })).toThrow(/outside the project root/);
    } finally {
      Date.now = realNow;
    }
    expect(readFileSync(outsideTarget, "utf8")).toBe("keep");
    expect(existsSync(file)).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("uninstall", () => {
  test("removes exactly the entry install added; unrelated config survives", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain(PLUGIN_SPEC);
    expect(text).toContain('"model": "test/model"');
    rmSync(home, { recursive: true, force: true });
  });

  test("drops a now-empty plugins array entirely", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    uninstall([], { env: envFor(home), cwd: home });
    const text = readFileSync(join(home, ".config", "opencode", "opencode.jsonc"), "utf8");
    expect(text).not.toContain('"plugins"');
    expect(text).toContain('"model": "test/model"');
    rmSync(home, { recursive: true, force: true });
  });

  test("removes a file that install created from scratch (nothing else left behind)", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const file = join(home, ".config", "opencode", "opencode.jsonc");
    expect(existsSync(file)).toBe(true);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(existsSync(file)).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });

  test("idempotent: uninstall on a not-installed config exits 0 with 'not installed'", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("uninstall backs up the file it modifies", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    const dir = join(home, ".config", "opencode");
    const baksBefore = readdirSync(dir).filter((f) => f.endsWith(".bak")).length;
    uninstall([], { env: envFor(home), cwd: home });
    const baksAfter = readdirSync(dir).filter((f) => f.endsWith(".bak")).length;
    expect(baksAfter).toBeGreaterThan(baksBefore);
    rmSync(home, { recursive: true, force: true });
  });

  test("--restore copies the install-time original back over the config", () => {
    const home = fakeHome();
    const original = STRICT;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    // user makes a post-install edit that uninstall would otherwise clobber
    writeFileSync(file, readFileSync(file, "utf8") + "// user edit\n");
    const r = uninstall(["--restore"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("--restore copies the install-time original, never a newer drifted plugin-free backup", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    // user rewrites the config: plugin entry gone, unrelated key edited
    const drifted = STRICT.replace("test/model", "test/other");
    writeGlobalConfig(home, "opencode.jsonc", drifted);
    // uninstall takes a drifted plugin-free safety backup as the newest backup, then restores the original
    const u = uninstall([], { env: envFor(home), cwd: home });
    expect(u.code).toBe(0);
    // --restore must converge on the install-time original (STRICT bytes),
    // not on the drifted plugin-free bytes, even though they are newer
    const r = uninstall(["--restore"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(STRICT);
    rmSync(home, { recursive: true, force: true });
  });

  test("--restore --dry-run previews the restore and writes nothing", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    const installed = readFileSync(file, "utf8");
    const r = uninstall(["--restore", "--dry-run"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("dry-run: would restore ");
    expect(r.stdout).toContain(` over ${file}`);
    expect(readFileSync(file, "utf8")).toBe(installed);
    rmSync(home, { recursive: true, force: true });
  });

  test("--restore with no backup present fails with a one-line error, exit 1", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    const r = uninstall(["--restore"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(1);
    expect(r.stderr).not.toContain(" at "); // no stack trace
    expect(r.stderr.split("\n").filter(Boolean).length).toBeLessThanOrEqual(2);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("status", () => {
  test("reports not installed with paths when plugin is absent", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("not installed");
    expect(r.stdout).toContain(join(home, ".config", "opencode", "opencode.jsonc"));
    rmSync(home, { recursive: true, force: true });
  });

  test("reports installed after install", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("installed");
    expect(r.stdout).not.toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("reports the installed ref and the update mode under their documented labels", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`ref:      ${PLUGIN_SPEC.slice(PLUGIN_SPEC.indexOf("#") + 1)}`);
    expect(r.stdout).toContain("updates:  auto");
    expect(r.stdout).not.toContain("mode:");
    rmSync(home, { recursive: true, force: true });
  });

  test("recognises a local checkout string without reporting it missing", () => {
    const home = fakeHome();
    const local = join(home, "goal-loop");
    writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": ["${local}"]\n}\n`);
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`installed: yes (${local})`);
    expect(r.stdout).toContain("ref:      (none)");
    expect(r.stdout).toContain("channel:  main");
    expect(r.stdout).toContain("updates:  auto");
    expect(r.stdout).not.toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("recognises a local checkout object and reads its update preferences", () => {
    const home = fakeHome();
    const local = join(home, "goal-loop");
    writeGlobalConfig(
      home,
      "opencode.jsonc",
      `{\n  "plugins": [{ "package": "${local}", "options": { "update": { "channel": "dev", "mode": "off" } } }]\n}\n`,
    );
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`installed: yes (${local})`);
    expect(r.stdout).toContain("ref:      (none)");
    expect(r.stdout).toContain("channel:  dev");
    expect(r.stdout).toContain("updates:  off");
    expect(r.stdout).not.toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });
});

describe("feedback (cross-repo inbox)", () => {
  test("appends one JSONL entry to the state inbox with text, version, project and command", async () => {
    const home = fakeHome();
    const xdg = join(home, "xdg-state");
    const r = await runCli(["feedback", "merge-next hangs", "on dirty main", "--command", "coordinator merge-next --wait"], {
      env: { ...envFor(home), XDG_STATE_HOME: xdg },
      cwd: home,
    });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(join(xdg, "goal-loop", "feedback.jsonl"));
    const lines = readFileSync(join(xdg, "goal-loop", "feedback.jsonl"), "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0]!) as Record<string, string>;
    expect(entry.text).toBe("merge-next hangs on dirty main");
    expect(entry.command).toBe("coordinator merge-next --wait");
    expect(entry.project).toBe(home);
    expect(entry.version).toMatch(/\d+\.\d+\.\d+/);
    expect(entry.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test("the entry the CLI writes is exactly what the repo's inbox reader consumes", async () => {
    const home = fakeHome();
    const xdg = join(home, "xdg-state");
    const r = await runCli(["feedback", "the reader must accept this", "--command", "bun run check"], {
      env: { ...envFor(home), XDG_STATE_HOME: xdg },
      cwd: home,
    });
    expect(r.code).toBe(0);
    const read = readFeedbackInbox(join(xdg, "goal-loop", "feedback.jsonl"));
    expect(read.skipped).toEqual([]);
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]).toMatchObject({ text: "the reader must accept this", command: "bun run check", project: home });
    expect(read.entries[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(read.entries[0]!.version).toMatch(/\d+\.\d+\.\d+/);
  });

  test("--command=<value> stores the command; an empty value is refused", () => {
    const home = fakeHome();
    const xdg = join(home, "xdg-state");
    const env = { ...envFor(home), XDG_STATE_HOME: xdg };
    const r = feedback(["the equals form", "--command=bun run check"], { env, cwd: home });
    expect(r.code).toBe(0);
    const entry = JSON.parse(readFileSync(join(xdg, "goal-loop", "feedback.jsonl"), "utf8").trim()) as Record<string, string>;
    expect(entry.command).toBe("bun run check");
    const bad = feedback(["text", "--command="], { env, cwd: home });
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("--command requires a value");
    rmSync(home, { recursive: true, force: true });
  });

  test("falls back to ~/.local/state when XDG_STATE_HOME is relative, and defaults the state home", () => {
    const home = fakeHome();
    const relative = feedback(["report", "--dry-run"], { env: { HOME: home, XDG_STATE_HOME: "relative/state" }, cwd: home });
    expect(relative.code).toBe(0);
    expect(relative.stdout).toContain(join(home, ".local", "state", "goal-loop", "feedback.jsonl"));
    const absolute = feedback(["report", "--dry-run"], { env: { HOME: home, XDG_STATE_HOME: join(home, "abs") }, cwd: home });
    expect(absolute.stdout).toContain(join(home, "abs", "goal-loop", "feedback.jsonl"));
  });

  test("--dry-run writes nothing", () => {
    const home = fakeHome();
    const r = feedback(["would report", "--dry-run"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("dry-run");
    expect(existsSync(join(home, ".local", "state", "goal-loop", "feedback.jsonl"))).toBe(false);
  });

  test("missing text, a flag-eaten --command value, and an unknown flag each exit 2 with nothing written", () => {
    const home = fakeHome();
    for (const [argv, message] of [
      [["feedback"], /needs text/],
      [["feedback", "text", "--command"], /--command requires a value/],
      [["feedback", "text", "--command", "--dry-run"], /--command requires a value/],
      [["feedback", "text", "--bogus"], /unknown feedback flag/],
    ] as const) {
      const r = feedback(argv.slice(1), { env: envFor(home), cwd: home });
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(message);
      expect(existsSync(join(home, ".local", "state", "goal-loop", "feedback.jsonl"))).toBe(false);
    }
  });
});

describe("findings (proof-checked pentest backlog intake)", () => {
  function findingTarget(): { target: string; findingFile: string; finding: Record<string, string> } {
    const target = mkdtempSync(join(tmpdir(), "goal-loop-findings-"));
    scratchDirs.push(target);
    mkdirSync(join(target, "src"), { recursive: true });
    writeFileSync(join(target, "src", "export.ts"), "line one\nline two\nline three\n");
    const finding: Record<string, string> = {
      title: "Command injection in export path",
      severity: "high",
      confidence: "confirmed",
      commit: "abcdef1",
      location: "src/export.ts:2",
      reachability: "GET /export?path= reaches child_process.exec",
      reproduction: "bun test test/export.test.ts -t injection",
      proof: "observed `; id` output (redacted)",
      observed: "the shell interpreted the path",
      expected: "the path is passed as argv, not a shell string",
      impact: "local command execution as the user",
      fix: "use execFile with an argv array",
      regression: "test rejects shell metacharacters",
    };
    const findingFile = join(target, "finding.json");
    writeFileSync(findingFile, JSON.stringify(finding));
    return { target, findingFile, finding };
  }
  const ledgerOf = (target: string) => JSON.parse(readFileSync(join(target, "docs", "improvement-backlog.json"), "utf8")) as { items: Array<Record<string, unknown>> };
  const runStdin = (target: string, input: string) => spawnSync(process.execPath, [
    join(import.meta.dir, "..", "..", "bin", "goal-loop.mjs"),
    "findings", "add", "-", "--target", target,
  ], { input, encoding: "utf8", timeout: 30_000, cwd: target });
  test("template prints every checklist field", async () => {
    const r = await runCli(["findings", "template"], { cwd: tmpdir() });
    expect(r.code).toBe(0);
    const template = JSON.parse(r.stdout) as Record<string, string>;
    for (const field of ["title", "severity", "confidence", "commit", "location", "reachability", "reproduction", "proof", "observed", "expected", "impact", "fix", "regression"]) {
      expect(template[field]).toBeTruthy();
    }
  });
  test("add files a proof-complete finding into the target backlog and check verifies it", async () => {
    const { target, findingFile } = findingTarget();
    const added = await runCli(["findings", "add", findingFile, "--target", target], { cwd: target });
    expect(added.code).toBe(0);
    expect(added.stdout).toContain("findings add: added pentest-");
    const { items } = ledgerOf(target);
    expect(items).toHaveLength(1);
    const item = items[0]!;
    expect(item).toMatchObject({ category: "security", priority: 2, impact: "high", status: "open", source: "pentest" });
    expect(String(item.id)).toStartWith("pentest-command-injection-in-export-path-");
    expect(String(item.id)).toMatch(/-[0-9a-f]{10}$/);
    expect(item.evidence).toContain("location: src/export.ts:2");
    expect(item.evidence).toContain("proof: observed `; id` output (redacted)");
    expect(item.evidence).toContain("commit: abcdef1");
    expect(String(item.context)).toContain(`target=${target}`);
    const checked = await runCli(["findings", "check", "--target", target], { cwd: target });
    expect(checked.code).toBe(0);
    expect(checked.stdout).toContain("1 open pentest finding(s) verified");
  });
  test("add accepts a proof-complete finding from stdin", () => {
    const { target, finding } = findingTarget();
    const added = runStdin(target, JSON.stringify(finding));
    expect(added.status).toBe(0);
    expect(ledgerOf(target).items).toHaveLength(1);
  });
  test("add rejects stdin over 64 KiB without writing it", () => {
    const { target, finding } = findingTarget();
    const added = runStdin(target, JSON.stringify({ ...finding, proof: "x".repeat(64 * 1024) }));
    expect(added.status).toBe(2);
    expect(added.stderr).toContain("stdin exceeds 65536 bytes");
    expect(existsSync(join(target, "docs", "improvement-backlog.json"))).toBe(false);
  });
  test("--dry-run prints the item and writes no ledger", async () => {
    const { target, findingFile } = findingTarget();
    const r = await runCli(["findings", "add", findingFile, "--target", target, "--dry-run"], { cwd: target });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("dry run");
    expect(r.stdout).toContain('"category": "security"');
    expect(existsSync(join(target, "docs", "improvement-backlog.json"))).toBe(false);
  });
  test("add refuses backlog symlinks that escape the target", async () => {
    for (const kind of ["file", "directory"] as const) {
      const { target, findingFile } = findingTarget();
      const outside = mkdtempSync(join(tmpdir(), "goal-loop-findings-outside-"));
      scratchDirs.push(outside);
      const outsideLedger = join(outside, "improvement-backlog.json");
      writeFileSync(outsideLedger, JSON.stringify({ version: 1, items: [] }));
      const before = readFileSync(outsideLedger, "utf8");
      if (kind === "file") {
        mkdirSync(join(target, "docs"), { recursive: true });
        symlinkSync(outsideLedger, join(target, "docs", "improvement-backlog.json"));
      } else {
        symlinkSync(outside, join(target, "docs"), "dir");
      }
      const r = await runCli(["findings", "add", findingFile, "--target", target], { cwd: target });
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(/outside|canonical/);
      expect(readFileSync(outsideLedger, "utf8")).toBe(before);
    }
  });
  test("refuses a missing or placeholder proof and an unverified candidate", async () => {
    const { target, findingFile, finding } = findingTarget();
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ ...finding, proof: "" }, /missing "proof"/],
      [{ ...finding, proof: "none" }, /"proof" is a placeholder/],
      [{ ...finding, title: "unknown" }, /"title" is a placeholder/],
      [{ ...finding, confidence: "candidate" }, /"confidence" must be "confirmed"/],
      [{ ...finding, reproduction: "" }, /missing "reproduction"/],
      [{ ...finding, regression: "   " }, /missing "regression"/],
    ];
    for (const [override, message] of cases) {
      const file = join(target, "bad.json");
      writeFileSync(file, JSON.stringify(override));
      const r = await runCli(["findings", "add", file, "--target", target], { cwd: target });
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(message);
    }
    expect(existsSync(join(target, "docs", "improvement-backlog.json"))).toBe(false);
    expect(findingFile).toBeTruthy();
  });
  test("refuses a location that escapes the target, is missing there, or points past the file end", async () => {
    const { target, findingFile, finding } = findingTarget();
    for (const [location, message] of [
      ["../outside.ts:1", /escapes the target/],
      ["src/missing.ts:1", /does not exist in the target/],
      ["src/export.ts:99", /past the end/],
      ["src/export.ts", /must be file:line/],
    ] as const) {
      const file = join(target, "bad.json");
      writeFileSync(file, JSON.stringify({ ...finding, location }));
      const r = await runCli(["findings", "add", file, "--target", target], { cwd: target });
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(message);
    }
    expect(findingFile).toBeTruthy();
  });
  test("add and check refuse a location symlink that escapes the target", async () => {
    const { target, findingFile, finding } = findingTarget();
    const added = await runCli(["findings", "add", findingFile, "--target", target], { cwd: target });
    expect(added.code).toBe(0);
    const outside = mkdtempSync(join(tmpdir(), "goal-loop-findings-location-outside-"));
    scratchDirs.push(outside);
    const outsideFile = join(outside, "outside.ts");
    writeFileSync(outsideFile, "outside line\n");
    symlinkSync(outsideFile, join(target, "src", "linked.ts"));
    const escaped = join(target, "escaped.json");
    writeFileSync(escaped, JSON.stringify({ ...finding, location: "src/linked.ts:1" }));
    const refused = await runCli(["findings", "add", escaped, "--target", target], { cwd: target });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/escapes the target/);
    expect(ledgerOf(target).items).toHaveLength(1);
    const path = join(target, "docs", "improvement-backlog.json");
    const ledger = JSON.parse(readFileSync(path, "utf8")) as { items: Array<{ evidence: string[] }> };
    ledger.items[0]!.evidence = ledger.items[0]!.evidence.map((entry) =>
      entry.startsWith("location:") ? "location: src/linked.ts:1" : entry,
    );
    writeFileSync(path, JSON.stringify(ledger));
    const checked = await runCli(["findings", "check", "--target", target], { cwd: target });
    expect(checked.code).toBe(1);
    expect(checked.stderr).toMatch(/escapes the target/);
  });
  test("re-adding the same finding updates the item in place instead of duplicating it", async () => {
    const { target, findingFile, finding } = findingTarget();
    await runCli(["findings", "add", findingFile, "--target", target], { cwd: target });
    const amended = join(target, "amended.json");
    writeFileSync(amended, JSON.stringify({ ...finding, proof: "rerun shows the same output" }));
    const r = await runCli(["findings", "add", amended, "--target", target], { cwd: target });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("findings add: updated pentest-");
    const { items } = ledgerOf(target);
    expect(items).toHaveLength(1);
    expect(items[0]!.evidence).toContain("proof: rerun shows the same output");
  });
  test("check fails on an open item whose proof was stripped or whose target file vanished, and ignores done items", async () => {
    const { target, findingFile } = findingTarget();
    await runCli(["findings", "add", findingFile, "--target", target], { cwd: target });
    const path = join(target, "docs", "improvement-backlog.json");
    const ledger = JSON.parse(readFileSync(path, "utf8")) as { items: Array<Record<string, unknown>> };
    const item = ledger.items[0]!;
    item.evidence = (item.evidence as string[]).filter((entry) => !entry.startsWith("proof:"));
    writeFileSync(path, JSON.stringify(ledger));
    const stripped = await runCli(["findings", "check", "--target", target], { cwd: target });
    expect(stripped.code).toBe(1);
    expect(stripped.stderr).toContain(`missing evidence "proof"`);
    expect(stripped.stderr).toContain(String(item.id));
    item.evidence = (item.evidence as string[]).concat("proof: restored");
    item.status = "done";
    writeFileSync(path, JSON.stringify(ledger));
    const done = await runCli(["findings", "check", "--target", target], { cwd: target });
    expect(done.code).toBe(0);
    expect(done.stdout).toContain("0 open pentest finding(s)");
  });
  test("defaults the target to the checkout root when run from a subfolder", async () => {
    const { target, finding } = findingTarget();
    mkdirSync(join(target, ".git"));
    mkdirSync(join(target, "nested"), { recursive: true });
    const r = await runCli(["findings", "add", JSON.stringify(finding)], { cwd: join(target, "nested") });
    expect(r.code).toBe(0);
    expect(ledgerOf(target).items).toHaveLength(1);
  });
  test("usage errors exit 2 and write nothing", async () => {
    const { target, findingFile } = findingTarget();
    for (const [argv, message] of [
      [["findings", "bogus"], /unknown findings command/],
      [["findings", "add"], /needs JSON/],
      [["findings", "add", findingFile, "--target"], /--target requires a directory value/],
      [["findings", "add", findingFile, "--bogus"], /unknown findings flag/],
      [["findings", "check", "--target", join(target, "missing")], /target does not exist/],
    ] as const) {
      const r = await runCli([...argv], { cwd: target });
      expect(r.code).toBe(2);
      expect(r.stderr).toMatch(message);
    }
    expect(existsSync(join(target, "docs", "improvement-backlog.json"))).toBe(false);
  });
});
describe("rea (bundled static inspection)", () => {
  const reaProject = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-rea-"));
    scratchDirs.push(dir);
    spawnSync("git", ["init", "-q", dir]);
    mkdirSync(join(dir, "sub"), { recursive: true });
    return dir;
  };

  test("capabilities and providers print JSON without touching the tree", async () => {
    const dir = reaProject();
    const caps = await runCli(["rea", "capabilities", "--json"], { cwd: dir });
    expect(caps.code).toBe(0);
    expect(JSON.parse(caps.stdout).commands).toContain("inspect-go-binary");
    const providers = await runCli(["rea", "providers", "--json"], { cwd: dir });
    expect(providers.code).toBe(0);
    expect(JSON.parse(providers.stdout).bundled).toBe(true);
  });

  test("inspect-go-binary reads module, dependency and build-setting lines from build info", async () => {
    const dir = reaProject();
    const blob = Buffer.from(`\x7fELF${"\0".repeat(32)}\xff Go buildinf:\0\nmod\texample.com/widget\tv1.2.3\ndep\texample.com/dep\tv0.4.0\nbuild\tCGO_ENABLED=0\n`, "latin1");
    writeFileSync(join(dir, "sub", "widget.bin"), blob);
    const r = await runCli(["rea", "inspect-go-binary", "sub/widget.bin", "--json"], { cwd: dir });
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.module).toEqual({ path: "example.com/widget", version: "v1.2.3" });
    expect(parsed.dependencies).toEqual([{ path: "example.com/dep", version: "v0.4.0" }]);
    expect(parsed.buildSettings).toEqual([{ key: "CGO_ENABLED", value: "0" }]);
  });

  test("inspect-pe-resources reports headers, sections and the CLR directory", async () => {
    const dir = reaProject();
    const exe = Buffer.alloc(368);
    exe.write("MZ", 0);
    exe.writeUInt32LE(64, 0x3c);
    exe.write("PE\0\0", 64);
    exe.writeUInt16LE(0x8664, 68);
    exe.writeUInt16LE(1, 70);
    exe.writeUInt16LE(240, 84);
    exe.writeUInt16LE(0x20b, 88);
    exe.writeUInt32LE(0x1010, 208);
    exe.writeUInt32LE(40, 212);
    exe.writeUInt32LE(0x1020, 312);
    exe.writeUInt32LE(72, 316);
    exe.write(".text", 328);
    exe.writeUInt32LE(0x100, 328 + 12);
    exe.writeUInt32LE(0x200, 328 + 16);
    writeFileSync(join(dir, "sub", "app.exe"), exe);
    const r = await runCli(["rea", "inspect-pe-resources", "sub/app.exe", "--json"], { cwd: dir });
    expect(r.code).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.found).toBe(true);
    expect(parsed.bits).toBe(64);
    expect(parsed.sections[0].name).toBe(".text");
    expect(parsed.managed).toBe(true);
    const managed = await runCli(["rea", "inspect-managed-artifact", "sub/app.exe", "--json"], { cwd: dir });
    expect(JSON.parse(managed.stdout).managed).toBe(true);
  });

  test("malformed and truncated PE headers return found:false JSON instead of throwing", async () => {
    const dir = reaProject();
    const cases = [
      ["signature-at-eof.exe", 64, 40, "PE\0\0", "truncated PE optional header"],
      ["optional-header-at-eof.exe", 64, 39, "PE\0\0", "truncated PE optional header"],
      ["optional-header-past-eof.exe", 100, 75, "PE\0\0", "truncated PE optional header"],
      ["signature-mismatch.exe", 64, 8, "NE\0\0", "missing PE signature"],
    ] as const;
    for (const [name, length, peOffset, signature, reason] of cases) {
      const exe = Buffer.alloc(length);
      exe.write("MZ", 0);
      exe.writeUInt32LE(peOffset, 0x3c);
      exe.write(signature, peOffset);
      writeFileSync(join(dir, "sub", name), exe);
      for (const command of ["inspect-pe-resources", "inspect-managed-artifact", "inspect-managed-members"]) {
        const response = await runCli(["rea", command, `sub/${name}`, "--json"], { cwd: dir });
        expect(response.code, `${command} ${name}: ${response.stderr}`).toBe(0);
        const parsed = JSON.parse(response.stdout);
        expect(parsed.format, `${command} ${name}`).toBe("pe");
        expect(parsed.found, `${command} ${name}`).toBe(false);
        expect(parsed.reason, `${command} ${name}`).toBe(reason);
      }
    }
  });

  test("a PE with exactly the optional-header magic present still parses", async () => {
    const dir = reaProject();
    const exe = Buffer.alloc(66);
    exe.write("MZ", 0);
    exe.writeUInt32LE(40, 0x3c);
    exe.write("PE\0\0", 40);
    exe.writeUInt16LE(0x10b, 64);
    writeFileSync(join(dir, "sub", "minimal.exe"), exe);
    const response = await runCli(["rea", "inspect-pe-resources", "sub/minimal.exe", "--json"], { cwd: dir });
    expect(response.code).toBe(0);
    const parsed = JSON.parse(response.stdout);
    expect(parsed.found).toBe(true);
    expect(parsed.bits).toBe(32);
  });

  test("escaping paths and a missing --json are refused", async () => {
    const dir = reaProject();
    const escaped = await runCli(["rea", "inspect-go-binary", "../outside.bin", "--json"], { cwd: dir });
    expect(escaped.code).toBe(1);
    expect(escaped.stderr).toContain("project-relative");
    const noJson = await runCli(["rea", "inspect-go-binary", "sub/x.bin"], { cwd: dir });
    expect(noJson.code).toBe(2);
  });
});

describe("runCli (exit codes and messages)", () => {
  test("unknown command exits 2 with a one-line usage error", async () => {
    const home = fakeHome();
    const r = await runCli(["frobnicate"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(2);
    expect(r.stderr.split("\n").filter(Boolean).length).toBeLessThanOrEqual(2);
    rmSync(home, { recursive: true, force: true });
  });

  test("no arguments opens the dashboard without installing", async () => {
    const home = fakeHome();
    const r = await runCli([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("GOAL-LOOP CONTROL DECK");
    expect(r.stdout).toContain("Plugin:  not installed");
    expect(r.stdout).toContain("Channel: main");
    expect(r.stdout).toContain("Updates: auto");
    expect(existsSync(join(home, ".config", "opencode", "opencode.jsonc"))).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });

  test("the bare dashboard reports a local checkout without changing its entry", async () => {
    const home = fakeHome();
    const local = join(home, "goal-loop");
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": ["${local}"]\n}\n`);
    const before = readFileSync(file, "utf8");
    const r = await runCli([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("GOAL-LOOP CONTROL DECK");
    expect(r.stdout).toContain(`Plugin:  yes (${local})`);
    expect(r.stdout).toContain("Channel: main");
    expect(r.stdout).toContain("Updates: auto");
    expect(r.stdout).not.toContain("Plugin:  not installed");
    expect(readFileSync(file, "utf8")).toBe(before);
    rmSync(home, { recursive: true, force: true });
  });

  test("the interactive dashboard changes update mode and refreshes its status", async () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const choices = ["5", "0"];
    let output = "";
    const r = await runCli([], {
      env: envFor(home),
      cwd: home,
      dashboardStdinIsTTY: true,
      dashboardReadLine: async () => choices.shift() ?? null,
      dashboardWrite: (text) => { output += text; },
    });
    expect(r.code).toBe(0);
    expect(output).toContain("GOAL-LOOP CONTROL DECK");
    expect(output).toContain("Channel: main");
    expect(output).toContain("Updates: auto");
    expect(output).toContain("updates: off");
    expect(output).toContain("Updates: off");
    expect(output).toContain("Choose [0]: ");
    expect(readUpdatePrefs([], { env: envFor(home), cwd: home }).mode).toBe("off");
    rmSync(home, { recursive: true, force: true });
  });

  test("the interactive dashboard opens the work-flow menu and applies a choice", async () => {
    const home = fakeHome();
    // 8 opens the flow menu, 2 selects pentest for this project, 0 leaves the flow menu, 0 exits the dashboard.
    const choices = ["8", "2", "0", "0"];
    let output = "";
    const r = await runCli([], {
      env: envFor(home),
      cwd: home,
      dashboardStdinIsTTY: true,
      dashboardReadLine: async () => choices.shift() ?? null,
      dashboardWrite: (text) => { output += text; },
    });
    expect(r.code).toBe(0);
    expect(output).toContain("goal-loop flow v");
    expect(output).toContain("set work flow to pentest →");
    expect(readSelection(home).flow).toBe("pentest");
    rmSync(home, { recursive: true, force: true });
  });

  test("--version prints the version and exits 0", async () => {
    const r = await runCli(["--version"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/\d+\.\d+\.\d+/);
  });

  test("bare help and version print usage and the version like their flag forms", async () => {
    const help = await runCli(["help"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("goal-loop status");
    const ver = await runCli(["version"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(ver.code).toBe(0);
    expect(ver.stdout).toMatch(/^goal-loop \d+\.\d+\.\d+/);
    for (const argv of [["help", "--global"], ["version", "--global"]]) {
      const r = await runCli(argv, { env: envFor(fakeHome()), cwd: tmpdir() });
      expect(r.code).toBe(2);
    }
  });

  test("status --dry-run exits 2 instead of silently ignoring the flag", async () => {
    const home = fakeHome();
    const r = await runCli(["status", "--dry-run"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--dry-run only applies to install, uninstall, update, channel and updates");
    rmSync(home, { recursive: true, force: true });
  });

  test("status --restore exits 2: --restore only applies to uninstall", async () => {
    const home = fakeHome();
    const r = await runCli(["status", "--restore"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--restore only applies to uninstall");
    rmSync(home, { recursive: true, force: true });
  });

  test("unknown flag beats --help: --bogus --help exits 2", async () => {
    const r = await runCli(["--bogus", "--help"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unknown flag --bogus (try: goal-loop --help)");
  });

  test("unknown command beats --help: bogus --help exits 2", async () => {
    const r = await runCli(["bogus", "--help"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unknown command 'bogus' (try: goal-loop --help)");
  });

  test("unexpected argument beats --help: status junk --help exits 2", async () => {
    const r = await runCli(["status", "junk", "--help"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unexpected argument junk (try: goal-loop --help)");
  });

  test("status --help still prints usage and exits 0", async () => {
    const r = await runCli(["status", "--help"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("goal-loop status");
  });

  test("--version is only honored as the sole argument", async () => {
    for (const argv of [["status", "--version"], ["channel", "--version"], ["channel", "-v"]]) {
      const r = await runCli(argv, { env: envFor(fakeHome()), cwd: tmpdir() });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("--version only applies on its own");
    }
    const sole = await runCli(["-v"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(sole.code).toBe(0);
    expect(sole.stdout).toMatch(/\d+\.\d+\.\d+/);
  });

  test("unknown flag beats --version: --bogus --version exits 2 on --bogus", async () => {
    const r = await runCli(["--bogus", "--version"], { env: envFor(fakeHome()), cwd: tmpdir() });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("unknown flag --bogus");
  });

  test("--global with --project exits 2 as a usage error", async () => {
    const home = fakeHome();
    const r = await runCli(["status", "--global", "--project"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--global and --project are mutually exclusive");
    rmSync(home, { recursive: true, force: true });
  });
});

describe("uninstall with a missing entry and a pre-install backup", () => {
  test("restores the pre-install config unchanged and exits 0", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    // user (or anything) later rewrites the config: entry gone, unrelated key edited
    const drifted = STRICT.replace("test/model", "test/other");
    writeGlobalConfig(home, "opencode.jsonc", drifted);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(STRICT); // pre-install bytes restored
    expect(r.stdout).toContain("restored");
    rmSync(home, { recursive: true, force: true });
  });

  test("a fresh safety backup of the drifted state is taken before restoring", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    const drifted = STRICT.replace("test/model", "test/other");
    writeGlobalConfig(home, "opencode.jsonc", drifted);
    uninstall([], { env: envFor(home), cwd: home });
    const dir = join(home, ".config", "opencode");
    const baks = readdirSync(dir).filter((f) => f.endsWith(".bak"));
    // one from install (pre-install) plus one from this uninstall (safety copy of drifted state)
    expect(baks.length).toBeGreaterThanOrEqual(2);
    const safety = baks.map((f) => readFileSync(join(dir, f), "utf8"));
    expect(safety).toContain(drifted); // drifted state preserved in a backup
    rmSync(home, { recursive: true, force: true });
  });

  test("uninstall converges: second run is a clean 'not installed' no-op", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    writeGlobalConfig(home, "opencode.jsonc", STRICT.replace("test/model", "test/other"));
    uninstall([], { env: envFor(home), cwd: home });
    const file = join(home, ".config", "opencode", "opencode.jsonc");
    const before = readFileSync(file, "utf8");
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout.toLowerCase()).toContain("not installed");
    expect(readFileSync(file, "utf8")).toBe(before); // untouched on the second run
    rmSync(home, { recursive: true, force: true });
  });

  test("entry missing and only plugin-containing backups exist: no restore, exit 0", () => {
    const home = fakeHome();
    // install created the config from scratch: no pre-install backup is taken
    install([], { env: envFor(home), cwd: home });
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const r2 = uninstall([], { env: envFor(home), cwd: home });
    expect(r2.code).toBe(0);
    expect(r2.stdout.toLowerCase()).toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("config file deleted after install, pre-install backup exists: file restored", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    rmSync(file);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(STRICT);
    rmSync(home, { recursive: true, force: true });
  });

  test("--dry-run with missing entry and candidate backup writes nothing", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    const drifted = STRICT.replace("test/model", "test/other");
    writeGlobalConfig(home, "opencode.jsonc", drifted);
    const r = uninstall(["--dry-run"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("dry-run");
    expect(readFileSync(file, "utf8")).toBe(drifted); // untouched
    rmSync(home, { recursive: true, force: true });
  });

  test("entry missing and config already matches pre-install backup: clean no-op", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    // simulate the user having manually emptied the plugins array (entry missing, installed-state backup remains)
    writeGlobalConfig(home, "opencode.jsonc", STRICT); // exactly the pre-install content
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(STRICT);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("uninstall restore: backup chronology (regression)", () => {
  const ORIG = STRICT;
  const DRIFT = STRICT.replace("test/model", "test/other");

  test("a newer plugin-free backup does not shadow the older pre-install original", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", ORIG);
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-00Z.bak", ORIG);   // install-time original
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-01Z.bak", DRIFT);  // later safety copy of drifted state
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(ORIG); // not clobbered by the newer drifted backup
    expect(r.stdout.toLowerCase()).toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("chronology: collision-suffixed backups sort after the plain one of the same second", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", ORIG);
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-00Z.bak", ORIG);    // plain: created first
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-00Z-2.bak", DRIFT); // collision suffix: created later
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(ORIG);
    expect(r.stdout.toLowerCase()).toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("a plugin-containing backup is never a restore candidate, regardless of age", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", ORIG);
    const withPlugin = ORIG.replace('"model": "test/model",', '"model": "test/model",\n  "plugins": [\"' + PLUGIN_SPEC + '\"],');
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-00Z.bak", withPlugin); // oldest, but contains the plugin
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-01Z.bak", ORIG);       // plugin-free
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(ORIG);
    expect(r.stdout.toLowerCase()).toContain("not installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("restores from the oldest plugin-free backup when older ones carry the plugin", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", DRIFT);
    const withPlugin = ORIG.replace('"model": "test/model",', '"model": "test/model",\n  "plugins": [\"' + PLUGIN_SPEC + '\"],');
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-00Z.bak", withPlugin); // oldest, skipped
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-01Z.bak", ORIG);       // first plugin-free
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(ORIG);
    expect(r.stdout).toContain("restored");
    rmSync(home, { recursive: true, force: true });
  });
});

describe("PLUGIN_SPEC pins the package version (regression)", () => {
  test("PLUGIN_SPEC is github:paumkim/goal-loop#v<package.json version>", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(PLUGIN_SPEC).toBe(`github:paumkim/goal-loop#v${pkg.version}`);
  });
});

describe("install preserves comments between the last element and ] (regression)", () => {
  test("a comment after the last element survives install", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "some-other-plugin", // production plugin, do not remove\n    // audit note\n  ],\n}\n`);
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("production plugin, do not remove");
    expect(text).toContain("audit note");
    expect(text).toContain(PLUGIN_SPEC);
    // the result must still parse as JSONC and report the plugin installed
    const s = status([], { env: envFor(home), cwd: home });
    expect(s.stdout.toLowerCase()).toContain("installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment-only empty plugins array survives install", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [ /* keep this comment */ ],\n}\n`);
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toContain("keep this comment");
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment with no comma after the last element still yields a valid config", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "some-other-plugin" /* trailing comment, no comma */\n  ]\n}\n`);
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("trailing comment, no comma");
    const s = status([], { env: envFor(home), cwd: home });
    expect(s.stdout.toLowerCase()).toContain("installed");
    rmSync(home, { recursive: true, force: true });
  });
});

describe("writeFileAtomic keeps file modes and symlinks (regression)", () => {
  test("a 0600 config stays 0600 across install", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    chmodSync(file, 0o600);
    install([], { env: envFor(home), cwd: home });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    rmSync(home, { recursive: true, force: true });
  });

  test("a 0600 config stays 0600 across uninstall", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    install([], { env: envFor(home), cwd: home });
    chmodSync(file, 0o600);
    uninstall([], { env: envFor(home), cwd: home });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    rmSync(home, { recursive: true, force: true });
  });

  test("a 0600 config's backup stays 0600", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    chmodSync(file, 0o600);
    install([], { env: envFor(home), cwd: home });
    const dir = join(home, ".config", "opencode");
    const backups = readdirSync(dir).filter((f) => f.endsWith(".bak"));
    expect(backups.length).toBeGreaterThan(0);
    for (const bak of backups) expect(statSync(join(dir, bak)).mode & 0o777).toBe(0o600);
    rmSync(home, { recursive: true, force: true });
  });

  test("a failed atomic write surfaces the error and leaves no temp file", () => {
    if (process.getuid?.() === 0) return; // root ignores directory write bits, so the failure cannot be provoked
    const home = fakeHome();
    const dir = join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o555);
    try {
      expect(() => install([], { env: envFor(home), cwd: home, opencodeVersion: "2.1.0" } as never)).toThrow();
      expect(readdirSync(dir).filter((n) => n.includes(".tmp-"))).toEqual([]);
    } finally {
      chmodSync(dir, 0o755);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a symlinked config is edited through the link, not replaced", () => {
    const home = fakeHome();
    const xdg = join(home, "xdg");
    mkdirSync(join(xdg, "opencode"), { recursive: true });
    const dotfiles = join(home, "dotfiles");
    mkdirSync(dotfiles, { recursive: true });
    const target = join(dotfiles, "opencode.jsonc");
    writeFileSync(target, STRICT);
    chmodSync(target, 0o600);
    const link = join(xdg, "opencode", "opencode.jsonc");
    symlinkSync(target, link);
    const r = install([], { env: envFor(home, xdg), cwd: home });
    expect(r.code).toBe(0);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    const text = readFileSync(target, "utf8");
    expect(text).toContain(PLUGIN_SPEC);
    expect(statSync(target).mode & 0o777).toBe(0o600);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("backup chronology rejects foreign backups (regression)", () => {
  test("a stray .bak with an invalid stamp never shadows the real pre-install original", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    mkdirSync(proj, { recursive: true });
    const file = join(proj, "opencode.json");
    writeFileSync(file, '{"model":"drift"}\n');
    writeFileSync(`${file}.1999-99-99-00-00-00Z.bak`, '{"model":"FOREIGN-INVALID-MONTH"}\n'); // \d range-invalid
    writeFileSync(`${file}.mine.bak`, '{"model":"FOREIGN-SHAPE"}\n');                        // not the backupFile format
    writeFileSync(`${file}.2026-01-01-00-00-00Z.bak`, '{"model":"ORIGINAL"}\n');
    const r = uninstall(["--project"], { env: envFor(home), cwd: proj });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{"model":"ORIGINAL"}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("an unparseable backup named like a backup is never an auto-restore candidate", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    mkdirSync(proj, { recursive: true });
    const file = join(proj, "opencode.json");
    writeFileSync(file, '{"model":"drift"}\n');
    writeFileSync(`${file}.2026-01-01-00-00-00Z.bak`, '{"plugins": [oops\n');
    const r = uninstall(["--project"], { env: envFor(home), cwd: proj });
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("restored");
    expect(readFileSync(file, "utf8")).toBe('{"model":"drift"}\n');
    const restore = uninstall(["--project", "--restore"], { env: envFor(home), cwd: proj });
    expect(restore.code).toBe(1);
    expect(restore.stderr).toContain("no pre-install (plugin-free) backup found");
    rmSync(home, { recursive: true, force: true });
  });

  test("a backup whose plugins value is a string (off-contract) is never an auto-restore candidate", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    mkdirSync(proj, { recursive: true });
    const file = join(proj, "opencode.json");
    writeFileSync(file, '{"model":"drift"}\n'); // entry missing, plugins string form in the backup
    writeFileSync(`${file}.2026-01-01-00-00-00Z.bak`, `{"plugins":"${PLUGIN_SPEC}"}\n`);
    const r = uninstall(["--project"], { env: envFor(home), cwd: proj });
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("restored");
    expect(readFileSync(file, "utf8")).toBe('{"model":"drift"}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("the backup taken during install captures the exact bytes of the parsed edit base", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    const before = readFileSync(file, "utf8");
    const r = install([], { env: envFor(home), cwd: home });
    const m = r.stdout.match(/backup: ([^)]+)\)/);
    expect(m).not.toBeNull();
    expect(readFileSync(m?.[1] ?? "", "utf8")).toBe(before);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("JSONC validation is strict about literals and duplicate keys (regression)", () => {
  test("an invalid literal fails with exit 1 instead of round-tripping silently", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", '{"model": nul}\n');
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("invalid literal");
    rmSync(home, { recursive: true, force: true });
  });

  test("an unterminated block comment is refused instead of swallowing the rest of the file", () => {
    const home = fakeHome();
    const content = '{\n  "plugins": ["other"]\n}\n/* oops\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", content);
    // The host's JSONC parser rejects an unclosed block comment; the CLI must not edit over it.
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("unterminated block comment");
    // as a library call: install throws before backing up or writing anything
    expect(() => install([], { env: envFor(home), cwd: home })).toThrow("unterminated block comment");
    expect(readFileSync(file, "utf8")).toBe(content);
    rmSync(home, { recursive: true, force: true });
  });

  test("an invalid string escape fails with exit 1 instead of decoding as raw text", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", '{"model": "bad\\xescape"}\n');
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("invalid escape");
    expect(r.stderr).toContain("cannot parse");
    // as a library call: install throws before backing up or writing anything
    expect(() => install([], { env: envFor(home), cwd: home })).toThrow("invalid escape");
    expect(readFileSync(file, "utf8")).toBe('{"model": "bad\\xescape"}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test('a non-array "plugins" value is refused by status and prefs instead of reading as not installed', () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", '{"plugins": "github:paumkim/goal-loop#v1.0.0"}\n');
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('"plugins" is not an array');
    expect(r.stdout).not.toContain("not installed");
    expect(() => readUpdatePrefs([], { env: envFor(home), cwd: home })).toThrow('"plugins" is not an array');
    rmSync(home, { recursive: true, force: true });
  });

  test('uninstall refuses a non-array "plugins" instead of restoring the pre-install backup over it', async () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    mkdirSync(proj, { recursive: true });
    const file = join(proj, "opencode.json");
    const drifted = '{"plugins":"x","model":"drift"}\n';
    writeFileSync(file, drifted);
    // a plugin-free pre-install backup exists: the missing-entry path would restore it over the live config
    writeFileSync(`${file}.2026-01-01-00-00-00Z.bak`, '{"model":"ORIGINAL"}\n');
    const r = await runCli(["uninstall", "--project"], { env: envFor(home), cwd: proj });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('"plugins" is not an array');
    expect(readFileSync(file, "utf8")).toBe(drifted);
    rmSync(home, { recursive: true, force: true });
  });

  test('a duplicate "plugins" key is refused, not silently first-wins', async () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", '{\n  "plugins": ["a"],\n  "plugins": ["b"]\n}\n');
    // via the CLI entrypoint: caught, one-line error, exit 1, nothing written
    const r = await runCli(["install"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain('duplicate "plugins"');
    // as a library call: addPluginText throws CliError instead of editing the first array
    expect(() => install([], { env: envFor(home), cwd: home })).toThrow('duplicate "plugins"');
    rmSync(home, { recursive: true, force: true });
  });

  test("CRLF configs lose no content when the entry line is removed", () => {
    const home = fakeHome();
    const crlf = `{\r\n  "model": "x",\r\n  "plugins": [\r\n    "${PLUGIN_SPEC}",\r\n    "keep"\r\n  ]\r\n}\r\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", crlf);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("keep");
    expect(text).not.toContain("\r\r");
    expect(text.split("\n").every((l) => !l.endsWith("\r\r"))).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("scope resolution is cwd-proof (regression)", () => {
  test("an empty HOME falls back to the OS home directory instead of CWD", () => {
    const r = resolveScope([], { env: { HOME: "", PATH: "/usr/bin" }, cwd: "/tmp/elsewhere" });
    expect(isAbsolute(r.dir)).toBe(true);
    expect(join(r.dir).endsWith(join(".config", "opencode"))).toBe(true);
  });

  test("a non-absolute XDG_CONFIG_HOME is ignored, never resolved against CWD", () => {
    const home = fakeHome();
    const r = resolveScope([], { env: { HOME: home, XDG_CONFIG_HOME: "rel/dir", PATH: "/usr/bin" }, cwd: home });
    expect(r.dir).toBe(join(home, ".config", "opencode"));
    rmSync(home, { recursive: true, force: true });
  });
});

describe("--restore reporting (regression)", () => {
  test("the success message names the safety backup of the pre-restore state", () => {
    const home = fakeHome();
    writeGlobalConfig(home, "opencode.jsonc", STRICT);
    writeGlobalConfig(home, "opencode.jsonc.2026-01-01-00-00-00Z.bak", STRICT); // plugin-free pre-install original
    const r = uninstall(["--restore"], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("backup of the pre-restore state:");
    rmSync(home, { recursive: true, force: true });
  });
});

describe("writeFileAtomic syncs before the rename (regression)", () => {
  test("the atomic write fsyncs the temp file before renameSync", () => {
    const src = readFileSync(new URL("../../bin/goal-loop.mjs", import.meta.url), "utf8");
    const start = src.indexOf("function writeFileAtomic");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = src.indexOf("\n}\n", start);
    expect(end).toBeGreaterThan(start);
    const body = src.slice(start, end);
    const fsync = body.indexOf("fsyncSync(");
    const rename = body.indexOf("renameSync(");
    expect(fsync).toBeGreaterThanOrEqual(0); // the durable-write step exists
    expect(rename).toBeGreaterThanOrEqual(0);
    expect(fsync).toBeLessThan(rename); // durability is established BEFORE the rename publishes the bytes
  });

  test("the mode probe only defaults on a proved-absent target, never on an unreadable one", () => {
    const src = readFileSync(new URL("../../bin/goal-loop.mjs", import.meta.url), "utf8");
    const start = src.indexOf("function writeFileAtomic");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = src.indexOf("\n}\n", start);
    const body = src.slice(start, end);
    const stat = body.indexOf("statSync(target)");
    expect(stat).toBeGreaterThanOrEqual(0);
    // a statSync failure that does not prove absence rethrows instead of folding to the default creation mode
    expect(body.slice(stat)).toMatch(/catch \(err\) \{\s*\n\s*if \(!provesAbsence\(err\)\) throw err;/);
  });
});

describe("status prints exactly one config line (regression)", () => {
  test("a missing config yields one 'config:' line naming the path and '(does not exist)'", () => {
    const home = fakeHome();
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const lines = r.stdout.split("\n").filter((l) => l.startsWith("config:"));
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain(join(home, ".config", "opencode"));
    expect(lines[0]).toContain("(does not exist)");
    rmSync(home, { recursive: true, force: true });
  });

  test("an existing config yields one 'config:' line with the path and no '(does not exist)'", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", STRICT);
    const r = status([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const lines = r.stdout.split("\n").filter((l) => l.startsWith("config:"));
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain(file);
    expect(lines[0]).not.toContain("(does not exist)");
    rmSync(home, { recursive: true, force: true });
  });
});

describe("uninstall delete message claims only what it observed (regression)", () => {
  test("deleting an install-skeleton config reports the skeleton, not its provenance", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home }); // fresh home -> install writes its skeleton
    const { file } = resolveScope([], { env: envFor(home), cwd: home });
    expect(existsSync(file)).toBe(true);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("(only install's skeleton remained)");
    expect(r.stdout).not.toContain("created by install");
    expect(existsSync(file)).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("uninstall keeps the user's comments and reports the entry it actually removed", () => {
  test("a comment inside the emptied plugins array keeps the property", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    // keep me\n    "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("// keep me");
    expect(text).toContain('"plugins"');
    expect(text).not.toContain(PLUGIN_SPEC);
    rmSync(home, { recursive: true, force: true });
  });

  test("a config file that still holds the user's comment is kept, not deleted", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  // my config\n  "plugins": ["${PLUGIN_SPEC}"]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toContain("// my config");
    expect(r.stdout).not.toContain("only install's skeleton remained");
    rmSync(home, { recursive: true, force: true });
  });

  test("the removed-entry report names the entry that was there, not the static spec", () => {
    const home = fakeHome();
    const dev = "github:paumkim/goal-loop#2a5b33a09054afd91f82d0a97b0d53d76b8b4ca2";
    const file = writeGlobalConfig(
      home,
      "opencode.jsonc",
      `{\n  "model": "x",\n  "plugins": [\n    {"package":"${dev}","options":{"update":{"channel":"dev","mode":"auto"}}}\n  ]\n}\n`,
    );
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(dev);
    expect(r.stdout).not.toContain(PLUGIN_SPEC);
    expect(readFileSync(file, "utf8")).not.toContain(dev);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("status classifies the opencode probe honestly (regression)", () => {
  test("probeOpencodeVersion maps ENOENT, timeout, spawn errors, exit codes, signals and success", () => {
    expect(probeOpencodeVersion({ error: { code: "ENOENT" } } as never)).toBe("not found on PATH");
    expect(probeOpencodeVersion({ error: { code: "ETIMEDOUT" } } as never)).toContain("timed out");
    expect(probeOpencodeVersion({ error: { code: "EACCES" } } as never)).toContain("failed to run");
    expect(probeOpencodeVersion({ status: 3, signal: null, stdout: "" } as never)).toBe("--version exited with code 3");
    expect(probeOpencodeVersion({ status: null, signal: "SIGTERM" } as never)).toContain("SIGTERM");
    expect(probeOpencodeVersion({ status: 0, stdout: "opencode 2.0.29\n" } as never)).toBe("opencode 2.0.29");
  });

  test("opencodeVersionTooOld flags only a present version below the documented >=2.0.29 floor", () => {
    expect(opencodeVersionTooOld("opencode 2.0.28")).toBe(true);
    expect(opencodeVersionTooOld("opencode v1.9.9")).toBe(true);
    expect(opencodeVersionTooOld("opencode 2.0.29")).toBe(false);
    expect(opencodeVersionTooOld("opencode v2.5.1")).toBe(false);
    expect(opencodeVersionTooOld("opencode 3.0.0")).toBe(false);
    expect(opencodeVersionTooOld("")).toBe(false);
    expect(opencodeVersionTooOld("not a version")).toBe(false);
    expect(opencodeVersionTooOld(null)).toBe(false);
  });

  test("status prints automatic OpenCode compatibility without changing its exit code", () => {
    const home = fakeHome();
    const opts = { env: envFor(home), cwd: home };
    const cases = [
      ["opencode 2.0.29", "compatible"],
      ["opencode 2.5.1", "compatible"],
      ["opencode 2.0.28", "incompatible"],
      ["not a version", "unknown"],
      [null, "unknown"],
    ] as const;
    for (const [opencodeVersion, compatibility] of cases) {
      const r = status([], { ...opts, opencodeVersion });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`opencode compatibility: ${compatibility}`);
      if (compatibility === "incompatible") expect(r.stdout).toContain("Upgrade opencode to >=2.0.29.");
    }
    rmSync(home, { recursive: true, force: true });
  });

  test("install warns (and still installs) when the injected opencode version is below the floor", () => {
    const home = fakeHome();
    const file = join(home, ".config", "opencode", "opencode.jsonc");
    const r = install([], { env: envFor(home), cwd: home, opencodeVersion: "opencode 2.0.10" });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("2.0.10");
    expect(r.stderr).toContain(">=2.0.29");
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    rmSync(home, { recursive: true, force: true });
  });

  test("install stays silent for a new-enough or absent/unparseable opencode version", () => {
    for (const opencodeVersion of ["opencode 2.9.0", "no version here", null]) {
      const home = fakeHome();
      const r = install([], { env: envFor(home), cwd: home, opencodeVersion });
      expect(r.code).toBe(0);
      expect(r.stderr).toBe("");
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a non-zero opencode shim is reported as an exit code, never as 'not found on PATH'", () => {
    const home = fakeHome();
    const bin = join(home, "bin");
    mkdirSync(bin, { recursive: true });
    const shim = join(bin, "opencode");
    writeFileSync(shim, "#!/bin/sh\nexit 3\n");
    chmodSync(shim, 0o755);
    const saved = process.env.PATH;
    process.env.PATH = bin;
    try {
      const r = status([], { env: envFor(home), cwd: home });
      expect(r.stdout).toContain("exited with code 3");
      expect(r.stdout).not.toContain("not found on PATH");
      expect(r.stdout).toContain("opencode compatibility: unknown");
    } finally {
      process.env.PATH = saved;
    }
    rmSync(home, { recursive: true, force: true });
  });

  test("no opencode on PATH is reported as not found", () => {
    const home = fakeHome();
    const empty = join(home, "empty-path");
    mkdirSync(empty, { recursive: true });
    const saved = process.env.PATH;
    process.env.PATH = empty;
    try {
      const r = status([], { env: envFor(home), cwd: home });
      expect(r.stdout).toContain("opencode: not found on PATH");
      expect(r.stdout).toContain("opencode compatibility: unknown");
    } finally {
      process.env.PATH = saved;
    }
    rmSync(home, { recursive: true, force: true });
  });
});

describe("bin/goal-loop.d.mts stays in sync with goal-loop.mjs (regression)", () => {
  test("the declarations declare every export of the .mjs and carry no stale value extras", async () => {
    const mjs = readFileSync(new URL("../../bin/goal-loop.mjs", import.meta.url), "utf8");
    const dts = readFileSync(new URL("../../bin/goal-loop.d.mts", import.meta.url), "utf8");

    // Runtime truth: what a consumer importing the .mjs actually observes.
    const ns = await import("../../bin/goal-loop.mjs");
    const runtimeExports = Object.keys(ns).sort();

    // Value declarations the .d.mts publishes. Interfaces and type aliases are
    // supporting types for those values, not value exports, and are
    // deliberately out of the comparison.
    const declared = new Set<string>();
    for (const m of dts.matchAll(/^export\s+(?:declare\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
      declared.add(m[1]!);
    }
    expect(declared.size).toBeGreaterThan(0);

    // Exact set equality in both directions: every real export is declared,
    // and every declared value export actually exists — nothing missing,
    // nothing stale.
    expect([...declared].sort()).toEqual(runtimeExports);

    // Source scan as a second leg: every `export ...` the .mjs text publishes
    // (line-anchored, so comments and calls cannot false-positive) appears as
    // a value declaration in the .d.mts.
    const mjsExports = [...mjs.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]!);
    expect(mjsExports.length).toBeGreaterThan(0);
    for (const name of mjsExports) {
      expect(dts).toMatch(new RegExp(`^export\\s+(?:declare\\s+)?(?:const|let|var|function|class)\\s+${name}\\b`, "m"));
    }
  });
});

describe("goal-loop identity", () => {
  test("--help names goal-loop and lists every command in aligned tables", async () => {
    const r = await runCli(["--help"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("goal-loop — status dashboard and plugin controls for OpenCode v2");
    expect(r.stdout).toContain("\nCommands\n  Command    Usage\n");
    expect(r.stdout).toContain("  dashboard  goal-loop (default): status + interactive menu");
    expect(r.stdout).toContain("  install    goal-loop install [--global|--project] [--dry-run]");
    expect(r.stdout).toContain("  uninstall  goal-loop uninstall");
    expect(r.stdout).toContain("  status     goal-loop status");
    expect(r.stdout).toContain("  update     goal-loop update");
    expect(r.stdout).toContain("  channel    goal-loop channel <main|dev> [--check|--dry-run] [--global|--project]");
    expect(r.stdout).toContain("  updates    goal-loop updates");
    expect(r.stdout).toContain("  stop       goal-loop stop");
    expect(r.stdout).toContain("  start      goal-loop start");
    expect(r.stdout).toContain("  usage      goal-loop usage");
    expect(r.stdout).toContain("  feedback   goal-loop feedback");
    expect(r.stdout).toContain("  flow       goal-loop flow");
    expect(r.stdout).toContain("\nOptions & values\n  Option              Description\n");
    expect(r.stdout).toContain("  main                newest stable release tag from GitHub (default)");
    expect(r.stdout).toContain("  --dry-run           print what would change; write nothing");
    expect(r.stdout).toMatch(/^ {2}--help\b/m);
    expect(r.stdout).toMatch(/^ {2}--version\b/m);
    // Every Commands row puts its invocation in the same column, and every
    // Options row (including wrapped continuations) its description there too.
    const lines = r.stdout.split("\n");
    const commandsStart = lines.indexOf("Commands");
    const optionsStart = lines.indexOf("Options & values");
    for (const line of lines.slice(commandsStart + 3, optionsStart - 1)) {
      expect(line.indexOf("goal-loop")).toBe(13);
    }
    for (const line of lines.slice(optionsStart + 3, -1)) {
      if (line.trim()) expect(line.slice(20).search(/\S/)).toBe(2);
    }
  });
  test("--version prints the goal-loop name and package.json's version", async () => {
    const pkg = await Bun.file(new URL("../../package.json", import.meta.url)).json();
    const r = await runCli(["--version"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`goal-loop ${pkg.version}\n`);
  });
  test("the baked-in FALLBACK_VERSION equals package.json's version (standalone installs)", async () => {
    const pkg = await Bun.file(new URL("../../package.json", import.meta.url)).json();
    const src = readFileSync(new URL("../../bin/goal-loop.mjs", import.meta.url), "utf8");
    const match = src.match(/const FALLBACK_VERSION = "([^"]+)"/);
    expect(match?.[1]).toBe(pkg.version);
  });
  test("--self is only accepted by uninstall", async () => {
    const r = await runCli(["--self"]);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("--self only applies to uninstall");
  });
});

describe("uninstall --self removes the CLI script (and only a real goal-loop script)", () => {
  const scriptFor = (dir: string, body: string): string => {
    const file = join(dir, "goal-loop");
    writeFileSync(file, body);
    return file;
  };
  const cliBody = (): string =>
    readFileSync(new URL("../../bin/goal-loop.mjs", import.meta.url), "utf8");
  test("--self deletes the running script after removing the plugin entry", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const script = scriptFor(home, cliBody());
    const r = uninstall(["--self"], { env: envFor(home), cwd: home, selfPath: script });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`deleted ${script}`);
    expect(existsSync(script)).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });
  test("--self --dry-run names the script and deletes nothing", () => {
    const home = fakeHome();
    install([], { env: envFor(home), cwd: home });
    const script = scriptFor(home, cliBody());
    const r = uninstall(["--self", "--dry-run"], { env: envFor(home), cwd: home, selfPath: script });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`dry-run: would delete ${script}`);
    expect(existsSync(script)).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
  test("--self refuses a file that is not the goal-loop CLI", () => {
    const home = fakeHome();
    const script = scriptFor(home, "#!/bin/sh\necho not the cli\n");
    const r = uninstall(["--self"], { env: envFor(home), cwd: home, selfPath: script });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("self-removal skipped");
    expect(existsSync(script)).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("install.sh (the GitHub one-liner)", () => {
  const installer = new URL("../../install.sh", import.meta.url).pathname;
  test("installs the CLI into GOAL_LOOP_BIN_DIR from a local source, no network", () => {
    const home = fakeHome();
    const binDir = join(home, "bin");
    const r = spawnSync("sh", [installer], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        GOAL_LOOP_BIN_DIR: binDir,
        GOAL_LOOP_SOURCE: new URL("../../bin/goal-loop.mjs", import.meta.url).pathname,
        GOAL_LOOP_NO_RUN: "1",
      },
    });
    expect(r.status).toBe(0);
    const target = join(binDir, "goal-loop");
    expect(existsSync(target)).toBe(true);
    expect(statSync(target).mode & 0o111).not.toBe(0);
    const version = spawnSync(process.execPath, [target, "--version"], { encoding: "utf8" });
    expect(version.stdout.trim()).toMatch(/^goal-loop \d+\.\d+\.\d+$/);
    rmSync(home, { recursive: true, force: true });
  });
  test("is executable and carries the documented GitHub one-liner", () => {
    const file = new URL("../../install.sh", import.meta.url).pathname;
    expect(statSync(file).mode & 0o111).not.toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("curl -fsSL https://raw.githubusercontent.com/paumkim/goal-loop/main/install.sh | sh");
    expect(text).toContain("goal-loop uninstall --self");
  });
  test("refuses an empty HOME instead of installing into /.local/bin", () => {
    const r = spawnSync("sh", [installer], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: "", GOAL_LOOP_NO_RUN: "1" },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("HOME is empty");
    expect(r.stderr).toContain("GOAL_LOOP_BIN_DIR");
  });
  const runInstaller = (args: string[], extraEnv: Record<string, string> = {}) => {
    const home = fakeHome();
    const binDir = join(home, "bin");
    const spawned = spawnSync("sh", [installer, ...args], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        GOAL_LOOP_BIN_DIR: binDir,
        GOAL_LOOP_SOURCE: new URL("../../bin/goal-loop.mjs", import.meta.url).pathname,
        ...extraEnv,
      },
    });
    return {
      spawned,
      target: join(binDir, "goal-loop"),
      config: join(home, ".config", "opencode", "opencode.jsonc"),
      cleanup: () => rmSync(home, { recursive: true, force: true }),
    };
  };
  test("--bogus exits 1 before installing anything", () => {
    const { spawned, target, cleanup } = runInstaller(["--bogus"], { GOAL_LOOP_NO_RUN: "1" });
    expect(spawned.status).toBe(1);
    expect(spawned.stderr).toContain("unknown flag --bogus");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("--help prints installer usage and installs nothing", () => {
    const { spawned, target, cleanup } = runInstaller(["--help"]);
    expect(spawned.status).toBe(0);
    expect(spawned.stdout).toContain("usage: install.sh");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("--help with extra args exits 1 before installing anything", () => {
    const { spawned, target, cleanup } = runInstaller(["--help", "extra"], { GOAL_LOOP_NO_RUN: "1" });
    expect(spawned.status).toBe(1);
    expect(spawned.stderr).toContain("-h/--help must be the only argument");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("--dry-run previews without installing the CLI or writing the config", () => {
    const { spawned, target, config, cleanup } = runInstaller(["--dry-run"]);
    expect(spawned.status).toBe(0);
    expect(spawned.stdout).toContain("dry-run: would install the CLI");
    expect(existsSync(target)).toBe(false);
    expect(existsSync(config)).toBe(false);
    cleanup();
  });
  test("a full install ends with the next step: restart, open the project, type work", () => {
    const { spawned, target, cleanup } = runInstaller([]);
    expect(spawned.status).toBe(0);
    expect(existsSync(target)).toBe(true);
    expect(spawned.stdout).toContain("type `work`");
    expect(spawned.stdout).toContain("type: work");
    expect(spawned.stdout).toContain("first run bootstraps");
    expect(spawned.stdout).not.toContain("/loop");
    cleanup();
  });
  test("--dry-run with an installed CLI forwards the flag and keeps the binary", () => {
    const home = fakeHome();
    const binDir = join(home, "bin");
    mkdirSync(binDir, { recursive: true });
    const target = join(binDir, "goal-loop");
    writeFileSync(target, '#!/bin/sh\nprintf "cli: %s\\n" "$*"\n', { mode: 0o755 });
    const r = spawnSync("sh", [installer, "--dry-run", "--project"], {
      encoding: "utf8",
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        GOAL_LOOP_BIN_DIR: binDir,
        GOAL_LOOP_SOURCE: new URL("../../bin/goal-loop.mjs", import.meta.url).pathname,
      },
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("cli: install --dry-run --project");
    expect(readFileSync(target, "utf8")).toContain("printf");
    rmSync(home, { recursive: true, force: true });
  });
  test("--global --project exits 1 before installing anything", () => {
    const { spawned, target, cleanup } = runInstaller(["--global", "--project"], { GOAL_LOOP_NO_RUN: "1" });
    expect(spawned.status).toBe(1);
    expect(spawned.stderr).toContain("mutually exclusive");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("a positional argument exits 1 before installing anything", () => {
    const { spawned, target, cleanup } = runInstaller(["junk"], { GOAL_LOOP_NO_RUN: "1" });
    expect(spawned.status).toBe(1);
    expect(spawned.stderr).toContain("unexpected argument: junk");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("GOAL_LOOP_NO_RUN=yes installs the CLI only", () => {
    const { spawned, target, config, cleanup } = runInstaller([], { GOAL_LOOP_NO_RUN: "yes" });
    expect(spawned.status).toBe(0);
    expect(existsSync(target)).toBe(true);
    expect(existsSync(config)).toBe(false);
    cleanup();
  });
  test("GOAL_LOOP_NO_RUN=garbage exits 1 before installing anything", () => {
    const { spawned, target, cleanup } = runInstaller([], { GOAL_LOOP_NO_RUN: "garbage" });
    expect(spawned.status).toBe(1);
    expect(spawned.stderr).toContain("GOAL_LOOP_NO_RUN must be");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("GOAL_LOOP_NO_RUN= (empty) exits 1 before installing anything", () => {
    const { spawned, target, cleanup } = runInstaller([], { GOAL_LOOP_NO_RUN: "" });
    expect(spawned.status).toBe(1);
    expect(spawned.stderr).toContain("GOAL_LOOP_NO_RUN must be");
    expect(existsSync(target)).toBe(false);
    cleanup();
  });
  test("GOAL_LOOP_NO_RUN=false runs the install", () => {
    const { spawned, target, config, cleanup } = runInstaller([], { GOAL_LOOP_NO_RUN: "false" });
    expect(spawned.status).toBe(0);
    expect(existsSync(target)).toBe(true);
    expect(existsSync(config)).toBe(true);
    cleanup();
  });
  test("an interrupt during the bun shebang rewrite removes both temp files", () => {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-installer-signal-"));
    scratchDirs.push(dir);
    const tools = join(dir, "tools");
    const bin = join(dir, "bin");
    mkdirSync(tools);
    mkdirSync(bin);
    // Real POSIX tools but no node: runtime detection must pick the bun rewrite branch.
    for (const cmd of ["sh", "sed", "head", "grep", "mkdir", "cp", "chmod", "rm"]) {
      const real = execFileSync("sh", ["-c", `command -v ${cmd}`], { encoding: "utf8" }).trim();
      symlinkSync(real, join(tools, cmd));
    }
    writeFileSync(join(tools, "bun"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    // Hit the installer with TERM at the moment it holds both temp files: the
    // sed redirect has created $TMP.bun and mv has not yet consumed it.
    writeFileSync(join(tools, "mv"), '#!/bin/sh\nkill -TERM "$PPID" 2>/dev/null || true\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(dir, "cli.mjs"), '#!/usr/bin/env node\nprocess.exit(0);\n');
    const r = spawnSync("sh", [installer], {
      encoding: "utf8",
      env: {
        PATH: tools,
        HOME: dir,
        GOAL_LOOP_BIN_DIR: bin,
        GOAL_LOOP_SOURCE: join(dir, "cli.mjs"),
        GOAL_LOOP_NO_RUN: "1",
      },
    });
    expect(r.status).not.toBe(0);
    // The buggy trap removed only $TMP and left $TARGET.tmp.<pid>.bun behind.
    expect(readdirSync(bin).filter((f) => f.includes(".tmp."))).toEqual([]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("install/uninstall round-trips byte-for-byte (formatting fidelity)", () => {
  test("a comment after the last plugin, an inline block comment and CRLF all survive a round trip", () => {
    const home = fakeHome();
    const original =
      '{\r\n  // my settings\r\n  "$schema": "https://opencode.ai/config.json",\r\n  "model": "x", /* keep me */\r\n  "plugins": [\r\n    "some-other-plugin" // trailing comment\r\n  ],\r\n}\r\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a block comment before the first key round-trips byte-for-byte", () => {
    const home = fakeHome();
    const original = '{\n  /* settings */ "model": "x"\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    // The comment is user text, not indentation: it must not be copied into the inserted lines.
    expect(readFileSync(file, "utf8")).toBe(`{\n  "plugins": [\n    "${PLUGIN_SPEC}"\n  ],\n  /* settings */ "model": "x"\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment between the entry and its comma: uninstall succeeds and keeps the comment", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "${PLUGIN_SPEC}" /* pinned */,\n    "other"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    /* pinned */\n    "other"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma after the entry never moves into the previous line's comment", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other", // keep\n    "${PLUGIN_SPEC}",\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other", // keep\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a comma ending a line comment is user text: dropping the plugins property keeps it (LF)", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  // note,\n  "plugins": ["${PLUGIN_SPEC}"]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("{\n  // note,\n}\n");
    rmSync(home, { recursive: true, force: true });
  });

  test("a comma ending a line comment is user text: dropping the plugins property keeps it (CRLF)", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\r\n  // note,\r\n  "plugins": ["${PLUGIN_SPEC}"]\r\n}\r\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("{\r\n  // note,\r\n}\r\n");
    rmSync(home, { recursive: true, force: true });
  });

  test("a comma ending a line comment is user text: removing the first array element keeps it", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    // note,\n    "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    // note,\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a block comment before the entry's separator comma stays intact", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other" /* keep */,\n    "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other" /* keep */\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a line comment before the entry's separator comma stays intact", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": ["other" // keep\n  , "${PLUGIN_SPEC}"]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": ["other" // keep\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a separator on its own line under a line comment leaves no indented blank line (LF)", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other" // note\n    , "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other" // note\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a separator on its own line under a line comment leaves no indented blank line (CRLF)", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\r\n  "plugins": [\r\n    "other" // note\r\n    , "${PLUGIN_SPEC}"\r\n  ]\r\n}\r\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\r\n  "plugins": [\r\n    "other" // note\r\n  ]\r\n}\r\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a separator on its own line under a block comment leaves no indented blank line", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other" /* note */\n    , "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other" /* note */\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a separator on a line of its own leaves no indented blank line", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other"\n    , "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a comma-first separator after the first entry is taken with it", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "${PLUGIN_SPEC}"\n  , "other"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n  "other"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a comma-first separator after a middle entry is taken with it", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "a",\n    "${PLUGIN_SPEC}"\n  , "b"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "a",\n  "b"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a comma ending a preceding line comment is never taken for the separator", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    // note,\n    "${PLUGIN_SPEC}" // trailing\n    , "b"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    // note,\n    // trailing\n     "b"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a preceding line comment ending in a comma never swallows the next plugin entry", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "a", // note,\n    "${PLUGIN_SPEC}" /* c */, "b"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "a", // note,\n    /* c */ "b"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma after the entry is taken when removing the separator would end in a line comment", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other" // note\n    , "${PLUGIN_SPEC}", // trailing\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other" // note\n // trailing\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma after a line comment is taken instead of stranding it", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "other",\n    // note\n    "${PLUGIN_SPEC}", // trailing\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other"\n    // note\n // trailing\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a single-line plugins array round-trips byte-for-byte (LF)", () => {
    const home = fakeHome();
    const original = '{\n  "model": "x",\n  "plugins": ["some-other-plugin"]\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a single-line plugins array round-trips byte-for-byte (CRLF)", () => {
    const home = fakeHome();
    const original = '{\r\n  "model": "x",\r\n  "plugins": ["some-other-plugin"]\r\n}\r\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a CRLF config keeps CRLF on every inserted line", () => {
    const home = fakeHome();
    const original = '{\r\n  "model": "x",\r\n  "plugins": [\r\n    "some-other-plugin"\r\n  ]\r\n}\r\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    const installed = readFileSync(file, "utf8");
    expect(installed).toContain(PLUGIN_SPEC);
    // A bare LF after removing every CRLF pair would be an LF-only line ending.
    expect(installed.replace(/\r\n/g, "")).not.toContain("\n");
    uninstall([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment-only empty plugins array round-trips byte-for-byte", () => {
    const home = fakeHome();
    const original = '{\n  "plugins": [\n    // keep me\n  ],\n  "model": "x"\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment-only empty plugins array round-trips byte-for-byte (CRLF)", () => {
    const home = fakeHome();
    const original = '{\r\n  "plugins": [\r\n    /* keep */\r\n  ]\r\n}\r\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a single-line comment-only plugins array round-trips byte-for-byte", () => {
    // `[ /* block */ ]` used to be broken into two lines on install, stranding the
    // comment's trailing space on a line of its own; uninstall could not undo that.
    const home = fakeHome();
    for (const original of ['{\n  "plugins": [ /* block */ ]\n}\n', '{\n  "plugins": [ /* block */ ], "model": "test/model"\n}\n']) {
      const file = writeGlobalConfig(home, "opencode.jsonc", original);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(original);
    }
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment sharing the emptied plugins property's line keeps the property (round trip)", () => {
    // Dropping the emptied property moved the comment that shared its line: onto its own
    // line after the comma, or onto the previous property inline (`"model": "x" /* keep */`).
    // The comment is user text attached to the plugins line, so the property stays as `[]`.
    const home = fakeHome();
    const originals = [
      '{\n  "plugins": [], /* keep */\n  "model": "x"\n}\n',
      '{\n  "model": "x",\n  "plugins": [] /* keep */\n}\n',
      '{ "model": "x", "plugins": [] /* keep */, "theme": "dark" }\n',
      '{\n  "plugins": [], // keep\r\n  "model": "x"\r\n}\r\n',
    ];
    for (const original of originals) {
      const file = writeGlobalConfig(home, "opencode.jsonc", original);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(original);
    }
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment hugging a single-line array round-trips byte-for-byte", () => {
    // Install put a separator space after the comment (`[/**/ entry]`) because the byte
    // before it was `/`; uninstall reclaims whitespace only next to a comma, so the space
    // stranded as `[/**/ ]`. No separator is needed: a comment already ends at its `/`.
    const home = fakeHome();
    const original = '{\n  "plugins":[/**/]\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a CRLF file with an LF-only array interior round-trips byte-for-byte", () => {
    // The inserted entry line followed the file's CRLF even where the array interior was
    // LF-only, so the comment gained a CRLF that uninstall could not take back.
    const home = fakeHome();
    const original = '{\r\n  "plugins": [\n    // keep\n  ]\r\n}\r\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a same-line comment after an emptied plugins array keeps the file valid", () => {
    // Dropping the property left `/* b */,` behind, which is not parseable: uninstall
    // exited 1 with the plugin still installed. The empty array stays instead.
    const home = fakeHome();
    const original = '{\n  "plugins": [] /* b */,\n  "a": 1\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a line comment before the removed last entry keeps its line ending", () => {
    // The entry's insertion whitespace was stripped together with the newline that
    // terminates the user's line comment, so the closing bracket landed inside it
    // (`["a" // note]`) and the re-parse threw with the plugin still installed.
    const home = fakeHome();
    const original = `{\n  "plugins": ["a", // note\n    "${PLUGIN_SPEC}"]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": ["a" // note\n]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma after the removed last entry keeps the line comment's line ending", () => {
    const home = fakeHome();
    const original = `{\n  "plugins": ["a", // note\n    "${PLUGIN_SPEC}",]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": ["a", // note\n]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a line comment before the removed last entry keeps every following comment line", () => {
    const home = fakeHome();
    const original = `{\n  "plugins": ["a", // c1\n  // c2\n  "${PLUGIN_SPEC}"]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": ["a" // c1\n  // c2\n]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a comment between the removed first entry and its comma is kept, the comma is not left keyless", () => {
    // Removing only the entry left `[/* c */, "a"]`: a leading comma with no member.
    const home = fakeHome();
    const original = `{\n  "plugins": ["${PLUGIN_SPEC}" /* c */, "a"]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [/* c */ "a"]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a line comment between the removed first entry and its comma keeps its line ending", () => {
    const home = fakeHome();
    const original = `{\n  "plugins": ["${PLUGIN_SPEC}" // c\n, "a"]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [// c\n "a"]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("uninstalling an entry that owns its line leaves no blank line behind", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    // c\n    "${PLUGIN_SPEC}"\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    // c\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing inline comment takes the removed entry's indentation, not an extra space", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", `{\n  "plugins": [\n    "${PLUGIN_SPEC}" // c\n  ]\n}\n`);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    // c\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("removing a first entry from a multiline array keeps the next entry's indentation", () => {
    const home = fakeHome();
    const original = `{\n  "plugins": [\n    "${PLUGIN_SPEC}",\n    "other"\n  ]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": [\n    "other"\n  ]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("removing an inline middle entry leaves a single separating space", () => {
    const home = fakeHome();
    const original = `{\n  "plugins": ["a", "${PLUGIN_SPEC}", "b"]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "plugins": ["a", "b"]\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("dropping an emptied plugins property leaves the next key's indentation intact", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", '{\n  "plugins": [], "model": "x"\n}\n');
    install([], { env: envFor(home), cwd: home });
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe('{\n  "model": "x"\n}\n');
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma in a single-line plugins array survives a round trip", () => {
    const home = fakeHome();
    const original = '{\n  "plugins": ["a",]\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma in a multiline plugins array survives a round trip", () => {
    const home = fakeHome();
    const original = '{\n  "plugins": [\n    "a",\n  ]\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a trailing comma with a comment survives a round trip", () => {
    const home = fakeHome();
    const original = '{\n  "plugins": [\n    "a", // keep\n  ]\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("the plugin entry inserted before the first key does not shift that key's indentation", () => {
    const home = fakeHome();
    const original = '{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "x"\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    const installed = readFileSync(file, "utf8");
    expect(installed).toContain('\n  "$schema"');
    expect(installed).not.toContain('\n    "$schema"');
    uninstall([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a pre-existing $schema-only config is restored on uninstall, not deleted", () => {
    const home = fakeHome();
    const original = '{\n  "$schema": "https://opencode.ai/config.json"\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("a pre-existing empty object config is restored on uninstall, not deleted", () => {
    const home = fakeHome();
    const original = "{}\n";
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    uninstall([], { env: envFor(home), cwd: home });
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  // The closing bracket shares the last element's line: no newline+indent belongs to the
  // user before `]`, so install must not synthesize one that uninstall cannot take back.
  for (const original of ['{"plugins": ["other" /* c\nx */]}', '{"plugins": ["other" /* c\nx */,]}', '{"plugins": ["other", \n /* c */]}', '{"plugins": ["other" // c\n,]}']) {
    test(`an array tail without its own closing-bracket line round-trips: ${JSON.stringify(original)}`, () => {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.jsonc", original);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(original);
      rmSync(home, { recursive: true, force: true });
    });
  }

  // A comment-only array: a multi-line comment (or a comma inside one) must not be read as
  // a layout the user owns.
  for (const original of ['{"plugins": [/* c\nd */]}', '{"plugins": [/* , */]}', '{"plugins": [/* a */\n/* b */]}']) {
    test(`a comment-only plugins array round-trips: ${JSON.stringify(original)}`, () => {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.jsonc", original);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(original);
      rmSync(home, { recursive: true, force: true });
    });
  }
});

/**
 * Editor edge shapes the CLI meets in real opencode configs: an object holding nothing but a
 * comment, a first property sharing the opening brace's line, and array elements that are not
 * strings. Each was an uncovered branch of the JSONC editor in bin/goal-loop.mjs.
 */
describe("opencode config editor edge shapes (regression)", () => {
  test("a comment in an otherwise empty object survives the plugins insertion", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", "{ // my config\n}\n");
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("// my config");
    expect(text).toContain(PLUGIN_SPEC);
    expect(status([], { env: envFor(home), cwd: home }).stdout.toLowerCase()).toContain("installed");
    rmSync(home, { recursive: true, force: true });
  });

  test("a first property sharing the opening brace's line keeps its key through install and uninstall", () => {
    const home = fakeHome();
    const file = writeGlobalConfig(home, "opencode.jsonc", '{ "theme": "dark" }\n');
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    const text = readFileSync(file, "utf8");
    expect(text).toContain('"theme": "dark"');
    expect(text).not.toContain(PLUGIN_SPEC);
    rmSync(home, { recursive: true, force: true });
  });

  test("a config whose first property shares the opening brace's line round-trips byte for byte", () => {
    const shapes = [
      '{ "theme": "dark" }\n',
      '{ "a": 1, "b": 2 }\n',
      '{ "a": 1,\n  "b": 2\n}\n',
      '{ "a": 1 }\n',
      '{ "theme": "dark" }\r\n',
    ];
    for (const shape of shapes) {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.json", shape);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(shape);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a comment trailing the opening brace's line round-trips byte for byte", () => {
    // Install inserts the plugins block between the anchor value and the comment; uninstall
    // must take back exactly that block, keeping the comment's original spacing (with or
    // without a user trailing comma) instead of stranding it on its own line.
    const shapes = [
      '{ "theme": "dark" // c\n}\n',
      '{ "theme": "dark", // c\n}\n',
      '{ "theme": "dark" /* c */ }\n',
      '{ "theme": "dark", /* c */ }\n',
      '{ "a": 1, "b": 2 // c\n}\n',
      '{ "a": 1, // c\r\n  "b": 2\r\n}\r\n',
    ];
    for (const shape of shapes) {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.jsonc", shape);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(shape);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a comment owning the line after the anchor round-trips byte for byte", () => {
    // Install puts the plugins block between the anchor value and the comment on the next
    // line, so uninstall has to take back install's separator comma too: it dropped the
    // member's whole line and left `"a": 1,` before the comment. A comma the user wrote
    // after the anchor survives as the separator instead.
    const shapes = [
      '{ "a": 1\n  // c\n}\n',
      '{ "a": 1\n  /* c */\n}\n',
      '{ "a": 1\n  // c\n\n}\n',
      '{ "a": 1\r\n  // c\r\n}\r\n',
      '{ "a": 1, "b": 2\n  // c\n}\n',
      '{ "a": 1,\n  // c\n}\n',
    ];
    for (const shape of shapes) {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.jsonc", shape);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(shape);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("the separator install put before the plugins property is the one uninstall takes back", () => {
    // Install inserts the block after the anchor value, so the comma right before the
    // property is install's and everything after it is the user's original tail (a
    // trailing comma, a comment, the next key). Uninstall used to take the following
    // comma instead: install's separator stayed and the user's comma went, so the file
    // gained `,\n  ` before the closing brace or an LF turned into CRLF.
    const shapes = [
      '{"":[],"":null,}\n', // inline anchor, user trailing comma
      '{""//\n:{//\n"":[]},}\n', // comment-bearing key, user trailing comma
      '{"":[{"":""}/**/]\t,\n""/**/://\n5}\n', // user tab+comma on the anchor line
      '{"":{"":[],""/**///\n:["",""/**/]\r\n}\n}\n', // mixed line endings
    ];
    for (const shape of shapes) {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.jsonc", shape);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(shape);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("an anchor value on the opening line before a closing brace on its own line round-trips", () => {
    const shapes = ['{ "a": 1\n}\n', '{ "a": 1, "b": 2\n}\n', '{ "a": 1\r\n}\r\n'];
    for (const shape of shapes) {
      const home = fakeHome();
      const file = writeGlobalConfig(home, "opencode.json", shape);
      install([], { env: envFor(home), cwd: home });
      expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
      const r = uninstall([], { env: envFor(home), cwd: home });
      expect(r.code).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(shape);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("off-contract array elements survive install and uninstall byte for byte", () => {
    const home = fakeHome();
    const original = '{\n  "plugins": [42, { "package": "other" }]\n}\n';
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    install([], { env: envFor(home), cwd: home });
    expect(readFileSync(file, "utf8")).toContain(PLUGIN_SPEC);
    const r = uninstall([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });

  test("an object-shaped goal-loop entry counts as installed and is never duplicated", () => {
    const home = fakeHome();
    const original = `{\n  "plugins": [{ "package": "${PLUGIN_SPEC}", "options": { "a": 1 } }]\n}\n`;
    const file = writeGlobalConfig(home, "opencode.jsonc", original);
    const r = install([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("already installed");
    expect(readFileSync(file, "utf8")).toBe(original);
    rmSync(home, { recursive: true, force: true });
  });
});

/**
 * Presence-unknown detection: `existsSync` follows symlinks, so a looped config
 * (ELOOP) reads as absent — scope resolution skipped it for a later candidate,
 * install treated it as missing and replaced the link itself with a skeleton,
 * and status/uninstall reported "not installed". Only ENOENT/ENOTDIR prove
 * absence; an unknown presence counts as present and the read fails loudly.
 */
describe("installer presence-unknown config probes", () => {
  const loopedConfig = (path: string): void => {
    mkdirSync(join(path, ".."), { recursive: true });
    symlinkSync(path.split("/").pop() ?? "opencode.jsonc", path);
  };

  test("global scope selects a looped opencode.jsonc over a readable opencode.json", () => {
    const home = fakeHome();
    const dir = join(home, ".config", "opencode");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "opencode.json"), "{}");
    const looped = join(dir, "opencode.jsonc");
    loopedConfig(looped);
    expect(resolveScope([], { env: envFor(home), cwd: home }).file).toBe(looped);
    rmSync(home, { recursive: true, force: true });
  });

  test("project scope selects a looped opencode.json over a readable opencode.jsonc", () => {
    const home = fakeHome();
    const proj = join(home, "proj");
    mkdirSync(proj, { recursive: true });
    writeFileSync(join(proj, "opencode.jsonc"), "{}");
    const looped = join(proj, "opencode.json");
    loopedConfig(looped);
    expect(resolveScope(["--project"], { env: envFor(home), cwd: proj }).file).toBe(looped);
    rmSync(home, { recursive: true, force: true });
  });

  test("install fails loudly on a looped config instead of replacing the link with a skeleton", () => {
    const home = fakeHome();
    const dir = join(home, ".config", "opencode");
    const looped = join(dir, "opencode.jsonc");
    loopedConfig(looped);
    expect(() => install([], { env: envFor(home), cwd: home })).toThrow(/ELOOP/);
    expect(lstatSync(looped).isSymbolicLink()).toBe(true); // the link itself survives
    rmSync(home, { recursive: true, force: true });
  });

  test("uninstall fails loudly on a looped config instead of reporting not installed", () => {
    const home = fakeHome();
    const looped = join(home, ".config", "opencode", "opencode.jsonc");
    loopedConfig(looped);
    expect(() => uninstall([], { env: envFor(home), cwd: home })).toThrow(/ELOOP/);
    expect(lstatSync(looped).isSymbolicLink()).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });

  test("status fails loudly on a looped config instead of reporting it missing", () => {
    const home = fakeHome();
    const looped = join(home, ".config", "opencode", "opencode.jsonc");
    loopedConfig(looped);
    expect(() => status([], { env: envFor(home), cwd: home })).toThrow(/ELOOP/);
    rmSync(home, { recursive: true, force: true });
  });

  test("readUpdatePrefs fails loudly on a looped config instead of returning defaults", () => {
    const home = fakeHome();
    const looped = join(home, ".config", "opencode", "opencode.jsonc");
    loopedConfig(looped);
    expect(() => readUpdatePrefs([], { env: envFor(home), cwd: home })).toThrow(/ELOOP/);
    rmSync(home, { recursive: true, force: true });
  });
});

describe("run-state toggle documentation", () => {
  // `goal-loop stop` is the only way to silence the plugin without uninstalling it, so the two
  // pages a user reads for commands must name the toggle; docs/harness-providers.md carries the
  // full run-state detail. Without this pin the command pair dropped out of README unnoticed.
  test("README and the install page document goal-loop stop and start", () => {
    const root = join(import.meta.dir, "..", "..");
    for (const doc of ["README.md", "docs/install.html"]) {
      const text = readFileSync(join(root, doc), "utf8");
      expect(text, `${doc} must document goal-loop stop`).toContain("goal-loop stop");
      expect(text, `${doc} must document goal-loop start`).toContain("goal-loop start");
    }
  });
});

// Pentest target resolution mirrors the plugin resolver in
// src/plugin/goal-loop/work-flow-resolve.ts, which this bin cannot import. REA targets
// use the same rules: nested `work.flow`/`work.pentestTarget`/`work.reaTarget` win over
// flat aliases, unknown or absent reads as maintain, relative targets must stay inside
// the project root, and no target means the project root itself.
describe("goal-loop flow selection semantics", () => {
  const root = "/proj";

  test("nested pentest with a relative target resolves against the project root", () => {
    const sel = selectionFromConfig({ work: { flow: "pentest", pentestTarget: "nested/target" } }, root);
    expect(sel.flow).toBe("pentest");
    expect(sel.source).toBe("nested");
    expect(sel.target).toBe("nested/target");
    expect(sel.targetSource).toBe("nested");
    expect(sel.resolvedTarget).toBe(resolve(root, "nested/target"));
    expect(sel.configPath).toBe(join(root, ".goal-loop", "coordinator", "work-flow.json"));
  });

  test("rejects absolute and escaping pentest targets visibly", () => {
    expect(() => selectionFromConfig({ work: { flow: "pentest", pentestTarget: join(root, "absolute") } }, root)).toThrow(/absolute paths are rejected/);
    expect(() => selectionFromConfig({ work: { flow: "pentest", pentestTarget: "../other" } }, root)).toThrow(/outside the session project root/);
    expect(() => selectionFromConfig({ work: { flow: "pentest", pentestTarget: "nested/../../other" } }, root)).toThrow(/outside the session project root/);
  });

  test("pentest rejects control characters and ill-formed Unicode before display or prompt use", () => {
    for (const target of ["bad\npath", "bad\tpath", "bad\x1b[2J", "bad\x7fpath", "bad\u009bpath", "\uD800", "\uDC00"]) {
      expect(() => selectionFromConfig({ work: { flow: "pentest", pentestTarget: target } }, root)).toThrow(/Invalid pentestTarget/);
    }
  });

  test("rejects malformed pentest config instead of selecting maintain", () => {
    expect(() => selectionFromConfig({ work: "pentest" }, root)).toThrow(/Invalid pentest configuration/);
    expect(() => selectionFromConfig({ work: { flow: "pentest", pentestTarget: 42 } }, root)).toThrow(/Invalid pentestTarget/);
  });

  test("rejects malformed rea config instead of selecting maintain", () => {
    expect(() => selectionFromConfig({ work: "rea" }, root)).toThrow(/Invalid rea configuration/);
    expect(() => selectionFromConfig({ work: " ReA " }, root)).toThrow(/Invalid rea configuration/);
    expect(() => selectionFromConfig({ work: { flow: "rea", reaTarget: 42 } }, root)).toThrow(/Invalid reaTarget: expected a relative path string/);
    expect(() => selectionFromConfig({ workFlow: "rea", reaTarget: null }, root)).toThrow(/Invalid reaTarget: expected a relative path string/);
  });

  test("rejects absolute, win32-absolute, and escaping rea targets visibly", () => {
    for (const target of [join(root, "absolute"), "C:\\outside", "\\\\server\\share"]) {
      expect(() => selectionFromConfig({ work: { flow: "rea", reaTarget: target } }, root)).toThrow(/Invalid reaTarget.*absolute paths are rejected/);
    }
    for (const target of ["../other", "nested/../../other"]) {
      expect(() => selectionFromConfig({ workFlow: "rea", reaTarget: target }, root)).toThrow(/Invalid reaTarget.*outside the session project root/);
    }
  });

  test("rea rejects drive-relative and backslash traversal targets", () => {
    for (const target of ["C:foo", "c:..\\outside", "Z:"]) {
      expect(() => selectionFromConfig({ work: { flow: "rea", reaTarget: target } }, root)).toThrow(/Invalid reaTarget.*drive-prefix paths are rejected/);
    }
    for (const target of ["..\\outside", "nested\\..\\outside", "nested\\.."]) {
      expect(() => selectionFromConfig({ workFlow: "rea", reaTarget: target }, root)).toThrow(/Invalid reaTarget.*outside the session project root/);
    }
  });

  test("rea rejects control characters before they can reach displayed paths", () => {
    for (const target of ["bad\npath", "bad\tpath", "bad\x1b[2J", "bad\x7fpath", "bad\u009bpath"]) {
      expect(() => selectionFromConfig({ work: { flow: "rea", reaTarget: target } }, root)).toThrow(/Invalid reaTarget: control characters are not allowed/);
    }
  });

  test("rea rejects targets whose compact full-policy recap is overlong", () => {
    expect(() => selectionFromConfig({ work: { flow: "rea", reaTarget: "x".repeat(900) } }, root)).toThrow(/Invalid reaTarget.*too long for a full-policy REA recap/);
  });

  test("rea rejects target names outside the permission grammar and ill-formed Unicode", () => {
    for (const target of ["my target", "😀", "bad;name", "\uD800", "\uDC00"]) {
      expect(() => selectionFromConfig({ work: { flow: "rea", reaTarget: target } }, root)).toThrow(/Invalid reaTarget/);
    }
  });

  test("nested keys win over flat aliases for both flow and target", () => {
    const sel = selectionFromConfig(
      { work: { flow: "maintain", pentestTarget: "nested-target" }, workFlow: "pentest", pentestTarget: "flat-target" },
      root,
    );
    expect(sel.flow).toBe("maintain");
    expect(sel.source).toBe("nested");
  });

  test("an unknown nested flow still wins over a pentest flat alias (reads as maintain)", () => {
    const sel = selectionFromConfig({ work: { flow: "bogus" }, workFlow: "pentest" }, root);
    expect(sel.flow).toBe("maintain");
    expect(sel.source).toBe("nested");
    expect(sel.configuredFlow).toBe("bogus");
  });

  test("flat aliases are the fallback when the nested keys are absent or non-strings", () => {
    const flat = selectionFromConfig({ workFlow: "pentest", pentestTarget: "flat-target" }, root);
    expect(flat.flow).toBe("pentest");
    expect(flat.source).toBe("flat");
    expect(flat.targetSource).toBe("flat");
    expect(flat.resolvedTarget).toBe(resolve(root, "flat-target"));
    const nonStringNested = selectionFromConfig({ work: { flow: 42 }, workFlow: " PENTEST " }, root);
    expect(nonStringNested.flow).toBe("pentest");
    expect(nonStringNested.source).toBe("flat");
  });

  test("nested and flat rea targets are case-insensitive and nested keys win", () => {
    const nested = selectionFromConfig(
      { work: { flow: " ReA ", reaTarget: "nested/target", pentestTarget: "nested/ignored" }, reaTarget: "flat/ignored" },
      root,
    );
    expect(nested.flow).toBe("rea");
    expect(nested.source).toBe("nested");
    expect(nested.target).toBe("nested/target");
    expect(nested.resolvedTarget).toBe(resolve(root, "nested/target"));
    expect(nested.targetSource).toBe("nested");

    const flat = selectionFromConfig({ workFlow: "REA", reaTarget: "flat/target", pentestTarget: "flat/ignored" }, root);
    expect(flat.flow).toBe("rea");
    expect(flat.source).toBe("flat");
    expect(flat.target).toBe("flat/target");
    expect(flat.resolvedTarget).toBe(resolve(root, "flat/target"));
    expect(flat.targetSource).toBe("flat");

    const unknown = selectionFromConfig({ work: { flow: "bogus" }, workFlow: "rea" }, root);
    expect(unknown.flow).toBe("maintain");
  });

  test("rea without a target resolves to the project root", () => {
    const sel = selectionFromConfig({ work: { flow: "rea" } }, root);
    expect(sel.flow).toBe("rea");
    expect(sel.target).toBeUndefined();
    expect(sel.resolvedTarget).toBe(resolve(root));
    expect(sel.targetSource).toBeUndefined();
  });

  test("research-first resolves without a target and rejects scalar work config", () => {
    const nested = selectionFromConfig({ work: { flow: "research-first" } }, root);
    expect(nested.flow).toBe("research-first");
    expect(nested.source).toBe("nested");
    expect(nested.target).toBeUndefined();
    expect(nested.resolvedTarget).toBeUndefined();
    const flat = selectionFromConfig({ workFlow: " RESEARCH-FIRST " }, root);
    expect(flat.flow).toBe("research-first");
    expect(flat.source).toBe("flat");
    expect(() => selectionFromConfig({ work: "research-first" }, root)).toThrow(/Invalid research-first configuration/);
  });

  test("blank rea targets mean no explicit target and resolve to the project root", () => {
    for (const config of [
      { work: { flow: "rea", reaTarget: "" }, reaTarget: "flat/ignored" },
      { workFlow: "rea", reaTarget: "   " },
      { work: { flow: "rea", reaTarget: "\t" } },
      { workFlow: "rea", reaTarget: "\n" },
    ]) {
      const sel = selectionFromConfig(config, root);
      expect(sel.target).toBeUndefined();
      expect(sel.resolvedTarget).toBe(resolve(root));
      expect(sel.targetSource).toBeUndefined();
    }
  });

  test("absent, maintain, and case variants resolve without a target", () => {
    const absent = selectionFromConfig({}, root);
    expect(absent.flow).toBe("maintain");
    expect(absent.source).toBe("default");
    expect(absent.resolvedTarget).toBeUndefined();
    const upper = selectionFromConfig({ work: { flow: "PeNtEsT" } }, root);
    expect(upper.flow).toBe("pentest");
    // No pentestTarget anywhere: the target is the project root itself.
    expect(upper.target).toBeUndefined();
    expect(upper.resolvedTarget).toBe(resolve(root));
  });

  test("readSelection reads a missing config as the default and rejects malformed config", () => {
    const proj = fakeHome();
    const missing = readSelection(proj);
    expect(missing.flow).toBe("maintain");
    expect(missing.source).toBe("default");
    expect(missing.malformed).toBe(false);
    expect(missing.configPath).toBe(workFlowConfigPath(proj));
    const path = workFlowConfigPath(proj);
    mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
    writeFileSync(path, "{not json\n");
    expect(() => readSelection(proj)).toThrow(/Malformed work-flow config/);
    writeFileSync(path, "[1,2]\n");
    expect(() => readSelection(proj)).toThrow(/expected a JSON object/);
    rmSync(proj, { recursive: true, force: true });
  });

  test("readSelection does not treat a non-directory config parent as missing", () => {
    const proj = fakeHome();
    writeFileSync(join(proj, ".goal-loop"), "not a directory");
    expect(() => readSelection(proj)).toThrow(/Could not canonicalize work-flow config/);
    rmSync(proj, { recursive: true, force: true });
  });

  test("describeSelection names the source and the explicit default target", () => {
    const nested = selectionFromConfig({ work: { flow: "pentest" } }, root);
    const text = describeSelection(nested);
    expect(text).toContain(`Project: ${resolve(root)}`);
    expect(text).toContain("Flow: pentest");
    expect(text).toContain("Source: nested (work.flow)");
    expect(text).toContain(`Target: ${resolve(root)} (project root — no pentestTarget set)`);
    const described = describeSelection(selectionFromConfig({ workFlow: "bogus" }, root));
    expect(described).toContain('Stored flow: "bogus" (unknown — reads as maintain)');
    expect(described).toContain("Source: flat alias (workFlow)");
    const warning = describeSelection({ ...selectionFromConfig({}, root), malformed: true, malformedError: "bad JSON" });
    expect(warning).toContain("resolver rejects it instead of selecting maintain");
    expect(warning).toContain("flow writes refuse to overwrite it");
  });

  test("applySelection pentest without a target omits the target and clears flat aliases, preserving unrelated keys", () => {
    const input: Record<string, unknown> = {
      devBranch: "dev",
      workFlow: "maintain",
      pentestTarget: "stale-flat",
      reaTarget: "stale-rea-flat",
      work: { flow: "maintain", pentestTarget: "stale-nested", reaTarget: "stale-rea-nested", otherWork: 1 },
    };
    const before = JSON.stringify(input);
    const next = applySelection(input, { flow: "pentest" });
    expect(JSON.stringify(input)).toBe(before); // input not mutated
    expect(Object.keys(next)).toEqual(["devBranch", "work"]);
    expect(next.work).toEqual({ flow: "pentest", otherWork: 1 });
    expect(next).not.toHaveProperty("pentestTarget");
    expect(next).not.toHaveProperty("reaTarget");
  });

  test("applySelection writes rea and clears stale target aliases", () => {
    const next = applySelection(
      { devBranch: "dev", workFlow: "pentest", pentestTarget: "flat", reaTarget: "stale-rea-flat", work: { flow: "pentest", pentestTarget: "nested", reaTarget: "stale-rea-nested", keep: true } },
      { flow: "rea" },
    );
    expect(next).toEqual({ devBranch: "dev", work: { flow: "rea", keep: true } });
  });

  test("applySelection stores pentest and rea targets and maintain clears every target key", () => {
    const pentest = applySelection(
      { devBranch: "dev", reaTarget: "stale-flat", work: { flow: "rea", reaTarget: "stale-nested" } },
      { flow: "pentest", target: " nested/target " },
    );
    expect(pentest).toEqual({ devBranch: "dev", work: { flow: "pentest", pentestTarget: "nested/target" } });
    const rea = applySelection(
      { devBranch: "dev", pentestTarget: "stale-flat", work: { flow: "pentest", pentestTarget: "stale-nested", keep: true } },
      { flow: "rea", target: " rea/target " },
    );
    expect(rea).toEqual({ devBranch: "dev", work: { flow: "rea", reaTarget: "rea/target", keep: true } });
    const maintain = applySelection(
      { devBranch: "dev", pentestTarget: "flat", reaTarget: "rea-flat", work: { flow: "rea", pentestTarget: "nested", reaTarget: "rea-nested", keep: true } },
      { flow: "maintain" },
    );
    expect(maintain).toEqual({ devBranch: "dev", work: { flow: "maintain", keep: true } });
  });

  test("applySelection writes research-first and clears target aliases", () => {
    const next = applySelection(
      { workFlow: "rea", reaTarget: "flat", work: { flow: "rea", reaTarget: "nested", keep: true } },
      { flow: "research-first" },
    );
    expect(next).toEqual({ work: { flow: "research-first", keep: true } });
    expect(() => applySelection({}, { flow: "research-first", target: "x" })).toThrow(/--target only applies to pentest or rea/);
  });

  test("applySelection with null resets the selection and empties a selection-only config to {}", () => {
    const reset = applySelection(
      { devBranch: "dev", workFlow: "pentest", pentestTarget: "flat", reaTarget: "rea-flat", work: { flow: "rea", pentestTarget: "nested", reaTarget: "rea-nested", keep: 1 } },
      null,
    );
    expect(reset).toEqual({ devBranch: "dev", work: { keep: 1 } });
    expect(applySelection({ workFlow: "rea", reaTarget: "flat", work: { flow: "rea", reaTarget: "nested" } }, null)).toEqual({});
  });

  test("applySelection rejects unknown flows and invalid targets", () => {
    expect(() => applySelection({}, { flow: "bogus" } as never)).toThrow(/unknown work flow/);
    expect(() => applySelection({}, { flow: "maintain", target: "x" })).toThrow(/--target only applies to pentest or rea/);
    expect(() => applySelection({}, { flow: "pentest", target: "  " })).toThrow(/pentest target must be a non-empty path/);
    expect(applySelection({}, { flow: "rea", target: "  " })).toEqual({ work: { flow: "rea" } });
    expect(() => applySelection({}, { flow: "rea", target: 42 } as never)).toThrow(/rea target must be a non-empty path/);
  });

  test("parseMenuChoice accepts the numbered choices, maps empty to the exit default, and rejects the rest", () => {
    expect(parseMenuChoice("1")).toBe("1");
    expect(parseMenuChoice(" 2 ")).toBe("2");
    expect(parseMenuChoice("0")).toBe("0");
    expect(parseMenuChoice("")).toBe("default");
    expect(parseMenuChoice("   ")).toBe("default");
    expect(parseMenuChoice("6")).toBe("6");
    expect(parseMenuChoice(" 6 ")).toBe("6");
    expect(parseMenuChoice("7")).toBe("7");
    expect(parseMenuChoice(" 7 ")).toBe("7");
    expect(parseMenuChoice("8")).toBe("8");
    expect(parseMenuChoice("9")).toBeNull();
    expect(parseMenuChoice("maintain")).toBeNull();
    expect(parseMenuChoice(undefined)).toBeNull();
  });
});

describe("goal-loop flow command and menu", () => {
  const readFlowFile = (proj: string): Record<string, unknown> => JSON.parse(readFileSync(workFlowConfigPath(proj), "utf8")) as Record<string, unknown>;

  async function menuRun(proj: string, lines: string[]) {
    let out = "";
    const queue = [...lines];
    const r = await flow([], {
      cwd: proj,
      stdinIsTTY: true,
      flowReadLine: async () => queue.shift() ?? null,
      flowWrite: (text: string) => {
        out += text;
      },
    });
    return { r, out };
  }

  test("flow set pentest writes exactly the shape the resolver reads, with no target key", async () => {
    const proj = fakeHome();
    const r = await flow(["set", "pentest"], { cwd: proj });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("set work flow to pentest");
    expect(readFileSync(workFlowConfigPath(proj), "utf8")).toBe('{\n  "work": {\n    "flow": "pentest"\n  }\n}\n');
    const sel = readSelection(proj);
    expect(sel.flow).toBe("pentest");
    expect(sel.resolvedTarget).toBe(resolve(proj));
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow reads legacy selection but writes only runtime config", async () => {
    const proj = fakeHome();
    const coordinator = join(proj, ".goal-loop", "coordinator");
    mkdirSync(coordinator, { recursive: true });
    const legacyPath = join(coordinator, "config.json");
    const legacy = '{"devBranch":"dev","workFlow":"pentest"}\n';
    writeFileSync(legacyPath, legacy);
    expect(readSelection(proj).flow).toBe("pentest");
    expect(readSelection(proj).configPath).toBe(legacyPath);

    const result = await flow(["set", "rea"], { cwd: proj });
    expect(result.code).toBe(0);
    expect(readFileSync(legacyPath, "utf8")).toBe(legacy);
    expect(readFlowFile(proj)).toEqual({ work: { flow: "rea" } });
    expect(readSelection(proj).flow).toBe("rea");
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow stores selection at coordinator root from a linked worktree", async () => {
    const main = fakeHome();
    const worktree = join(main, "worktree", "wt-flow");
    const gitDir = join(main, ".git", "worktrees", "flow");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
    writeFileSync(join(gitDir, "commondir"), "../..\n");

    const result = await flow(["set", "pentest"], { cwd: worktree });
    expect(result.code).toBe(0);
    const path = join(main, ".goal-loop", "coordinator", "work-flow.json");
    expect(readFileSync(path, "utf8")).toBe('{\n  "work": {\n    "flow": "pentest"\n  }\n}\n');
    expect(existsSync(join(worktree, ".goal-loop", "coordinator", "work-flow.json"))).toBe(false);
    expect(readSelection(worktree).configPath).toBe(path);
    rmSync(main, { recursive: true, force: true });
  });

  test("flow set research-first writes and shows the selection", async () => {
    const proj = fakeHome();
    const set = await flow(["set", "research-first"], { cwd: proj });
    expect(set.code).toBe(0);
    expect(set.stdout).toContain("set work flow to research-first");
    expect(readFlowFile(proj)).toEqual({ work: { flow: "research-first" } });
    const show = await flow(["show"], { cwd: proj });
    expect(show.code).toBe(0);
    expect(show.stdout).toContain("Flow: research-first");
    expect(show.stdout).toContain("Target: (none — research-first uses the project backlog)");
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow set rea defaults to the project root and flow show and reset handle it", async () => {
    const proj = fakeHome();
    const set = await flow(["set", "rea"], { cwd: proj });
    expect(set.code).toBe(0);
    expect(set.stdout).toContain(`set work flow to rea → ${resolve(proj)}`);
    expect(readFlowFile(proj)).toEqual({ work: { flow: "rea" } });

    const show = await flow(["show"], { cwd: proj });
    expect(show.code).toBe(0);
    expect(show.stdout).toContain("Flow: rea");
    expect(show.stdout).toContain(`Target: ${resolve(proj)} (project root — no reaTarget set)`);
    expect(readSelection(proj).flow).toBe("rea");
    expect(readSelection(proj).resolvedTarget).toBe(resolve(proj));

    const reset = await flow(["reset"], { cwd: proj });
    expect(reset.code).toBe(0);
    expect(readFlowFile(proj)).toEqual({});
    expect(readSelection(proj).flow).toBe("maintain");
    for (const args of [["set", "rea", "--target", "   "], ["set", "rea", "--target="]]) {
      const blank = await flow(args, { cwd: proj });
      expect(blank.code).toBe(0);
      expect(readFlowFile(proj)).toEqual({ work: { flow: "rea" } });
      expect(readSelection(proj).resolvedTarget).toBe(resolve(proj));
    }
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow set pentest accepts in-root relative targets and rejects absolute or escaping targets", async () => {
    const proj = fakeHome();
    const escaping = await flow(["set", "pentest", "--target", "../other"], { cwd: proj });
    expect(escaping.code).toBe(1);
    expect(escaping.stderr).toContain("outside the session project root");
    expect(existsSync(workFlowConfigPath(proj))).toBe(false);

    const valid = await flow(["set", "pentest", "--target", "nested/target"], { cwd: proj });
    expect(valid.code).toBe(0);
    expect(readFlowFile(proj)).toEqual({ work: { flow: "pentest", pentestTarget: "nested/target" } });
    expect(readSelection(proj).resolvedTarget).toBe(resolve(proj, "nested/target"));
    const before = readFileSync(workFlowConfigPath(proj), "utf8");
    for (const target of [join(proj, "elsewhere"), "../other"]) {
      const attempt = await flow(["set", "pentest", `--target=${target}`], { cwd: proj });
      expect(attempt.code).toBe(1);
      expect(attempt.stderr).toMatch(/absolute paths are rejected|outside the session project root/);
      expect(readFileSync(workFlowConfigPath(proj), "utf8")).toBe(before);
    }
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow set rea accepts in-root relative targets and rejects invalid targets", async () => {
    const proj = fakeHome();
    const controlTarget = `safe${String.fromCharCode(27)}[2J`;
    const invalidTargets = [join(proj, "elsewhere"), "../other", "C:\\outside", "C:foo", "nested\\..\\outside", controlTarget, "x".repeat(900)];
    for (const target of invalidTargets) {
      const attempt = await flow(["set", "rea", "--target", target], { cwd: proj });
      expect(attempt.code).toBe(1);
      expect(attempt.stderr).toMatch(/Invalid reaTarget/);
      expect(attempt.stderr).toMatch(/absolute paths are rejected|drive-prefix paths are rejected|outside the session project root|control characters are not allowed|too long for a full-policy REA recap/);
      expect(attempt.stderr).not.toContain(controlTarget);
      expect(existsSync(workFlowConfigPath(proj))).toBe(false);
    }

    const valid = await flow(["set", "rea", "--target", "nested/rea"], { cwd: proj });
    expect(valid.code).toBe(0);
    expect(valid.stdout).toContain(`set work flow to rea → ${resolve(proj, "nested/rea")}`);
    expect(readFlowFile(proj)).toEqual({ work: { flow: "rea", reaTarget: "nested/rea" } });
    expect(readSelection(proj).resolvedTarget).toBe(resolve(proj, "nested/rea"));
    const show = await flow(["show"], { cwd: proj });
    expect(show.stdout).toContain(`Target: ${resolve(proj, "nested/rea")} (from nested work.reaTarget)`);

    const before = readFileSync(workFlowConfigPath(proj), "utf8");
    for (const target of invalidTargets) {
      const attempt = await flow(["set", "rea", `--target=${target}`], { cwd: proj });
      expect(attempt.code).toBe(1);
      expect(readFileSync(workFlowConfigPath(proj), "utf8")).toBe(before);
    }
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow set maintain clears targets and flow reset preserves unrelated keys, emptying to {}", async () => {
    const proj = fakeHome();
    mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
    writeFileSync(workFlowConfigPath(proj), JSON.stringify({ devBranch: "dev", pentestTarget: "flat", reaTarget: "rea-flat", work: { flow: "pentest", pentestTarget: "x", reaTarget: "rea-nested", keep: 1 } }, null, 2) + "\n");
    const maintain = await flow(["set", "maintain"], { cwd: proj });
    expect(maintain.code).toBe(0);
    expect(readFlowFile(proj)).toEqual({ devBranch: "dev", work: { flow: "maintain", keep: 1 } });
    const reset = await flow(["reset"], { cwd: proj });
    expect(reset.code).toBe(0);
    expect(readFlowFile(proj)).toEqual({ devBranch: "dev", work: { keep: 1 } });
    // A config holding only the selection resets to a bare {} file (the file is kept).
    writeFileSync(workFlowConfigPath(proj), '{"workFlow":"rea","reaTarget":"flat","work":{"flow":"rea","pentestTarget":"nested","reaTarget":"nested"}}\n');
    await flow(["reset"], { cwd: proj });
    expect(readFileSync(workFlowConfigPath(proj), "utf8")).toBe("{}\n");
    expect(readSelection(proj).flow).toBe("maintain");
    rmSync(proj, { recursive: true, force: true });
  });

  test("malformed existing JSON refuses every write and is left byte-for-byte alone", async () => {
    const proj = fakeHome();
    mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
    const path = workFlowConfigPath(proj);
    writeFileSync(path, "{broken\n");
    for (const args of [["set", "pentest"], ["set", "maintain"], ["reset"]] as const) {
      const r = await flow([...args], { cwd: proj });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("refusing to overwrite malformed config");
      expect(r.stderr).toContain(path);
      expect(readFileSync(path, "utf8")).toBe("{broken\n");
    }
    const show = await flow(["show"], { cwd: proj });
    expect(show.code).toBe(1);
    expect(show.stdout).toBe("");
    expect(show.stderr).toContain("Malformed work-flow config");
    rmSync(proj, { recursive: true, force: true });
  });

  test("invalid pentest config refuses reads and every write without changing the file", async () => {
    const proj = fakeHome();
    mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
    const path = workFlowConfigPath(proj);
    const invalid = JSON.stringify({ work: { flow: "pentest", pentestTarget: "../other" } }) + "\n";
    writeFileSync(path, invalid);
    const show = await flow(["show"], { cwd: proj });
    expect(show.code).toBe(1);
    expect(show.stderr).toContain("outside the session project root");
    for (const args of [["set", "maintain"], ["set", "pentest"], ["reset"]] as const) {
      const attempt = await flow([...args], { cwd: proj });
      expect(attempt.code).toBe(1);
      expect(attempt.stderr).toContain("refusing to overwrite malformed config");
      expect(readFileSync(path, "utf8")).toBe(invalid);
    }
    rmSync(proj, { recursive: true, force: true });
  });

  test("stored rea control characters are refused on read and write", async () => {
    const proj = fakeHome();
    mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
    const path = workFlowConfigPath(proj);
    const controlTarget = `safe${String.fromCharCode(27)}[2J`;
    const invalid = JSON.stringify({ work: { flow: "rea", reaTarget: controlTarget } }) + "\n";
    writeFileSync(path, invalid);
    const show = await flow(["show"], { cwd: proj });
    expect(show.code).toBe(1);
    expect(show.stderr).toContain("Invalid reaTarget: control characters are not allowed");
    expect(show.stderr).not.toContain(controlTarget);
    const reset = await flow(["reset"], { cwd: proj });
    expect(reset.code).toBe(1);
    expect(reset.stderr).toContain("refusing to overwrite malformed config");
    expect(readFileSync(path, "utf8")).toBe(invalid);
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow refuses symlinked pentest and rea targets and config paths outside the project", async () => {
    const proj = fakeHome();
    const outside = fakeHome();
    try {
      symlinkSync(outside, join(proj, "linked"), "dir");
      for (const flowName of ["pentest", "rea"]) {
        for (const target of ["linked", "linked/missing"]) {
          const attempt = await flow(["set", flowName, "--target", target], { cwd: proj });
          expect(attempt.code).toBe(1);
          expect(attempt.stderr).toContain(`Invalid ${flowName === "rea" ? "rea" : "pentest"}Target`);
          expect(attempt.stderr).toMatch(/outside|canonical/);
          expect(existsSync(workFlowConfigPath(proj))).toBe(false);
        }
      }
      mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
      const outsideConfig = join(outside, "config.json");
      writeFileSync(outsideConfig, "{}");
      symlinkSync(outsideConfig, workFlowConfigPath(proj));
      const show = await flow(["show"], { cwd: proj });
      expect(show.code).toBe(1);
      expect(show.stderr).toMatch(/outside|canonical/);
      const write = await flow(["set", "maintain"], { cwd: proj });
      expect(write.code).toBe(1);
      expect(readFileSync(outsideConfig, "utf8")).toBe("{}");
    } finally {
      rmSync(proj, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("flow show reports flow, source, config path, and resolved target", async () => {
    const proj = fakeHome();
    const missing = await flow(["show"], { cwd: proj });
    expect(missing.code).toBe(0);
    expect(missing.stdout).toContain("Flow: maintain");
    expect(missing.stdout).toContain("Source: default");
    expect(missing.stdout).toContain(workFlowConfigPath(proj));
    mkdirSync(join(proj, ".goal-loop", "coordinator"), { recursive: true });
    writeFileSync(workFlowConfigPath(proj), '{"workFlow":"pentest"}\n');
    const flat = await flow(["show"], { cwd: proj });
    expect(flat.stdout).toContain("Flow: pentest");
    expect(flat.stdout).toContain("Source: flat alias (workFlow)");
    expect(flat.stdout).toContain(`Target: ${resolve(proj)} (project root — no pentestTarget set)`);
    writeFileSync(workFlowConfigPath(proj), '{"workFlow":"rea","reaTarget":"flat/rea"}\n');
    const rea = await flow(["show"], { cwd: proj });
    expect(rea.stdout).toContain("Flow: rea");
    expect(rea.stdout).toContain("Source: flat alias (workFlow)");
    expect(rea.stdout).toContain(`Target: ${resolve(proj, "flat/rea")} (from flat reaTarget)`);
    rmSync(proj, { recursive: true, force: true });
  });

  test("unknown flow names, stray arguments, and maintain targets fail non-zero with usage", async () => {
    const proj = fakeHome();
    const unknown = await flow(["set", "bogus"], { cwd: proj });
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain("unknown work flow 'bogus'");
    expect(unknown.stderr).toContain("expected maintain, pentest, rea, or research-first");
    expect(unknown.stderr).toContain("goal-loop flow set pentest");
    const maintainTarget = await flow(["set", "maintain", "--target", "x"], { cwd: proj });
    expect(maintainTarget.code).toBe(2);
    expect(maintainTarget.stderr).toContain("--target only applies to pentest or rea");
    const unknownCommand = await flow(["bogus"], { cwd: proj });
    expect(unknownCommand.code).toBe(2);
    expect(unknownCommand.stderr).toContain("unknown flow command 'bogus'");
    expect(existsSync(workFlowConfigPath(proj))).toBe(false);
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow --help prints usage, and the top-level help names the flow command", async () => {
    const proj = fakeHome();
    for (const args of [["--help"], ["-h"], ["help"]] as const) {
      const r = await flow([...args], { cwd: proj });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("goal-loop flow set pentest");
      expect(r.stdout).toContain("goal-loop flow set rea [--target <path>]");
      expect(r.stdout).toContain("goal-loop flow reset");
    }
    const top = await runCli(["--help"]);
    expect(top.stdout).toContain("goal-loop flow");
    expect(top.stdout).toContain("<maintain|pentest|rea>");
    rmSync(proj, { recursive: true, force: true });
  });

  test("flow resolves the project at the checkout root when run from a subfolder", async () => {
    const proj = fakeHome();
    mkdirSync(join(proj, ".git"), { recursive: true });
    const sub = join(proj, "src", "deep");
    mkdirSync(sub, { recursive: true });
    const r = await flow(["set", "pentest"], { cwd: sub });
    expect(r.code).toBe(0);
    expect(readSelection(proj).flow).toBe("pentest");
    expect(existsSync(workFlowConfigPath(sub))).toBe(false);
    rmSync(proj, { recursive: true, force: true });
  });

  test("bare goal-loop opens the dashboard without being hijacked by flow dispatch", async () => {
    const home = fakeHome();
    const r = await runCli([], { env: envFor(home), cwd: home });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("GOAL-LOOP CONTROL DECK");
    expect(r.stdout).toContain("Channel: main");
    expect(r.stdout).toContain("Work flow (maintain / pentest / rea / research-first)");
    rmSync(home, { recursive: true, force: true });
  });

  test("non-TTY `flow` prints the selection and usage and exits 0 without hanging", () => {
    const proj = fakeHome();
    const bin = new URL("../../bin/goal-loop.mjs", import.meta.url).pathname;
    const r = spawnSync(process.execPath, [bin, "flow"], { cwd: proj, encoding: "utf8", input: "", timeout: 15000 });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Flow: maintain");
    expect(r.stdout).toContain("goal-loop flow set pentest");
    rmSync(proj, { recursive: true, force: true });
  });

  test("a standalone copy of the CLI (no package beside it) still runs flow show", () => {
    const proj = fakeHome();
    const standalone = join(proj, "goal-loop-standalone.mjs");
    writeFileSync(standalone, readFileSync(new URL("../../bin/goal-loop.mjs", import.meta.url), "utf8"));
    const r = spawnSync(process.execPath, [standalone, "flow", "show"], { cwd: proj, encoding: "utf8", timeout: 15000 });
    expect(r.error).toBeUndefined();
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Flow: maintain");
    rmSync(proj, { recursive: true, force: true });
  });

  test("the menu re-prompts on an invalid choice and exits on 0 without writing", async () => {
    const proj = fakeHome();
    const { r, out } = await menuRun(proj, ["9", "0"]);
    expect(r.code).toBe(0);
    expect(out).toContain('Invalid choice "9"');
    expect(out).toContain("enter a number from 0 to 8");
    expect(out.split("Choose [0]:").length - 1).toBe(2);
    expect(existsSync(workFlowConfigPath(proj))).toBe(false);
    rmSync(proj, { recursive: true, force: true });
  });

  test("the menu sets pentest for this project and re-reads the selection for the next round", async () => {
    const proj = fakeHome();
    const { r, out } = await menuRun(proj, ["2", "4", "0"]);
    expect(r.code).toBe(0);
    expect(out).toContain("set work flow to pentest →");
    // The second menu round already shows the fresh selection, and Show agrees.
    expect(out).toContain(`Current: pentest → ${resolve(proj)}`);
    expect(out).toContain("Flow: pentest");
    expect(readFlowFile(proj)).toEqual({ work: { flow: "pentest" } });
    rmSync(proj, { recursive: true, force: true });
  });

  test("menu option 6 selects rea for this project and re-reads its resolved target", async () => {
    const proj = fakeHome();
    const { r, out } = await menuRun(proj, ["6", "4", "0"]);
    expect(r.code).toBe(0);
    expect(out).toContain("6) REA — this project");
    expect(out).toContain("7) REA — different directory/path");
    expect(out).toContain(`set work flow to rea → ${resolve(proj)}`);
    expect(out).toContain(`Current: rea → ${resolve(proj)}`);
    expect(out).toContain(`Target: ${resolve(proj)} (project root — no reaTarget set)`);
    expect(readFlowFile(proj)).toEqual({ work: { flow: "rea" } });
    rmSync(proj, { recursive: true, force: true });
  });

  test("menu option 7 stores a rea target and shows it in the current selection", async () => {
    const proj = fakeHome();
    const { r, out } = await menuRun(proj, ["7", "nested/rea", "4", "0"]);
    expect(r.code).toBe(0);
    expect(out).toContain("REA target path (relative to the project root");
    expect(out).toContain(`set work flow to rea → ${resolve(proj, "nested/rea")}`);
    expect(out).toContain(`Current: rea → ${resolve(proj, "nested/rea")}`);
    expect(out).toContain(`Target: ${resolve(proj, "nested/rea")} (from nested work.reaTarget)`);
    expect(readFlowFile(proj)).toEqual({ work: { flow: "rea", reaTarget: "nested/rea" } });
    rmSync(proj, { recursive: true, force: true });
  });

  test("menu option 3 cancels on empty path input and stores a typed relative target", async () => {
    const proj = fakeHome();
    const { out } = await menuRun(proj, ["3", "", "3", "nested/target", "0"]);
    expect(out).toContain("Cancelled — no change.");
    expect(readFlowFile(proj)).toEqual({ work: { flow: "pentest", pentestTarget: "nested/target" } });
    expect(readSelection(proj).resolvedTarget).toBe(resolve(proj, "nested/target"));
    rmSync(proj, { recursive: true, force: true });
  });

  test("empty Enter in the menu keeps the current pentest selection and writes nothing", async () => {
    const proj = fakeHome();
    await flow(["set", "pentest", "--target", "nested/target"], { cwd: proj });
    const before = readFileSync(workFlowConfigPath(proj), "utf8");
    const { r, out } = await menuRun(proj, [""]);
    expect(r.code).toBe(0);
    expect(out).toContain("Keeping the current selection");
    expect(readFileSync(workFlowConfigPath(proj), "utf8")).toBe(before);
    rmSync(proj, { recursive: true, force: true });
  });

  test("menu EOF exits cleanly without writing a config", async () => {
    const proj = fakeHome();
    const { r, out } = await menuRun(proj, []);
    expect(r.code).toBe(0);
    expect(out).toContain("Choose [0]:");
    expect(existsSync(workFlowConfigPath(proj))).toBe(false);
    rmSync(proj, { recursive: true, force: true });
  });

  test("README documents the work flows and the flow CLI as the user guide", () => {
    const root = join(import.meta.dir, "..", "..");
    const readme = readFileSync(join(root, "README.md"), "utf8");
    expect(readme).toContain("## Work flows");
    expect(readme).toContain("goal-loop flow set pentest");
    expect(readme).toContain("goal-loop flow set pentest --target nested/x");
    expect(readme).toContain("Choose [0]:");
    expect(readme).toContain("6) REA — this project (read-only static analysis)");
    expect(readme).toContain("7) REA — different directory/path…");
    expect(readme).toContain("options 3 and 7 ask for a target path");
    expect(readme).toContain("pentestTarget");
    expect(readme).toContain("absolute or escaping targets are rejected");
    expect(readme).toContain("Malformed config and invalid pentest/REA selections fail closed");
    expect(readme).not.toContain("an absolute path is used as-is");
    expect(readme).not.toContain("unknown, or malformed selection all read as the maintain flow");
    expect(readme).toContain("only pentest projects you are authorized to test");
  });
});
