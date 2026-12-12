/**
 * Kilo Code provider (Tier C only). Kilo's plugin API is an OpenCode v1
 * fork, so the v2 goal-loop plugin does not load there — native support is
 * future work (docs/harness-providers.md). The headless path is
 * `kilo run --format json` (raw JSON events, OpenCode-family shape, shared
 * parser). Live-smoke status: hangs with no output on the reference machine;
 * the parser is fixture-tested and generate() surfaces the timeout/failure.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { parseOpencodeFamilyOutput } from "./opencode.ts";
import { instructionsBlock } from "../instructions.ts";

export const kiloProvider: HarnessProvider = {
  id: "kilo",
  displayName: "Kilo Code",
  binaries: ["kilo"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: false, journalHooks: false, headless: true, evaluatorNoTools: false, sessionResume: true },
  instructionFiles: ["AGENTS.md"],
  generateCommand(req: GenerateRequest) {
    const args = ["run", "--format", "json"];
    if (req.model) args.push("--model", req.model);
    // --auto is Kilo's documented autonomous/pipeline approval mode; without it headless runs stall on prompts.
    if (!req.noTools) args.push("--auto");
    args.push(req.prompt);
    return { file: "kilo", args };
  },
  parseGenerateOutput: (stdout) => parseOpencodeFamilyOutput(stdout, "kilo"),
  renderStopDecision: (_decision: StopDecision) => "",
  installPlan(scope: InstallScope, roots: InstallRoots): InstallFile[] {
    const instructions = scope === "project" ? join(roots.projectDir, "AGENTS.md") : join(roots.configDir, "kilo", "AGENTS.md");
    return [{ kind: "append-block", path: instructions, block: instructionsBlock("kilo") }];
  },
};
