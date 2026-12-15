/**
 * Claude Code provider (Tier B + C). The Stop hook is the turn-end signal:
 * returning {"decision":"block","reason":…} continues the turn with the
 * reason as feedback (vendor hooks docs). Headless generation is
 * `claude -p --output-format json`, whose result object carries the final
 * text in `result`.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { isRecord, stringField } from "./shared.ts";
import { safeHead } from "../text.ts";
import { instructionsBlock } from "../instructions.ts";
import { hookCliPath, hookWrapperContent, hookWrapperPath } from "../hook-wrapper.ts";

export function parseClaudeOutput(stdout: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    throw new Error(`claude output was not a JSON result object: ${safeHead(stdout.trim(), 160)}`);
  }
  if (!isRecord(parsed)) throw new Error("claude output was not a JSON object");
  const result = stringField(parsed, "result");
  if (parsed.type === "result" && parsed.is_error !== true && parsed.subtype === "success") {
    if (!result) throw new Error("claude result object carried no text");
    return result;
  }
  const errors = Array.isArray(parsed.errors) ? parsed.errors.map((e) => String(e)).join("; ") : "";
  throw new Error(result || errors || `claude run failed (subtype ${String(parsed.subtype)})`);
}

function stopHandler(roots: InstallRoots, scope: InstallScope) {
  return {
    hooks: [
      {
        type: "command",
        command: "node",
        args: [hookWrapperPath(scope, roots, "claude-code"), "--harness", "claude-code"],
        timeout: 180,
      },
    ],
  };
}

export const claudeCodeProvider: HarnessProvider = {
  id: "claude-code",
  displayName: "Claude Code",
  binaries: ["claude"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: true, journalHooks: false, headless: true, evaluatorNoTools: true, sessionResume: true },
  instructionFiles: ["CLAUDE.md"],
  generateCommand(req: GenerateRequest) {
    const args = ["-p", "--output-format", "json"];
    if (req.model) args.push("--model", req.model);
    if (req.noTools) args.push("--tools", "");
    args.push(req.prompt);
    return { file: "claude", args };
  },
  parseGenerateOutput: parseClaudeOutput,
  renderStopDecision(decision: StopDecision): string {
    if (decision.action === "allow") return "{}";
    return JSON.stringify({ decision: "block", reason: decision.reason });
  },
  installPlan(scope: InstallScope, roots: InstallRoots) {
    const dir = scope === "project" ? roots.projectDir : roots.homeDir;
    const settings = scope === "project" ? join(dir, ".claude", "settings.json") : join(dir, ".claude", "settings.json");
    const instructions = scope === "project" ? join(dir, "CLAUDE.md") : join(dir, ".claude", "CLAUDE.md");
    return [
      { kind: "json-merge" as const, path: settings, value: { hooks: { Stop: [stopHandler(roots, scope)] } } },
      { kind: "append-block" as const, path: instructions, block: instructionsBlock("claude-code") },
      { kind: "write" as const, path: hookWrapperPath(scope, roots, "claude-code"), content: hookWrapperContent(hookCliPath(roots), "claude-code") },
    ];
  },
};
