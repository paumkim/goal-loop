/**
 * Kiro CLI provider (Tier C). Headless runs are
 * `kiro-cli chat --no-interactive --output-format stream-json`; the final
 * reply is runFinished.data.finalText (captured live). Install writes a
 * goal-loop agent config under .kiro/agents/ whose prompt is the shared
 * instruction block. Agent hooks were probed against
 * `kiro-cli agent validate` and rejected in every tried shape, so the agent
 * carries no hooks block and continuation is driver-mode only.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { parseJsonLines, isRecord, stringField } from "./shared.ts";
import { instructionsBlock } from "../instructions.ts";

export function parseKiroOutput(stdout: string): string {
  const records = parseJsonLines(stdout, "kiro-cli");
  let final = "";
  for (const record of records) {
    if (record.type === "runError") {
      const data = isRecord(record.data) ? record.data : {};
      throw new Error(stringField(data, "message") || "kiro run failed");
    }
    if (record.type === "runFinished") {
      const data = isRecord(record.data) ? record.data : {};
      if (data.status && data.status !== "success") throw new Error(stringField(data, "finalText") || `kiro run ended ${String(data.status)}`);
      final = stringField(data, "finalText");
    }
  }
  if (!final) throw new Error("kiro run produced no runFinished finalText");
  return final;
}

export function kiroAgentConfig(): Record<string, unknown> {
  return {
    name: "goal-loop",
    description: "goal-loop worker agent: follows the shared goal instructions in its prompt.",
    prompt: instructionsBlock("kiro"),
    tools: ["*"],
    toolAliases: {},
    allowedTools: [],
    resources: [],
    toolsSettings: {},
    includeMcpJson: true,
    model: null,
  };
}

export const kiroProvider: HarnessProvider = {
  id: "kiro",
  displayName: "Kiro CLI",
  binaries: ["kiro-cli"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: false, journalHooks: false, headless: true, evaluatorNoTools: false, sessionResume: true },
  instructionFiles: [join(".kiro", "agents", "goal-loop.json")],
  generateCommand(req: GenerateRequest) {
    const args = ["chat", "--no-interactive", "--output-format", "stream-json"];
    if (req.model) args.push("--model", req.model);
    // Worker generations trust tools for the run; evaluator generations run untrusted (tool calls denied headlessly).
    if (!req.noTools) args.push("--trust-all-tools");
    args.push(req.prompt);
    return { file: "kiro-cli", args };
  },
  parseGenerateOutput: parseKiroOutput,
  renderStopDecision: (_decision: StopDecision) => "",
  installPlan(scope: InstallScope, roots: InstallRoots): InstallFile[] {
    const path = scope === "project"
      ? join(roots.projectDir, ".kiro", "agents", "goal-loop.json")
      : join(roots.homeDir, ".kiro", "agents", "goal-loop.json");
    return [{ kind: "write", path, content: `${JSON.stringify(kiroAgentConfig(), null, 2)}\n` }];
  },
};
