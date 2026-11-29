/** Regression tests for CLI backlog items: channel --check must be read-only, and stable tags must outrank prereleases. */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveLatestRef, setChannel, runCli } from "../../bin/goal-loop.mjs";

function fakeHome(): { home: string; xdg: string; dir: string; file: string } {
  const home = mkdtempSync(join(tmpdir(), "goal-loop-priority-two-cli-"));
  const xdg = join(home, "xdg");
  const dir = join(xdg, "opencode");
  mkdirSync(dir, { recursive: true });
  return { home, xdg, dir, file: join(dir, "opencode.jsonc") };
}

function optsFor(f: ReturnType<typeof fakeHome>) {
  return {
    env: { HOME: f.home, XDG_CONFIG_HOME: f.xdg, PATH: process.env.PATH ?? "" },
    cwd: f.home,
    fetch: async (url: string) => {
      if (url.includes("/commits/dev")) {
        return { ok: true, status: 200, json: async () => ({ sha: "abcdef1234567890abcdef1234567890abcdef12" }) };
      }
      if (url.includes("/tags")) {
        return { ok: true, status: 200, json: async () => [{ name: "v9.9.9" }, { name: "rescue/dev-0f2d75d" }] };
      }
      throw new Error(`unexpected URL: ${url}`);
    },
  };
}

function fixture(f: ReturnType<typeof fakeHome>): void {
  writeFileSync(f.file, `{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "test/model",\n  "plugins": [\n    "github:paumkim/goal-loop#v1.2.0"\n  ]\n}\n`);
}

function tagFetch(routes: Array<{ name: string }>) {
  return async (url: string) => {
    if (url.includes("/tags")) return { ok: true, status: 200, json: async () => routes };
    throw new Error(`unexpected URL: ${url}`);
  };
}

describe("channel --check is read-only", () => {
  test("setChannel --check and --dry-run leave the config byte-identical", async () => {
    const f = fakeHome();
    const opts = optsFor(f);
    try {
      fixture(f);
      const before = readFileSync(f.file);
      const dry = await setChannel(["dev", "--dry-run"], opts as never);
      expect(dry.code).toBe(0);
      expect(readFileSync(f.file)).toEqual(before);
      const check = await setChannel(["dev", "--check"], opts as never);
      expect(check.code).toBe(0);
      expect(check.stderr).toBe("");
      expect(readFileSync(f.file)).toEqual(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak"))).toHaveLength(0);
    } finally {
      rmSync(f.home, { recursive: true, force: true });
    }
  });

  test("runCli channel --check does not rewrite the config either", async () => {
    const f = fakeHome();
    const opts = optsFor(f);
    try {
      fixture(f);
      const before = readFileSync(f.file);
      const r = await runCli(["channel", "dev", "--check"], opts as never);
      expect(r.code).toBe(0);
      expect(readFileSync(f.file)).toEqual(before);
      expect(readdirSync(f.dir).filter((n) => n.endsWith(".bak"))).toHaveLength(0);
    } finally {
      rmSync(f.home, { recursive: true, force: true });
    }
  });
});

describe("newest tag ignores prereleases", () => {
  test("stable v1.2.0 wins over v1.2.0-rc.1 in either input order", async () => {
    const stable = { name: "v1.2.0" };
    const pre = { name: "v1.2.0-rc.1" };
    for (const names of [[stable, pre], [pre, stable]]) {
      const r = await resolveLatestRef("main", { fetch: tagFetch(names) } as never);
      expect(r.ref).toBe("v1.2.0");
      expect(r.spec).toBe("github:paumkim/goal-loop#v1.2.0");
      expect(r.source).toBe("latest tag");
    }
  });

  test("numeric prerelease identifiers still sort correctly among prereleases", async () => {
    const r = await resolveLatestRef("main", { fetch: tagFetch([{ name: "1.3.0-rc.10" }, { name: "1.3.0-rc.2" }, { name: "1.2.9" }]) } as never);
    expect(r.ref).toBe("v1.3.0-rc.10");
  });
});
