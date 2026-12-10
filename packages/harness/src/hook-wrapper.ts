/**
 * The generated hook wrapper script: a tiny .mjs the harness runs at turn
 * end, which forwards stdin/stdout to `harness hook` under bun. The CLI is
 * TypeScript, so bun is the documented runtime for hook mode (doctor checks).
 */
import { join } from "node:path";
import type { HarnessId, InstallRoots, InstallScope } from "./types.ts";

export function hookWrapperPath(scope: InstallScope, roots: InstallRoots, id: HarnessId): string {
  const base = scope === "project" ? roots.projectDir : roots.homeDir;
  return join(base, ".goal-loop", "harness", `hook-${id}.mjs`);
}

export function hookCliPath(roots: InstallRoots): string {
  return join(roots.packageDir, "src", "cli.ts");
}

export function hookWrapperContent(cliPath: string, id: HarnessId): string {
  return [
    "// Installed by goal-loop harness provider. Forwards the hook payload to `harness hook`.",
    'import { spawnSync } from "node:child_process";',
    `const result = spawnSync("bun", [${JSON.stringify(cliPath)}, "hook", "--harness", ${JSON.stringify(id)}], { stdio: "inherit" });`,
    'if (result.error) { console.error(`goal-loop harness hook: could not start bun: ${result.error.message}`); process.exit(1); }',
    "process.exit(result.status ?? 1);",
    "",
  ].join("\n");
}
