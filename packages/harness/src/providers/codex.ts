/**
 * Codex provider (Tier B + C). Hooks live in hooks.json (project
 * `.codex/hooks.json` for trusted projects, or `$CODEX_HOME/hooks.json`);
 * the Stop hook continues the turn by returning decision "block" with the
 * reason as the new prompt (vendor hooks docs). Headless generation is
 * `codex exec --json`; the final agent message is the last completed
 * agent_message item.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { parseJsonLines, isRecord, stringField } from "./shared.ts";
import { instructionsBlock } from "../instructions.ts";
import { hookCliPath, hookWrapperContent, hookWrapperPath } from "../hook-wrapper.ts";

export function parseCodexOutput(stdout: string): string {
  const records = parseJsonLines(stdout, "codex");
  let final = "";
  for (const record of records) {
    if (record.type === "turn.failed") {
      const error = isRecord(record.error) ? record.error : {};
      throw new Error(stringField(error, "message") || "codex turn failed");
    }
    if (record.type === "error") throw new Error(stringField(record, "message") || "codex reported an error event");
    if (record.type === "item.completed") {
      const item = isRecord(record.item) ? record.item : {};
      if (item.type === "agent_message") final = stringField(item, "text");
    }
  }
  if (!final) throw new Error("codex run produced no agent message");
  return final;
}

function stopHandler(roots: InstallRoots, scope: InstallScope) {
  return {
    hooks: [
      {
        type: "command",
        command: "node",
        args: [hookWrapperPath(scope, roots, "codex"), "--harness", "codex"],
        timeout: 180,
      },
    ],
  };
}

export const codexProvider: HarnessProvider = {
  id: "codex",
  displayName: "Codex",
  binaries: ["codex"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: true, journalHooks: false, headless: true, evaluatorNoTools: true, sessionResume: true },
  instructionFiles: ["AGENTS.md"],
  generateCommand(req: GenerateRequest) {
    const args = ["exec", "--json"];
    if (req.model) args.push("-m", req.model);
    // The evaluator generation is read-only; the worker gets the default workspace-write sandbox decision from config.
    if (req.noTools) args.push("--sandbox", "read-only");
    args.push(req.prompt);
    return { file: "codex", args };
  },
  parseGenerateOutput: parseCodexOutput,
  renderStopDecision(decision: StopDecision): string {
    // Codex Stop expects JSON on stdout; "{}" allows the stop.
    if (decision.action === "allow") return "{}";
    return JSON.stringify({ decision: "block", reason: decision.reason });
  },
  installPlan(scope: InstallScope, roots: InstallRoots) {
    const codexGlobalDir = roots.codexHome ?? join(roots.homeDir, ".codex");
    const hooksPath = scope === "project" ? join(roots.projectDir, ".codex", "hooks.json") : join(codexGlobalDir, "hooks.json");
    const instructions = scope === "project" ? join(roots.projectDir, "AGENTS.md") : join(codexGlobalDir, "AGENTS.md");
    return [
      { kind: "json-merge" as const, path: hooksPath, value: { hooks: { Stop: [stopHandler(roots, scope)] } } },
      { kind: "append-block" as const, path: instructions, block: instructionsBlock("codex") },
      { kind: "write" as const, path: hookWrapperPath(scope, roots, "codex"), content: hookWrapperContent(hookCliPath(roots), "codex") },
    ];
  },
};
