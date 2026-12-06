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

const root = join(import.meta.dir, "..", "..");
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
