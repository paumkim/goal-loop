#!/usr/bin/env bun
/**
 * Read-only TODO/FIXME/HACK/XXX triage.
 *
 * `bun script/diag/todo-triage-audit.ts` scans tracked, text-shaped files and prints the raw
 * marker count ("before") alongside the actionable marker-comment count ("after"), with the
 * surviving candidates as JSON. It never writes to the repository.
 *
 * The classifier lives in src/core/telemetry/todo-candidates.ts; this audit shares its exclusions.
 */
import { join } from "node:path";
import { triageTrackedFiles } from "../../src/core/telemetry/todo-candidates.ts";

// Validate argv before the scan below (guarded so import behavior is unchanged): no arguments accepted.
if (import.meta.main) {
  const argv = process.argv.slice(2);
  const usage = "usage: bun script/diag/todo-triage-audit.ts";
  if (argv.length === 1 && (argv[0] === "-h" || argv[0] === "--help")) {
    console.log(usage);
    process.exit(0);
  }
  if (argv.length > 0) {
    console.error(usage);
    process.exit(2);
  }
}

const root = join(import.meta.dir, "..", "..");
// Outside a git checkout the tracked scan fails before printing anything; report
// the failed step as one line instead of dying with a raw fatal + stack.
try {
  let skippedUnreadable = 0;
  const result = triageTrackedFiles(root, (error) => {
    skippedUnreadable++;
    console.error(`warning: skipped unreadable tracked file: ${String(error)}`);
  });

  console.log(`TODO/FIXME/HACK/XXX triage (tracked text files, read-only)`);
  console.log(`marker matches before classification: ${result.beforeCount}`);
  console.log(`actionable candidates after classification: ${result.afterCount}`);
  if (skippedUnreadable) console.log(`warning: ${skippedUnreadable} tracked file(s) skipped as unreadable (see stderr)`);
  const reasons = new Map<string, number>();
  for (const item of result.rejected) reasons.set(item.reason, (reasons.get(item.reason) ?? 0) + 1);
  for (const reason of [...reasons.keys()].sort()) console.log(`  rejected ${reason}: ${reasons.get(reason)}`);
  if (result.candidates.length) {
    console.log("candidates:");
    for (const candidate of result.candidates) {
      console.log(`  - ${candidate.id} (${candidate.marker}) ${candidate.path}:${candidate.line} — ${candidate.payload}`);
    }
  }
  console.log(`candidates JSON: ${JSON.stringify(result.candidates)}`);
} catch (error) {
  console.error(`todo-triage-audit: ${error instanceof Error ? error.message : String(error)}; run inside a git checkout`);
  process.exit(1);
}
