/**
 * Pi provider (Tier A + C). The native path is pi-extension/goal-loop.ts,
 * installed into Pi's extension discovery dirs; this descriptor covers
 * detection, install, and the headless path (`pi -p --mode json`, whose
 * final assistant text is the last message_end record's text blocks).
 * The extension itself owns turn-end continuation via agent_before_settle.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { parseJsonLines, isRecord, stringField } from "./shared.ts";
import { instructionsBlock } from "../instructions.ts";

export function parsePiOutput(stdout: string): string {
  const records = parseJsonLines(stdout, "pi");
  let final = "";
  let settledAborted = false;
  for (const record of records) {
    if (record.type === "message_end") {
      const message = isRecord(record.message) ? record.message : {};
      if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
      const text = message.content
        .filter((block) => isRecord(block) && block.type === "text")
        .map((block) => stringField(block, "text"))
        .join("");
      if (text) final = text;
    }
    if (record.type === "agent_settled" && record.aborted === true) settledAborted = true;
  }
  if (!final) throw new Error(settledAborted ? "pi run was aborted before any assistant text" : "pi run produced no assistant text");
  return final;
}

export const piProvider: HarnessProvider = {
  id: "pi",
  displayName: "Pi",
  binaries: ["pi"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: true, stopHook: false, journalHooks: false, headless: true, evaluatorNoTools: true, sessionResume: true },
  instructionFiles: ["AGENTS.md"],
  generateCommand(req: GenerateRequest) {
    const args = ["-p", "--no-session", "--mode", "json"];
    if (req.model) args.push("--model", req.model);
    if (req.noTools) args.push("--no-tools");
    args.push(req.prompt);
    return { file: "pi", args };
  },
  parseGenerateOutput: parsePiOutput,
  // Continuation is native (agent_before_settle in the extension), never the shared hook handler.
  renderStopDecision: (_decision: StopDecision) => "",
  installPlan(scope: InstallScope, roots: InstallRoots): InstallFile[] {
    const extensionPath = scope === "project"
      ? join(roots.projectDir, ".pi", "extensions", "goal-loop.ts")
      : join(roots.homeDir, ".pi", "agent", "extensions", "goal-loop.ts");
    const instructions = scope === "project" ? join(roots.projectDir, "AGENTS.md") : join(roots.homeDir, ".pi", "agent", "AGENTS.md");
    return [
      { kind: "copy", path: extensionPath, from: join("pi-extension", "goal-loop.ts") },
      { kind: "append-block", path: instructions, block: instructionsBlock("pi") },
    ];
  },
};
