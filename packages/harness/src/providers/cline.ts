/**
 * Cline provider (Tier C + journal hooks). `cline --json "<prompt>"` is the
 * headless path; its success-record shape was not capturable on the
 * reference machine (reauthentication required — the error record shape
 * below is real, captured live). File hooks in ~/.cline/hooks
 * (TaskStart/TaskComplete scripts) journal goal state via the shared hook
 * handler but cannot continue a finished run in the verified protocol.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { isRecord, stringField } from "./shared.ts";
import { instructionsBlock } from "../instructions.ts";
import { hookCliPath, hookWrapperContent, hookWrapperPath } from "../hook-wrapper.ts";

/**
 * Final text from `cline --json` output. Accepts the record shapes the CLI
 * is documented/observed to emit; the first error record wins as a throw.
 * A purely non-JSON stdout falls back to trimmed text (styled output).
 */
export function parseClineOutput(stdout: string): string {
  const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
  let final = "";
  let sawJson = false;
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    sawJson = true;
    if (!isRecord(parsed)) continue;
    if (parsed.type === "error") throw new Error(stringField(parsed, "message") || "cline reported an error");
    const text = stringField(parsed, "text") || stringField(parsed, "result") || (typeof parsed.content === "string" ? parsed.content : "");
    if (text && (parsed.type === "result" || parsed.type === "text" || parsed.type === "message" || parsed.type === undefined)) final = text;
  }
  if (final) return final;
  if (!sawJson && stdout.trim()) return stdout.trim();
  throw new Error("cline run produced no final text record");
}

function journalScript(roots: InstallRoots, scope: InstallScope, event: string): InstallFile {
  return {
    kind: "write",
    path: join(roots.homeDir, ".cline", "hooks", event),
    content: hookWrapperContent(hookCliPath(roots), "cline"),
    executable: true,
  };
}

export const clineProvider: HarnessProvider = {
  id: "cline",
  displayName: "Cline",
  binaries: ["cline"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: false, journalHooks: true, headless: true, evaluatorNoTools: false, sessionResume: true },
  instructionFiles: [join(".cline", "rules", "goal-loop.md")],
  generateCommand(req: GenerateRequest) {
    const args = ["--json"];
    if (req.model) args.push("--model", req.model);
    args.push(req.prompt);
    return { file: "cline", args };
  },
  parseGenerateOutput: parseClineOutput,
  renderStopDecision: (_decision: StopDecision) => "",
  installPlan(scope: InstallScope, roots: InstallRoots): InstallFile[] {
    const files: InstallFile[] = [
      {
        kind: "write",
        path: join(roots.projectDir, ".cline", "rules", "goal-loop.md"),
        content: `${instructionsBlock("cline")}\n`,
      },
      { kind: "write", path: hookWrapperPath(scope, roots, "cline"), content: hookWrapperContent(hookCliPath(roots), "cline") },
    ];
    // File hooks are global (~/.cline/hooks) in the verified CLI; project scope installs rules only.
    if (scope === "global") files.push(journalScript(roots, scope, "TaskStart"), journalScript(roots, scope, "TaskComplete"));
    return files;
  },
};
