/** Pure CLI/provider compatibility evaluation used by `harness doctor`. */
import type { DetailedVersionProbeResult } from "./run.ts";
import type { HarnessProvider } from "./types.ts";

export type CompatibilityStatus = "compatible" | "incompatible" | "unknown";
export type CompatibilityCheckStatus = "pass" | "fail" | "unknown";

export interface CompatibilityCheck {
  readonly name: "binary" | "version-probe" | "minimum-version";
  readonly status: CompatibilityCheckStatus;
  readonly message: string;
  readonly remediation?: string;
}

export interface CompatibilityReport {
  readonly status: CompatibilityStatus;
  readonly checks: readonly CompatibilityCheck[];
}

export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
}

const VERSION_PATTERN = /(?:^|[^0-9A-Za-z.])v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![0-9A-Za-z.+-])/;

/** Parse the x.y.z form used by the provider version probes, including prereleases. */
export function parseVersion(text: string): ParsedVersion | undefined {
  const match = VERSION_PATTERN.exec(text);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4]?.split(".") ?? [],
  };
}

function compareParsedVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const sharedLength = Math.min(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const leftIdentifier = left.prerelease[index] as string;
    const rightIdentifier = right.prerelease[index] as string;
    if (leftIdentifier === rightIdentifier) continue;
    const leftNumeric = /^\d+$/.test(leftIdentifier);
    const rightNumeric = /^\d+$/.test(rightIdentifier);
    if (leftNumeric && rightNumeric) return Number(leftIdentifier) < Number(rightIdentifier) ? -1 : 1;
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftIdentifier < rightIdentifier ? -1 : 1;
  }
  if (left.prerelease.length === right.prerelease.length) return 0;
  return left.prerelease.length < right.prerelease.length ? -1 : 1;
}

function formatParsedVersion(version: ParsedVersion): string {
  const prerelease = version.prerelease.length > 0 ? `-${version.prerelease.join(".")}` : "";
  return `${version.major}.${version.minor}.${version.patch}${prerelease}`;
}

function makeCheck(name: CompatibilityCheck["name"], status: CompatibilityCheckStatus, message: string, remediation?: string): CompatibilityCheck {
  return { name, status, message, ...(remediation ? { remediation } : {}) };
}

function installRemediation(provider: HarnessProvider): string {
  return `Install ${provider.displayName} and ensure ${provider.binaries.join(" or ")} is on PATH.`;
}

function probeRemediation(provider: HarnessProvider): string {
  const binary = provider.binaries[0] ?? provider.id;
  return `Ensure \`${binary} ${provider.versionArgs.join(" ")}\` exits 0 and prints a parseable version.`;
}

function minimumRemediation(provider: HarnessProvider, minimumVersion: string): string {
  return `Upgrade ${provider.id} to >=${minimumVersion}.`;
}

function withUnknownMinimum(
  checks: CompatibilityCheck[],
  provider: HarnessProvider,
  minimumVersion: string | undefined,
): CompatibilityCheck[] {
  if (minimumVersion === undefined) return checks;
  return [
    ...checks,
    makeCheck(
      "minimum-version",
      "unknown",
      `cannot check >=${minimumVersion} without a usable version probe`,
      minimumRemediation(provider, minimumVersion),
    ),
  ];
}

function missingBinaryReport(provider: HarnessProvider, minimumVersion: string | undefined): CompatibilityReport {
  const checks = [
    makeCheck("binary", "fail", "binary not found on PATH", installRemediation(provider)),
    makeCheck("version-probe", "unknown", "not run because the binary is missing", installRemediation(provider)),
  ];
  return { status: "incompatible", checks: withUnknownMinimum(checks, provider, minimumVersion) };
}

/** Evaluate detection and one detailed probe without executing anything. */
export function evaluateCompatibility(
  provider: HarnessProvider,
  found: boolean,
  probe?: DetailedVersionProbeResult,
): CompatibilityReport {
  const minimumVersion = provider.compatibility?.minimumVersion;
  if (!found) return missingBinaryReport(provider, minimumVersion);

  const binaryCheck = makeCheck("binary", "pass", "binary found on PATH");
  if (!probe) {
    const checks = [binaryCheck, makeCheck("version-probe", "unknown", "version probe did not run", probeRemediation(provider))];
    return { status: "unknown", checks: withUnknownMinimum(checks, provider, minimumVersion) };
  }

  if (probe.error !== undefined) {
    const missing = probe.error.includes("not found on PATH") || probe.error.includes("ENOENT");
    const checks = [
      makeCheck("binary", missing ? "fail" : "pass", missing ? probe.error : "binary found on PATH", missing ? installRemediation(provider) : undefined),
      makeCheck("version-probe", missing ? "fail" : "unknown", probe.error, missing ? installRemediation(provider) : probeRemediation(provider)),
    ];
    return { status: missing ? "incompatible" : "unknown", checks: withUnknownMinimum(checks, provider, minimumVersion) };
  }

  const firstLine = probe.firstLine || (probe.stdout || probe.stderr).split("\n").map((line) => line.trim()).find(Boolean);
  if (probe.exitCode !== 0) {
    const detail = probe.exitCode === null
      ? "version probe ended without an exit code"
      : `version probe exited ${probe.exitCode}${firstLine ? `; ${firstLine}` : " with no output"}`;
    const checks = [binaryCheck, makeCheck("version-probe", "unknown", detail, probeRemediation(provider))];
    return { status: "unknown", checks: withUnknownMinimum(checks, provider, minimumVersion) };
  }

  const version = parseVersion(firstLine ?? "");
  if (!version) {
    const detail = firstLine ? `could not parse a version from "${firstLine}"` : "version probe produced no output";
    const checks = [binaryCheck, makeCheck("version-probe", "unknown", detail, probeRemediation(provider))];
    return { status: "unknown", checks: withUnknownMinimum(checks, provider, minimumVersion) };
  }

  const checks = [binaryCheck, makeCheck("version-probe", "pass", firstLine ?? formatParsedVersion(version))];
  if (minimumVersion === undefined) return { status: "compatible", checks };

  const required = parseVersion(minimumVersion);
  if (!required) {
    checks.push(makeCheck("minimum-version", "unknown", `invalid minimum version requirement "${minimumVersion}"`, `Fix the ${provider.id} provider compatibility requirements.`));
    return { status: "unknown", checks };
  }

  const comparison = compareParsedVersions(version, required);
  if (comparison < 0) {
    checks.push(makeCheck(
      "minimum-version",
      "fail",
      `found ${formatParsedVersion(version)}; required >=${minimumVersion}`,
      minimumRemediation(provider, minimumVersion),
    ));
    return { status: "incompatible", checks };
  }

  checks.push(makeCheck("minimum-version", "pass", `found ${formatParsedVersion(version)}; required >=${minimumVersion}`));
  return { status: "compatible", checks };
}
