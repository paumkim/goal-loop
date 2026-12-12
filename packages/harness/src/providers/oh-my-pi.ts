/**
 * Oh My Pi provider (Pi-family). Evidence for the family link: its session
 * store is `~/.omp/agent/sessions` and its session files use the same JSONL
 * session header as Pi (agenttrace's parser reads both, 2026-12-10). The CLI
 * is not installed on the reference machine, so the headless command mirrors
 * Pi's verified shape (`-p --mode json`, final text from message_end) and the
 * parser is Pi's own. That tier is family-inferred, not live-verified: a
 * divergent omp CLI fails with a clear generation error instead of a guess.
 * The Pi extension install path for omp is likewise unverified, so the
 * install plan merges instructions only.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { parsePiOutput } from "./pi.ts";
import { instructionsBlock } from "../instructions.ts";

export const OH_MY_PI_NOTE = "Oh My Pi is Pi-family (sessions at ~/.omp/agent/sessions, same JSONL session format as Pi); its CLI is not installed here, so the headless path mirrors Pi's verified shape and stays unverified live";

export const ohMyPiProvider: HarnessProvider = {
  id: "oh-my-pi",
  displayName: "Oh My Pi",
  binaries: ["omp", "oh-my-pi"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: false, journalHooks: false, headless: true, evaluatorNoTools: true, sessionResume: true },
  instructionFiles: ["AGENTS.md"],
  installNote: OH_MY_PI_NOTE,
  generateCommand(req: GenerateRequest) {
    const args = ["-p", "--no-session", "--mode", "json"];
    if (req.model) args.push("--model", req.model);
    if (req.noTools) args.push("--no-tools");
    args.push(req.prompt);
    return { file: "omp", args };
  },
  parseGenerateOutput: parsePiOutput,
  renderStopDecision: (_decision: StopDecision) => "",
  installPlan(scope: InstallScope, roots: InstallRoots): InstallFile[] {
    const instructions = scope === "project" ? join(roots.projectDir, "AGENTS.md") : join(roots.homeDir, ".omp", "agent", "AGENTS.md");
    return [{ kind: "append-block", path: instructions, block: instructionsBlock("oh-my-pi") }];
  },
};
