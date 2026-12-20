#!/usr/bin/env bun
/** Automatic compatibility check for every harness provider detected on PATH. */
import { detectProvider } from "../../packages/harness/src/detect.ts";
import type { Detection } from "../../packages/harness/src/detect.ts";
import { evaluateCompatibility } from "../../packages/harness/src/compatibility.ts";
import { probeVersionDetailed } from "../../packages/harness/src/run.ts";
import type { DetailedVersionProbeResult } from "../../packages/harness/src/run.ts";
import { PROVIDERS } from "../../packages/harness/src/registry.ts";
import type { HarnessProvider } from "../../packages/harness/src/types.ts";

export interface HarnessCompatibilityDeps {
  readonly providers?: readonly HarnessProvider[];
  readonly cwd?: string;
  readonly detect?: (provider: HarnessProvider) => Detection;
  readonly probe?: (
    provider: HarnessProvider,
    cwd: string,
    binary?: string,
  ) => Promise<DetailedVersionProbeResult>;
}

export interface HarnessCompatibilityResult {
  readonly code: number;
  readonly output: string;
}

/** Run detection, one bounded probe per detected provider, and the shared evaluator. */
export async function runHarnessCompatibility(
  deps: HarnessCompatibilityDeps = {},
): Promise<HarnessCompatibilityResult> {
  const providers = deps.providers ?? PROVIDERS;
  const detect = deps.detect ?? detectProvider;
  const probe = deps.probe ?? probeVersionDetailed;
  const cwd = deps.cwd ?? process.cwd();
  const lines: string[] = [];
  let detected = 0;
  let failed = false;

  for (const provider of providers) {
    const detection = detect(provider);
    if (!detection.found) {
      lines.push(`${provider.id}: skipped (not on PATH)`);
      continue;
    }
    detected += 1;
    const probeResult = await probe(provider, cwd, detection.binary);
    const report = evaluateCompatibility(provider, detection.found, probeResult);
    lines.push(`${provider.id}: compatibility: ${report.status}`);
    if (report.status === "compatible") continue;
    failed = true;
    for (const check of report.checks) {
      lines.push(`  ${check.name}: ${check.status} — ${check.message}`);
      if (check.remediation) lines.push(`    remediation: ${check.remediation}`);
    }
  }

  if (detected === 0) lines.push("harness compatibility: skipped (no providers detected on PATH)");
  else lines.push(`harness compatibility: ${failed ? "failed" : "passed"}`);
  return { code: failed ? 1 : 0, output: `${lines.join("\n")}\n` };
}

async function main(): Promise<void> {
  const compatibility = await runHarnessCompatibility();
  process.stdout.write(compatibility.output);
  process.exitCode = compatibility.code;
}

if (import.meta.main) void main();
