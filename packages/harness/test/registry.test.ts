import { describe, expect, test } from "bun:test";
import { detectAll, detectProvider, findOnPath } from "../src/detect.ts";
import { HARNESS_IDS, PROVIDERS, providerById, resolveProvider } from "../src/registry.ts";

const only = (path: string, executable = true) => ({
  pathEnv: "/fake/bin",
  isExecutable: (p: string) => p === path && executable,
  exists: () => false,
  homeDir: "/home/u",
  configDir: "/home/u/.config",
});

describe("registry", () => {
  test("HARNESS_IDS mirrors provider order and providerById resolves each by identity", () => {
    expect(HARNESS_IDS).toEqual(PROVIDERS.map((p) => p.id));
    for (const provider of PROVIDERS) expect(providerById(provider.id)).toBe(provider);
  });
});

describe("detection", () => {
  test("finds a binary on a fake PATH", () => {
    expect(findOnPath("pi", only("/fake/bin/pi"))).toBe("/fake/bin/pi");
    expect(findOnPath("pi", only("/fake/bin/codex"))).toBeUndefined();
  });

  test("non-executable files do not count", () => {
    expect(findOnPath("pi", only("/fake/bin/pi", false))).toBeUndefined();
  });

  test("detectProvider reports binary and config hints separately", () => {
    const pi = PROVIDERS.find((p) => p.id === "pi") as (typeof PROVIDERS)[number];
    const found = detectProvider(pi, { ...only("/fake/bin/pi"), exists: (p) => p.endsWith("settings.json") });
    expect(found.found).toBe(true);
    expect(found.binary).toBe("/fake/bin/pi");
    expect(found.configHints).toEqual(["/home/u/.pi/agent/settings.json"]);

    const missing = detectProvider(pi, only("/nope"));
    expect(missing.found).toBe(false);
    expect(missing.binary).toBeUndefined();
    // A stale config dir alone never reads as installed.
    const hintOnly = detectProvider(pi, { ...only("/nope"), exists: () => true });
    expect(hintOnly.found).toBe(false);
    expect(hintOnly.configHints.length).toBeGreaterThan(0);
  });

  test("resolveProvider picks the first detected harness in registry order", () => {
    const deps = { pathEnv: "/fake/bin", isExecutable: (p: string) => p === "/fake/bin/pi" || p === "/fake/bin/claude", exists: () => false, homeDir: "/home/u", configDir: "/home/u/.config" };
    // claude-code precedes pi in registry order.
    expect(resolveProvider(undefined, deps).provider.id).toBe("claude-code");
  });

  test("resolveProvider explicit id wins and validates", () => {
    expect(resolveProvider("kiro", only("/nope")).provider.id).toBe("kiro");
    expect(() => resolveProvider("nope", only("/nope"))).toThrow(/unknown harness/);
  });

  test("resolveProvider with nothing detected throws listing the searched binaries", () => {
    expect(() => resolveProvider(undefined, only("/nope"))).toThrow(/no harness detected/);
  });

  test("oh-my-pi detects via omp and its ~/.omp config hint", () => {
    const deps = { pathEnv: "/fake/bin", isExecutable: (p: string) => p === "/fake/bin/omp", exists: (p: string) => p === "/home/u/.omp/agent", homeDir: "/home/u", configDir: "/home/u/.config" };
    const detection = detectAll(PROVIDERS, deps).find((d) => d.id === "oh-my-pi");
    expect(detection?.found).toBe(true);
    expect(detection?.binary).toBe("/fake/bin/omp");
    expect(detection?.configHints).toEqual(["/home/u/.omp/agent"]);
    expect(resolveProvider(undefined, deps).provider.id).toBe("oh-my-pi");
  });
});
