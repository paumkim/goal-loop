import { describe, expect, test } from "bun:test";
import { evaluateCompatibility, parseVersion } from "../src/compatibility.ts";
import { providerById } from "../src/registry.ts";
import type { DetailedVersionProbeResult } from "../src/run.ts";

const opencode = providerById("opencode");

function probe(firstLine: string, over: Partial<DetailedVersionProbeResult> = {}): DetailedVersionProbeResult {
  return { exitCode: 0, stdout: `${firstLine}\n`, stderr: "", firstLine, ...over };
}

describe("compatibility version parsing", () => {
  test("accepts provider prefixes, a leading v, build metadata, and prereleases", () => {
    expect(parseVersion("opencode 2.0.29")).toMatchObject({ major: 2, minor: 0, patch: 29, prerelease: [] });
    expect(parseVersion("v2.0.30")).toMatchObject({ major: 2, minor: 0, patch: 30 });
    expect(parseVersion("opencode 2.0.29-rc.1")).toMatchObject({ prerelease: ["rc", "1"] });
    expect(parseVersion("opencode 2.0.29+build.7")).toMatchObject({ major: 2, minor: 0, patch: 29, prerelease: [] });
    expect(parseVersion("opencode not-a-version")).toBeUndefined();
  });
});

describe("compatibility evaluation", () => {
  test("accepts OpenCode at and above the minimum version", () => {
    for (const firstLine of ["opencode 2.0.29", "v2.0.29", "opencode 2.5.1", "opencode 2.0.29+build.7"]) {
      const report = evaluateCompatibility(opencode, true, probe(firstLine));
      expect(report.status).toBe("compatible");
      expect(report.checks.map((check) => check.name)).toEqual(["binary", "version-probe", "minimum-version"]);
      expect(report.checks.every((check) => check.status === "pass")).toBe(true);
    }
  });

  test("rejects OpenCode below the minimum version with upgrade remediation", () => {
    const report = evaluateCompatibility(opencode, true, probe("opencode 2.0.28"));
    expect(report.status).toBe("incompatible");
    expect(report.checks.find((check) => check.name === "minimum-version")).toMatchObject({
      status: "fail",
      remediation: "Upgrade opencode to >=2.0.29.",
    });
  });

  test("treats a prerelease of the minimum release as below it", () => {
    expect(evaluateCompatibility(opencode, true, probe("opencode 2.0.29-rc.1")).status).toBe("incompatible");
    expect(evaluateCompatibility(opencode, true, probe("opencode 2.0.30-rc.1")).status).toBe("compatible");
  });

  test("does not call a nonzero probe with version-like output compatible", () => {
    const report = evaluateCompatibility(opencode, true, probe("opencode 2.5.1", { exitCode: 1, stderr: "failed" }));
    expect(report.status).toBe("unknown");
    expect(report.checks.find((check) => check.name === "version-probe")?.status).toBe("unknown");
    expect(report.checks.find((check) => check.name === "minimum-version")?.status).toBe("unknown");
  });

  test("marks malformed and empty successful probes unknown", () => {
    for (const firstLine of ["opencode not-a-version", ""]) {
      const report = evaluateCompatibility(opencode, true, probe(firstLine));
      expect(report.status).toBe("unknown");
    }
  });

  test("marks a missing binary incompatible, including a spawn ENOENT", () => {
    const missing = evaluateCompatibility(opencode, false);
    expect(missing.status).toBe("incompatible");
    expect(missing.checks.find((check) => check.name === "binary")?.status).toBe("fail");
    const spawnMissing = evaluateCompatibility(opencode, true, {
      exitCode: null,
      stdout: "",
      stderr: "",
      error: "harness binary not found on PATH: opencode",
    });
    expect(spawnMissing.status).toBe("incompatible");
  });

  test("uses binary and version-probe checks without a floor for other providers", () => {
    const other = providerById("oh-my-pi");
    const report = evaluateCompatibility(other, true, probe("oh-my-pi 9.9.9"));
    expect(report.status).toBe("compatible");
    expect(report.checks.map((check) => check.name)).toEqual(["binary", "version-probe"]);
    expect(evaluateCompatibility(other, true, probe("not a version")).status).toBe("unknown");
  });
});
