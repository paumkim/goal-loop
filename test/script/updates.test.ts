/**
 * Tests for the update system in bin/goal-loop.mjs: channel resolution from GitHub,
 * preferences stored in plugins[].options.update, and the surgical rewrite of the plugin pin.
 * Every network call is stubbed through `opts.fetch`; no test touches github.com or the real HOME.
 */
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readUpdatePrefs,
  writeUpdatePrefs,
  resolveLatestRef,
  compareSemver,
  update,
  setChannel,
  setUpdates,
  status,
  runCli,
  install,
  uninstall,
} from "../../bin/goal-loop.mjs";

function fakeHome(): { home: string; xdg: string; dir: string; file: string } {
  const home = mkdtempSync(join(tmpdir(), "goal-loop-update-test-"));
  const xdg = join(home, "xdg");
  const dir = join(xdg, "opencode");
  mkdirSync(dir, { recursive: true });
  return { home, xdg, dir, file: join(dir, "opencode.jsonc") };
}

function envFor(home: string, xdg: string): NodeJS.ProcessEnv {
  return { HOME: home, XDG_CONFIG_HOME: xdg, PATH: process.env.PATH ?? "" };
}

function fixture(f: ReturnType<typeof fakeHome>, spec = "github:paumkim/goal-loop#v1.2.0", options?: Record<string, unknown>): void {
  const entry = options === undefined ? JSON.stringify(spec) : JSON.stringify({ package: spec, options });
  writeFileSync(f.file, `{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "test/model",\n  "plugins": [\n    ${entry}\n  ]\n}\n`);
}

function writeGitHead(checkout: string, head: string): void {
  mkdirSync(join(checkout, ".git"), { recursive: true });
  writeFileSync(join(checkout, ".git", "HEAD"), head);
}

/** A project-scoped checkout (cwd config) holding the plugin entry; the global home stays empty. */
function projectFixture(spec = "github:paumkim/goal-loop#v1.2.0", options?: Record<string, unknown>): { project: string; file: string } {
  const project = mkdtempSync(join(tmpdir(), "goal-loop-project-test-"));
  const file = join(project, "opencode.json");
  const entry = options === undefined ? JSON.stringify(spec) : JSON.stringify({ package: spec, options });
  writeFileSync(file, `{\n  "model": "test/model",\n  "plugins": [\n    ${entry}\n  ]\n}\n`);
  return { project, file };
}

/** Route by URL fragment; unknown URLs fail loudly so a typo in the implementation cannot pass. */
function stubFetch(routes: Record<string, unknown>) {
  return async (url: string) => {
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`unexpected URL: ${url}`);
    const value = routes[key];
    if (value instanceof Error) throw value;
    return { ok: true, status: 200, json: async () => value };
  };
}

const releaseRoutes = (tag = "v2.0.0") => ({
  "/tags": [{ name: tag }, { name: "v1.0.0" }, { name: "rescue/dev-0f2d75d" }],
  "/releases/latest": { tag_name: tag, html_url: "https://github.com/paumkim/goal-loop/releases/tag/v2.0.0" },
});
const devRoutes = (sha = "abcdef1234567890abcdef1234567890abcdef12") => ({ "/commits/dev": { sha } });

describe("update preferences (plugins[].options.update)", () => {
  test("defaults to main + auto with no options", () => {
    const f = fakeHome();
    try {
      fixture(f);
      expect(readUpdatePrefs([], { env: envFor(f.home, f.xdg), cwd: f.home })).toEqual({ channel: "main", mode: "auto" });
      expect(existsSync(join(f.dir, "goal-loop.json"))).toBe(false); // no sidecar file
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("writes and reads channel/mode; invalid values fall back to defaults", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f);
      writeUpdatePrefs([], opts, { channel: "dev", mode: "off" });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "dev", mode: "off" });
      const text = readFileSync(f.file, "utf8");
      expect(text).toContain('"update":');
      expect(text).toContain('"channel":"dev"');
      expect(text).toContain('"mode":"off"');
      expect(existsSync(join(f.dir, "goal-loop.json"))).toBe(false);
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "experimental", mode: "sometimes" } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "auto" });
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("unrelated options and config keys survive a preference write", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { maxLoops: 7, evaluator: { mode: "independent" } });
      writeUpdatePrefs([], opts, { channel: "dev", mode: "auto" });
      const text = readFileSync(f.file, "utf8");
      expect(text).toContain('"maxLoops":7');
      expect(text).toContain('"evaluator":{"mode":"independent"}');
      expect(text).toContain('"model": "test/model"');
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("writeUpdatePrefs rejects an invalid channel/mode and leaves the config unchanged", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f);
      const before = readFileSync(f.file, "utf8");
      expect(() => writeUpdatePrefs([], opts, { channel: "beta", mode: "auto" } as never)).toThrow(/channel.*beta/);
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(() => writeUpdatePrefs([], opts, { channel: "main", mode: "maybe" } as never)).toThrow(/mode.*maybe/);
      expect(readFileSync(f.file, "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });
});

describe("invalid stored update preferences trace instead of folding silently", () => {
  test("present-but-invalid channel/mode fall back with one trace each; absent and blank stay silent", () => {
    const f = fakeHome();
    const notes: string[] = [];
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, onInvalid: (m: string) => notes.push(m) };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "experimental", mode: "sometimes" } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "auto" });
      expect(notes).toEqual([
        'goal-loop: invalid update channel: "experimental" (expected one of: main, dev); using "main"',
        'goal-loop: invalid update mode: "sometimes" (expected one of: auto, off); using "auto"',
      ]);
      notes.length = 0;
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "  ", mode: 42 } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "auto" });
      expect(notes).toEqual(['goal-loop: invalid update mode: 42 (expected one of: auto, off); using "auto"']);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("a non-object update section traces its shape and defaults", () => {
    const f = fakeHome();
    const notes: string[] = [];
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, onInvalid: (m: string) => notes.push(m) };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: "auto" });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "auto" });
      expect(notes).toEqual(["goal-loop: invalid update preferences: expected an object; using defaults"]);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("a throwing onInvalid sink never breaks the read", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, onInvalid: () => { throw new Error("sink broke"); } };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "experimental" } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "auto" });
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("padded valid values win trimmed, matching the plugin reader (and beat the pin-derived channel)", () => {
    const f = fakeHome();
    const notes: string[] = [];
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, onInvalid: (m: string) => notes.push(m) };
    try {
      fixture(f, "github:paumkim/goal-loop#dev", { update: { channel: " main " } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "auto" });
      expect(notes).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("runCli surfaces the trace on stderr once, ahead of the command result", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "experimental", mode: "sometimes" } });
      const r = await runCli(["status"], opts);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("channel:  main");
      expect(r.stdout).toContain("updates:  auto");
      expect(r.stdout).toContain("ref:      v1.2.0");
      expect(r.stderr).toContain('goal-loop: invalid update channel: "experimental"');
      expect(r.stderr).toContain('goal-loop: invalid update mode: "sometimes"');
      expect(r.stderr.split("invalid update channel").length - 1).toBe(1); // deduped across the internal reads
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("runCli keeps the trace when the command fails after reading prefs", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "experimental", mode: "sometimes" } });
      chmodSync(f.dir, 0o500); // the prefs write's backup fails after both prefs reads traced
      const r = await runCli(["updates", "off"], opts);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('goal-loop: invalid update channel: "experimental"');
      expect(r.stderr).toContain('goal-loop: invalid update mode: "sometimes"');
      expect(r.stderr.split("invalid update channel").length - 1).toBe(1); // still deduped on the error path
      expect(r.stderr).toContain("goal-loop: EACCES");
      expect(r.stderr.indexOf("invalid update channel")).toBeLessThan(r.stderr.indexOf("goal-loop: EACCES"));
    } finally {
      chmodSync(f.dir, 0o700);
      rmSync(f.home, { recursive: true, force: true });
    }
  });

  test("supplied opts.prefs trace through the same sink", () => {
    const notes: string[] = [];
    const prefs = readUpdatePrefs([], { prefs: { channel: "beta", mode: "auto" } as never, onInvalid: (m: string) => notes.push(m) });
    expect(prefs).toEqual({ channel: "main", mode: "auto" });
    expect(notes).toEqual(['goal-loop: invalid update channel: "beta" (expected one of: main, dev); using "main"']);
  });
});

describe("channel ref resolution", () => {
  test("main uses the newest semver tag and normalizes the v prefix", async () => {
    const r = await resolveLatestRef("main", { fetch: stubFetch(releaseRoutes("1.3.0")) } as never);
    expect(r).toMatchObject({ channel: "main", ref: "v1.3.0", label: "v1.3.0" });
    expect(r.spec).toBe("github:paumkim/goal-loop#v1.3.0");
  });

  test("main picks the newest semver tag, not merely the newest GitHub Release", async () => {
    const r = await resolveLatestRef("main", {
      fetch: stubFetch({ "/tags": [{ name: "v1.2.0" }, { name: "v1.10.0" }, { name: "v1.9.9" }], "/releases/latest": { tag_name: "v1.2.0" } }),
    } as never);
    expect(r.ref).toBe("v1.10.0");
    expect(r.source).toBe("latest tag");
  });

  test("main falls back to package.json on the raw main branch when no tags or release exist", async () => {
    const r = await resolveLatestRef("main", { fetch: stubFetch({ "/tags": new Error("HTTP 404"), "/releases/latest": new Error("HTTP 404"), "/main/package.json": { version: "1.4.2" } }) } as never);
    expect(r.ref).toBe("v1.4.2");
    expect(r.source).toBe("main manifest");
  });

  test("dev pins the latest commit SHA, not a floating branch name", async () => {
    const r = await resolveLatestRef("dev", { fetch: stubFetch(devRoutes("1234567890abcdef1234567890abcdef12345678")) } as never);
    expect(r.channel).toBe("dev");
    expect(r.ref).toBe("1234567890abcdef1234567890abcdef12345678");
    expect(r.label).toBe("1234567");
    expect(r.spec).toBe("github:paumkim/goal-loop#1234567890abcdef1234567890abcdef12345678");
  });

  test("main skips prerelease tags: the stable channel never pins an rc", async () => {
    const r = await resolveLatestRef("main", {
      fetch: stubFetch({ "/tags": [{ name: "v1.9.0" }, { name: "v2.0.0-rc.1" }, { name: "v2.0.0-rc.10" }], "/releases/latest": { tag_name: "v1.9.0" } }),
    } as never);
    expect(r.ref).toBe("v1.9.0");
    expect(r.source).toBe("latest tag");
  });

  test("main falls back when every tag is a prerelease", async () => {
    const r = await resolveLatestRef("main", {
      fetch: stubFetch({ "/tags": [{ name: "v2.0.0-rc.1" }], "/releases/latest": { tag_name: "v1.9.0" } }),
    } as never);
    expect(r.ref).toBe("v1.9.0");
    expect(r.source).toBe("latest release");
  });

  test("an unusable GitHub response fails closed with a clear error", async () => {
    await expect(resolveLatestRef("dev", { fetch: stubFetch({ "/commits/dev": { sha: "not-a-sha" } }) } as never)).rejects.toThrow("no usable sha");
  });

  test("an unknown channel fails before any fetch, naming the channel", async () => {
    let calls = 0;
    const fetchStub = async () => { calls++; throw new Error("fetch must not be called"); };
    await expect(resolveLatestRef("beta" as never, { fetch: fetchStub } as never)).rejects.toThrow("beta");
    expect(calls).toBe(0);
  });
});

describe("semver tag ordering", () => {
  test("stable outranks a prerelease of the same core", () => {
    expect(compareSemver("v2.0.0", "v2.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareSemver("v2.0.0-rc.1", "v2.0.0")).toBeLessThan(0);
  });

  test("numeric prerelease identifiers compare as numbers, not strings", () => {
    expect(compareSemver("v2.0.0-rc.2", "v2.0.0-rc.10")).toBeLessThan(0);
    expect(compareSemver("v2.0.0-rc.10", "v2.0.0-rc.9")).toBeGreaterThan(0);
  });

  test("numeric identifiers rank below alphanumeric ones", () => {
    expect(compareSemver("v1.0.0-1", "v1.0.0-alpha")).toBeLessThan(0);
    expect(compareSemver("v1.0.0-alpha", "v1.0.0-1")).toBeGreaterThan(0);
  });

  test("a longer prerelease ranks above its prefix", () => {
    expect(compareSemver("v1.0.0-alpha", "v1.0.0-alpha.1")).toBeLessThan(0);
  });

  test("the semver.org precedence chain sorts in order", () => {
    const chain = [
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
    ];
    expect([...chain].reverse().sort(compareSemver)).toEqual(chain);
  });

  test("equal versions compare equal, ignoring the v prefix and build metadata", () => {
    expect(compareSemver("v1.2.3", "1.2.3")).toBe(0);
    expect(compareSemver("1.2.3+build.5", "v1.2.3+build.9")).toBe(0);
    expect(compareSemver("v1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
    expect(compareSemver("v1.10.0", "v1.9.9")).toBeGreaterThan(0);
  });

  test("numeric identifiers beyond 2^53 keep their exact order", () => {
    // Number() reads both of these as 9007199254740992, which made distinct tags compare equal.
    expect(compareSemver("v1.0.0-9007199254740993", "v1.0.0-9007199254740992")).toBeGreaterThan(0);
    expect(compareSemver("v1.0.0-rc.9007199254740992", "v1.0.0-rc.9007199254740993")).toBeLessThan(0);
    expect(compareSemver("v1.0.0-10000000000000000001", "v1.0.0-10000000000000000000")).toBeGreaterThan(0);
    expect(compareSemver("v9007199254740993.0.0", "v9007199254740992.0.0")).toBeGreaterThan(0);
    expect(compareSemver("v1.99999999999999999999.0", "v1.99999999999999999998.0")).toBeGreaterThan(0);
  });
});

describe("update", () => {
  test("--check reports an available update without touching the config", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f);
      const before = readFileSync(f.file, "utf8");
      const r = await update(["--check"], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("update available: v1.2.0 → v2.0.0");
      expect(r.stdout).not.toContain("Upgrade complete"); // a probe never claims an upgrade happened
      expect(readFileSync(f.file, "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("--dry-run previews the pin rewrite and writes nothing", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f);
      const before = readFileSync(f.file, "utf8");
      const r = await update(["--dry-run"], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`dry-run: would update ${f.file} from v1.2.0 to v2.0.0 (channel main)`);
      expect(r.stdout).not.toContain("Upgrade complete");
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak"))).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("the applied update prints the upgrade report: method, from > to, complete, done", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f);
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Upgrade\n");
      expect(r.stdout).toContain("~ Using method: github\n");
      expect(r.stdout).toContain("~ From v1.2.0 > v2.0.0\n");
      expect(r.stdout).toContain("~ Upgrading...\n");
      expect(r.stdout).toContain("~ Upgrade complete\n");
      expect(r.stdout).toContain("Done\n");
      expect(r.stdout).toContain("restart opencode");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("applies the update: rewrites only the pin, keeps options and unrelated keys, backs up the file", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "main", mode: "auto" }, maxLoops: 7 });
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      const text = readFileSync(f.file, "utf8");
      expect(text).toContain('"package":"github:paumkim/goal-loop#v2.0.0"');
      expect(text).toContain('"maxLoops":7');
      expect(text).toContain('"channel":"main"');
      expect(text).toContain('"model": "test/model"');
      expect(r.stdout).toContain("restart opencode");
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak")).length).toBe(1);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("keeps the entry's comments and layout: an applied update changes only the pin", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      writeFileSync(f.file, `{\n  "plugins": [\n    {\n      // keep the pin note\n      "package": "github:paumkim/goal-loop#v1.2.0", // and this one\n      "options": { "update": { "channel": "main", "mode": "auto" } }\n    }\n  ]\n}\n`);
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      const text = readFileSync(f.file, "utf8");
      expect(text).toContain("// keep the pin note");
      expect(text).toContain('"package": "github:paumkim/goal-loop#v2.0.0", // and this one');
      expect(text).toContain('"options": { "update": { "channel": "main", "mode": "auto" } }');
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("a string plugin entry stays a string with only the pin changed", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f);
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      const text = readFileSync(f.file, "utf8");
      expect(text).toContain('"github:paumkim/goal-loop#v2.0.0"');
      expect(text).not.toContain('"options"');
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("an already-current pin is a no-op", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes("1.2.0")) };
    try {
      fixture(f);
      const before = readFileSync(f.file, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("up to date");
      expect(r.stdout).not.toContain("Upgrade complete"); // nothing was upgraded
      expect(readFileSync(f.file, "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("a network failure is reported and never rewrites the config", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch({ "/tags": new Error("offline"), "/releases/latest": new Error("offline"), "/main/package.json": new Error("offline") }) };
    try {
      fixture(f);
      const before = readFileSync(f.file, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("update check failed");
      expect(readFileSync(f.file, "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("plugin not installed fails with an instruction instead of creating a duplicate entry", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      writeFileSync(f.file, '{"model":"test/model"}\n');
      const r = await update([], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("goal-loop install");
      expect(readFileSync(f.file, "utf8")).toBe('{"model":"test/model"}\n');
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("with no scope passed, a project-only install is found and updated in place", async () => {
    const f = fakeHome();
    const p = projectFixture();
    const opts = { env: envFor(f.home, f.xdg), cwd: p.project, fetch: stubFetch(releaseRoutes()) };
    try {
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("restart opencode");
      expect(readFileSync(p.file, "utf8")).toContain("github:paumkim/goal-loop#v2.0.0");
      expect(existsSync(f.file)).toBe(false); // the empty global config is never created or touched
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(p.project, { recursive: true, force: true }); }
  });

  test("an explicit --global never falls back to a project install", async () => {
    const f = fakeHome();
    const p = projectFixture();
    const opts = { env: envFor(f.home, f.xdg), cwd: p.project, fetch: stubFetch(releaseRoutes()) };
    try {
      const r = await update(["--global", "--check"], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain(`goal-loop: plugin is not installed in ${f.file}`);
      expect(readFileSync(p.file, "utf8")).toContain("#v1.2.0");
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(p.project, { recursive: true, force: true }); }
  });

  test("update prefs nested in the project entry (mode off) are honored on the fallback path", async () => {
    const f = fakeHome();
    const p = projectFixture("github:paumkim/goal-loop#v1.2.0", { update: { channel: "main", mode: "off" } });
    const opts = { env: envFor(f.home, f.xdg), cwd: p.project, fetch: stubFetch(releaseRoutes()) };
    try {
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("update mode is off");
      expect(readFileSync(p.file, "utf8")).toContain("#v1.2.0");
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(p.project, { recursive: true, force: true }); }
  });

  test("a local checkout is never repinned by update", async () => {
    const f = fakeHome();
    const local = join(f.home, "goal-loop");
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: async () => { throw new Error("fetch must not be called"); } };
    try {
      fixture(f, local);
      const before = readFileSync(f.file, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("local checkout");
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak"))).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });
});

describe("channel and update mode", () => {
  test("a manually pinned dev/SHA ref reports its channel without an explicit update option", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#dev");
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "dev", mode: "auto" });
      fixture(f, "github:paumkim/goal-loop#abcdef1234567890abcdef1234567890abcdef12");
      expect(readUpdatePrefs([], opts).channel).toBe("dev");
      // An explicit option still wins over the ref-derived channel.
      fixture(f, "github:paumkim/goal-loop#dev", { update: { channel: "main", mode: "off" } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "main", mode: "off" });
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("an invalid stored channel does not block the pin-derived channel", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#dev", { update: { channel: "experimental" } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "dev", mode: "auto" });
      fixture(f, "github:paumkim/goal-loop#dev", { update: { channel: 42 } });
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "dev", mode: "auto" });
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("switching to dev writes the option and pins the dev SHA in one atomic write", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(devRoutes()) };
    try {
      fixture(f);
      const r = await setChannel(["dev"], opts as never);
      expect(r.code).toBe(0);
      const text = readFileSync(f.file, "utf8");
      expect(text).toContain("github:paumkim/goal-loop#abcdef1234567890abcdef1234567890abcdef12");
      expect(readUpdatePrefs([], opts)).toEqual({ channel: "dev", mode: "auto" });
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak")).length).toBe(1);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("switching back to main pins the stable tag again", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes("2.1.0")) };
    try {
      fixture(f, "github:paumkim/goal-loop#dev", { update: { channel: "dev", mode: "auto" } });
      const r = await setChannel(["main"], opts as never);
      expect(r.code).toBe(0);
      expect(readFileSync(f.file, "utf8")).toContain("github:paumkim/goal-loop#v2.1.0");
      expect(readUpdatePrefs([], opts).channel).toBe("main");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("a network failure during a channel switch is reported and leaves the config untouched", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch({ "/commits/dev": new Error("offline"), "/tags": new Error("offline"), "/releases/latest": new Error("offline"), "/main/package.json": new Error("offline") }) };
    try {
      fixture(f);
      const before = readFileSync(f.file, "utf8");
      const r = await setChannel(["dev"], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("channel switch failed");
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak"))).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("off disables checks entirely; auto re-enables them", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f);
      expect(setUpdates(["off"], opts).code).toBe(0);
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("update mode is off");
      expect(readFileSync(f.file, "utf8")).toContain("#v1.2.0");
      expect(setUpdates(["auto"], opts).code).toBe(0);
      expect((await update(["--check"], opts as never)).stdout).toContain("update available");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("invalid channel/update-mode values are rejected with code 2", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      expect((await setChannel(["beta"], opts as never)).code).toBe(2);
      expect(setUpdates(["maybe"], opts).code).toBe(2);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("a channel switch leaves a local checkout object unchanged", async () => {
    const f = fakeHome();
    const local = join(f.home, "goal-loop");
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: async () => { throw new Error("fetch must not be called"); } };
    try {
      fixture(f, local, { update: { channel: "main", mode: "auto" } });
      const before = readFileSync(f.file, "utf8");
      const r = await setChannel(["dev"], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("local checkout");
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak"))).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });
});

describe("dry-run predicts the real run", () => {
  test("updates --dry-run refuses when the plugin is not installed, exactly like the write", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      const dry = await runCli(["updates", "off", "--dry-run"], opts as never);
      const real = await runCli(["updates", "off"], opts as never);
      expect(real.code).toBe(1);
      expect(dry.code).toBe(real.code);
      expect(dry.stderr).toBe(real.stderr);
      expect(dry.stdout).toBe("");
      expect(existsSync(f.file)).toBe(false);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("updates --dry-run names the file and writes nothing when the plugin is installed", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "main", mode: "auto" } });
      const before = readFileSync(f.file, "utf8");
      const r = setUpdates(["off", "--dry-run"], opts);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("dry-run: would set update mode to 'off'");
      expect(r.stdout).toContain(f.file);
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak")).length).toBe(0);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("channel --dry-run previews the pin write even when update mode is off", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(devRoutes()) };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "main", mode: "off" } });
      const before = readFileSync(f.file, "utf8");
      const r = await setChannel(["dev", "--dry-run"], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("dry-run: would update");
      expect(r.stdout).toContain("abcdef1"); // the dev SHA's short label
      expect(readFileSync(f.file, "utf8")).toBe(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak")).length).toBe(0);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("channel --dry-run refuses when the plugin is not installed and never fetches", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: async () => { throw new Error("fetch must not be called"); } };
    try {
      const r = await setChannel(["dev", "--dry-run"], opts as never);
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("plugin is not installed");
      expect(existsSync(f.file)).toBe(false);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("channel --check stays a probe: with update mode off it checks nothing and writes nothing", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(devRoutes()) };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "main", mode: "off" } });
      const before = readFileSync(f.file, "utf8");
      const r = await setChannel(["dev", "--check"], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("update mode is off");
      expect(readFileSync(f.file, "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });
});

describe("status and runCli", () => {
  test("status reports installed ref, channel and update mode", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#dev", { update: { channel: "dev", mode: "off" } });
      const r = status([], opts);
      expect(r.stdout).toContain("installed: yes (github:paumkim/goal-loop#dev)");
      expect(r.stdout).toContain("ref:      dev");
      expect(r.stdout).toContain("channel:  dev");
      expect(r.stdout).toContain("updates:  off");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("local checkout status uses its main or dev git branch", () => {
    for (const branch of ["main", "dev"]) {
      const f = fakeHome();
      try {
        const local = join(f.home, "goal-loop");
        writeGitHead(local, `ref: refs/heads/${branch}\n`);
        fixture(f, local);
        const r = status([], { env: envFor(f.home, f.xdg), cwd: f.home });
        expect(r.code).toBe(0);
        expect(r.stdout).toContain(`channel:  ${branch}`);
      } finally { rmSync(f.home, { recursive: true, force: true }); }
    }
  });

  test("local checkout status reads a linked worktree gitdir file", () => {
    const f = fakeHome();
    try {
      const local = join(f.home, "goal-loop");
      const gitDir = join(f.home, "actual-git");
      mkdirSync(gitDir, { recursive: true });
      mkdirSync(local, { recursive: true });
      writeFileSync(join(gitDir, "HEAD"), "ref: refs/heads/dev\n");
      writeFileSync(join(local, ".git"), `gitdir: ${gitDir}\n`);
      fixture(f, local);
      const r = status([], { env: envFor(f.home, f.xdg), cwd: f.home });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("channel:  dev");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("an explicit local update channel wins over the git branch", () => {
    const f = fakeHome();
    try {
      const local = join(f.home, "goal-loop");
      writeGitHead(local, "ref: refs/heads/main\n");
      fixture(f, local, { update: { channel: "dev", mode: "off" } });
      const r = status([], { env: envFor(f.home, f.xdg), cwd: f.home });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("channel:  dev");
      expect(r.stdout).toContain("updates:  off");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("runCli dispatches update with --check and rejects --check for status", async () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: stubFetch(releaseRoutes()) };
    try {
      fixture(f);
      const r = await runCli(["update", "--check"], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("update available");
      expect((await runCli(["status", "--check"], opts as never)).code).toBe(2);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });
});

describe("install/uninstall with an updated pin", () => {
  test("install does not stack a second entry when the config carries a newer pin", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#v9.9.9");
      const r = install([], opts);
      expect(r.code).toBe(0);
      expect(r.stdout.toLowerCase()).toContain("already installed");
      expect((readFileSync(f.file, "utf8").match(/github:paumkim\/goal-loop/g) ?? []).length).toBe(1);
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });

  test("uninstall removes a dev-channel SHA pin and its options", () => {
    const f = fakeHome();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home };
    try {
      fixture(f, "github:paumkim/goal-loop#abcdef1234567890abcdef1234567890abcdef12", { update: { channel: "dev", mode: "auto" } });
      const r = uninstall([], opts);
      expect(r.code).toBe(0);
      expect(readFileSync(f.file, "utf8")).not.toContain("goal-loop");
    } finally { rmSync(f.home, { recursive: true, force: true }); }
  });
});

describe("installed CLI refresh (the standalone ~/.local/bin copy)", () => {
  // ESM on purpose (the side-effect import): a CommonJS-shaped fake passes node's loader
  // under temp names the real ESM CLI cannot run from, which once hid a real smoke-run bug.
  const fakeCliScript = (version: string, garbage = false) =>
    garbage
      ? `#!/usr/bin/env node\nimport "node:fs";\n// goal-loop — install/uninstall the goal-loop plugin (test copy)\nconsole.log("not a version line");\n`
      : `#!/usr/bin/env node\nimport "node:fs";\n// goal-loop — install/uninstall the goal-loop plugin (test copy)\nif (process.argv.includes("--version")) console.log("goal-loop ${version}");\n`;

  function standaloneFixture() {
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-cli-bin-"));
    const cli = join(dir, "goal-loop");
    writeFileSync(cli, fakeCliScript("1.0.0"));
    chmodSync(cli, 0o755);
    return { dir, cli };
  }

  /** The raw CLI file at the channel ref (text), plus JSON API routes for ref resolution. */
  function cliFetch(candidate: string, extraRoutes: Record<string, unknown>) {
    return async (url: string) => {
      if (url.includes("/bin/goal-loop.mjs")) {
        return { ok: true, status: 200, text: async () => candidate, headers: { get: () => null } };
      }
      const key = Object.keys(extraRoutes).find((k) => url.includes(k));
      if (!key) throw new Error(`unexpected URL: ${url}`);
      const value = extraRoutes[key];
      if (value instanceof Error) throw value;
      return { ok: true, status: 200, json: async () => value, headers: { get: () => null } };
    };
  }

  const backupsIn = (dir: string) => readdirSync(dir).filter((n) => n.startsWith("goal-loop.") && n.endsWith(".bak"));

  test("an applied update also refreshes a stale standalone CLI and backs up the old bytes", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const candidate = fakeCliScript("2.0.0");
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: cliFetch(candidate, releaseRoutes()), selfPath: bin.cli };
    try {
      fixture(f);
      const before = readFileSync(bin.cli, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Upgrade complete");
      expect(r.stdout).toContain("cli: refreshed");
      expect(readFileSync(f.file, "utf8")).toContain("github:paumkim/goal-loop#v2.0.0");
      expect(readFileSync(bin.cli, "utf8")).toBe(candidate);
      expect(statSync(bin.cli).mode & 0o777).toBe(0o755);
      const baks = backupsIn(bin.dir);
      expect(baks.length).toBe(1);
      expect(readFileSync(join(bin.dir, baks[0] ?? ""), "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("an already-current pin still refreshes a stale CLI", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const candidate = fakeCliScript("2.0.0");
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: cliFetch(candidate, releaseRoutes("2.0.0")), selfPath: bin.cli };
    try {
      fixture(f, "github:paumkim/goal-loop#v2.0.0");
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("up to date");
      expect(r.stdout).toContain("cli: refreshed");
      expect(readFileSync(bin.cli, "utf8")).toBe(candidate);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("update mode off fetches nothing and writes neither pin nor CLI", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    let calls = 0;
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, selfPath: bin.cli, fetch: async () => { calls++; throw new Error("fetch must not be called"); } };
    try {
      fixture(f, "github:paumkim/goal-loop#v1.2.0", { update: { channel: "main", mode: "off" } });
      const before = readFileSync(bin.cli, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("update mode is off");
      expect(calls).toBe(0);
      expect(readFileSync(bin.cli, "utf8")).toBe(before);
      expect(backupsIn(bin.dir)).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("--check reports CLI availability without writing; --dry-run previews without writing", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const candidate = fakeCliScript("2.0.0");
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: cliFetch(candidate, releaseRoutes()), selfPath: bin.cli };
    try {
      fixture(f);
      const beforeCli = readFileSync(bin.cli, "utf8");
      const beforeConfig = readFileSync(f.file, "utf8");
      const checked = await update(["--check"], opts as never);
      expect(checked.code).toBe(0);
      expect(checked.stdout).toContain("update available: v1.2.0 → v2.0.0");
      expect(checked.stdout).toContain("cli: update available");
      const dry = await update(["--dry-run"], opts as never);
      expect(dry.code).toBe(0);
      expect(dry.stdout).toContain("cli: would refresh");
      expect(readFileSync(bin.cli, "utf8")).toBe(beforeCli);
      expect(readFileSync(f.file, "utf8")).toBe(beforeConfig);
      expect(backupsIn(bin.dir)).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("a candidate that fails its smoke run keeps the installed CLI (pin still applies)", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: cliFetch(fakeCliScript("2.0.0", true), releaseRoutes()), selfPath: bin.cli };
    try {
      fixture(f);
      const before = readFileSync(bin.cli, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Upgrade complete");
      expect(r.stdout).toContain("cli: not refreshed");
      expect(r.stdout).toContain("smoke run");
      expect(readFileSync(f.file, "utf8")).toContain("github:paumkim/goal-loop#v2.0.0");
      expect(readFileSync(bin.cli, "utf8")).toBe(before);
      expect(backupsIn(bin.dir)).toEqual([]);
      expect(readdirSync(bin.dir).filter((n) => n.includes(".tmp-"))).toEqual([]);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("a local checkout entry syncs the CLI from the checkout, with no network at all", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const checkout = join(f.home, "goal-loop");
    const candidate = fakeCliScript("2.0.0");
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, selfPath: bin.cli, fetch: async () => { throw new Error("fetch must not be called"); } };
    try {
      mkdirSync(join(checkout, "bin"), { recursive: true });
      writeFileSync(join(checkout, "bin", "goal-loop.mjs"), candidate);
      fixture(f, checkout);
      const beforeConfig = readFileSync(f.file, "utf8");
      const r = await update([], opts as never);
      expect(r.code).toBe(1); // the pin is still the checkout's git business
      expect(r.stderr).toContain("local checkout");
      expect(r.stdout).toContain("cli: refreshed");
      expect(readFileSync(bin.cli, "utf8")).toBe(candidate);
      expect(readFileSync(f.file, "utf8")).toBe(beforeConfig);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("running from a checkout's goal-loop.mjs never self-refreshes", async () => {
    const f = fakeHome();
    const dir = mkdtempSync(join(tmpdir(), "goal-loop-cli-checkout-"));
    const cli = join(dir, "goal-loop.mjs");
    writeFileSync(cli, fakeCliScript("1.0.0"));
    chmodSync(cli, 0o755);
    const candidate = fakeCliScript("2.0.0");
    let rawCalls = 0;
    const base = cliFetch(candidate, releaseRoutes());
    const counting = async (url: string) => { if (url.includes("/bin/goal-loop.mjs")) rawCalls++; return base(url); };
    const opts = { env: envFor(f.home, f.xdg), cwd: f.home, fetch: counting, selfPath: cli };
    try {
      fixture(f);
      const r = await update([], opts as never);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Upgrade complete");
      expect(r.stdout).not.toContain("cli:");
      expect(rawCalls).toBe(0);
      expect(readFileSync(cli, "utf8")).toBe(fakeCliScript("1.0.0"));
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(dir, { recursive: true, force: true }); }
  });

  test("the one-shot dashboard auto-refreshes under auto, then the daily stamp silences it", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const candidate = fakeCliScript("2.0.0");
    let calls = 0;
    const base = cliFetch(candidate, releaseRoutes("2.0.0"));
    const counting = async (url: string) => { calls++; return base(url); };
    const opts = {
      env: envFor(f.home, f.xdg), cwd: f.home, fetch: counting, selfPath: bin.cli,
      cliAutoCheck: true, dashboardStdinIsTTY: false,
    };
    try {
      fixture(f, "github:paumkim/goal-loop#v2.0.0");
      const first = await runCli([], opts as never);
      expect(first.code).toBe(0);
      expect(first.stdout).toContain("cli: refreshed");
      expect(first.stdout).toContain("GOAL-LOOP CONTROL DECK");
      expect(readFileSync(bin.cli, "utf8")).toBe(candidate);
      expect(calls).toBeGreaterThan(0);
      // A fresh stamp suppresses both the fetch and another CLI replacement.
      writeFileSync(bin.cli, fakeCliScript("1.0.0"));
      chmodSync(bin.cli, 0o755);
      calls = 0;
      const second = await runCli([], opts as never);
      expect(second.stdout).not.toContain("cli:");
      expect(calls).toBe(0);
      expect(readFileSync(bin.cli, "utf8")).toBe(fakeCliScript("1.0.0"));
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("version and status stay read-only when a standalone refresh is due", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    let calls = 0;
    const opts = {
      env: envFor(f.home, f.xdg), cwd: f.home, selfPath: bin.cli, cliAutoCheck: true,
      opencodeVersion: "opencode v2.6.6",
      fetch: async () => { calls++; throw new Error("fetch must not be called"); },
    };
    try {
      fixture(f, "github:paumkim/goal-loop#v2.0.0");
      const before = readFileSync(bin.cli, "utf8");
      const version = await runCli(["--version"], opts as never);
      const status = await runCli(["status"], opts as never);
      expect(version.code).toBe(0);
      expect(status.code).toBe(0);
      expect(calls).toBe(0);
      expect(readFileSync(bin.cli, "utf8")).toBe(before);
      expect(existsSync(join(f.home, ".local", "state", "goal-loop", "cli-update-check"))).toBe(false);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("the interactive dashboard auto-refreshes under auto, then the daily stamp silences it", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    const candidate = fakeCliScript("2.0.0");
    let calls = 0;
    const base = cliFetch(candidate, releaseRoutes("2.0.0"));
    const counting = async (url: string) => { calls++; return base(url); };
    const openDashboard = async () => {
      let output = "";
      const r = await runCli([], {
        env: envFor(f.home, f.xdg), cwd: f.home, fetch: counting, selfPath: bin.cli,
        cliAutoCheck: true, dashboardStdinIsTTY: true,
        dashboardReadLine: async () => "0", dashboardWrite: (t: string) => { output += t; },
      } as never);
      expect(r.code).toBe(0);
      return output;
    };
    try {
      fixture(f, "github:paumkim/goal-loop#v2.0.0");
      const first = await openDashboard();
      expect(first).toContain("cli: refreshed");
      expect(readFileSync(bin.cli, "utf8")).toBe(candidate);
      expect(existsSync(join(f.home, ".local", "state", "goal-loop", "cli-update-check"))).toBe(true);
      // Stale again, but the stamp is fresh: no fetch, no write, no notice.
      writeFileSync(bin.cli, fakeCliScript("1.0.0"));
      chmodSync(bin.cli, 0o755);
      calls = 0;
      const second = await openDashboard();
      expect(second).not.toContain("cli:");
      expect(calls).toBe(0);
      expect(readFileSync(bin.cli, "utf8")).toBe(fakeCliScript("1.0.0"));
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });

  test("the dashboard auto-check stays completely off under update mode off", async () => {
    const f = fakeHome();
    const bin = standaloneFixture();
    let calls = 0;
    let output = "";
    const opts = {
      env: envFor(f.home, f.xdg), cwd: f.home, selfPath: bin.cli, cliAutoCheck: true,
      fetch: async () => { calls++; throw new Error("fetch must not be called"); },
      dashboardStdinIsTTY: true, dashboardReadLine: async () => "0",
      dashboardWrite: (t: string) => { output += t; },
    };
    try {
      fixture(f, "github:paumkim/goal-loop#v2.0.0", { update: { channel: "main", mode: "off" } });
      const before = readFileSync(bin.cli, "utf8");
      const r = await runCli([], opts as never);
      expect(r.code).toBe(0);
      expect(output).toContain("GOAL-LOOP CONTROL DECK");
      expect(output).not.toContain("cli:");
      expect(calls).toBe(0);
      expect(readFileSync(bin.cli, "utf8")).toBe(before);
    } finally { rmSync(f.home, { recursive: true, force: true }); rmSync(bin.dir, { recursive: true, force: true }); }
  });
});
