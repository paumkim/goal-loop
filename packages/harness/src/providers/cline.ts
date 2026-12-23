/**
 * Cline provider (Tier C + journal hooks). `cline --json "<prompt>"` is the
 * headless path; its success record is `run_result` per the Cline CLI
 * reference (the live capture on the reference machine hit the error record
 * shape below — reauthentication required — so the success path stays
 * fixture-tested until a live run). File hooks in ~/.cline/hooks
 * (TaskStart/TaskComplete scripts) journal goal state via the shared hook
 * handler but cannot continue a finished run in the verified protocol.
 */
import { join } from "node:path";
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, InstallScope, StopDecision } from "../types.ts";
import { isRecord, stringField } from "./shared.ts";
import { safeHead } from "../text.ts";
import { instructionsBlock } from "../instructions.ts";
import { hookCliPath, hookWrapperContent, hookWrapperPath } from "../hook-wrapper.ts";

const FINAL_TEXT_TYPES = new Set(["result", "text", "message", "run_result"]);
/**
 * Final text from `cline --json` output. Accepts the record shapes the CLI
 * is documented/observed to emit (`run_result` carries the final answer per
 * the CLI reference); the first error/abort record wins as a throw. A line
 * that looks like a JSON record but does not parse as an object throws like
 * the other JSONL parsers instead of silently falling back to earlier text;
 * purely non-JSON stdout falls back to trimmed text (styled output).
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
      if (line.startsWith("{")) throw new Error(`cline output line was not JSON: ${safeHead(line, 160)}`);
      continue;
    }
    sawJson = true;
    if (!isRecord(parsed)) throw new Error(`cline output line was not a JSON object: ${safeHead(line, 160)}`);
    if (parsed.type === "error") throw new Error(stringField(parsed, "message") || "cline reported an error");
    if (parsed.type === "run_aborted") throw new Error(stringField(parsed, "message") || "cline run aborted");
    const text = stringField(parsed, "text") || stringField(parsed, "result") || (typeof parsed.content === "string" ? parsed.content : "");
    if (parsed.type === "run_result" && !text) {
      const reason = stringField(parsed, "finishReason");
      if (reason) throw new Error(`cline run finished without final text (${reason})`);
    }
    if (text && (FINAL_TEXT_TYPES.has(String(parsed.type)) || parsed.type === undefined)) final = text;
  }
  if (final) return final;
  if (!sawJson && stdout.trim()) return stdout.trim();
  throw new Error("cline run produced no final text record");
}

function journalScript(roots: InstallRoots, event: string): InstallFile {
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
    if (scope === "global") files.push(journalScript(roots, "TaskStart"), journalScript(roots, "TaskComplete"));
    return files;
  },
};
