/**
 * OpenCode v2 provider. Tier A is the existing in-repo plugin (unchanged);
 * this descriptor adds detection and the Tier C headless path
 * (`opencode run --format json`). The event parser is shared with Kilo,
 * whose CLI is an OpenCode fork emitting the same JSON event family.
 */
import type { GenerateRequest, HarnessProvider, InstallFile, InstallRoots, StopDecision } from "../types.ts";
import { parseJsonLines, isRecord, stringField } from "./shared.ts";

/**
 * Final assistant text from OpenCode-family `--format json` events: text
 * parts grouped by message id, last message with text wins. Error and
 * transport-retry exhaustion records throw with the provider's message.
 */
export function parseOpencodeFamilyOutput(stdout: string, providerId: string): string {
  const records = parseJsonLines(stdout, providerId);
  const byMessage = new Map<string, string>();
  let anonymous = "";
  for (const record of records) {
    if (record.type === "error") {
      let message = "";
      if (typeof record.error === "string") message = record.error;
      else if (isRecord(record.error)) {
        message = stringField(record.error, "message");
        if (!message && isRecord(record.error.data)) message = stringField(record.error.data, "message");
      }
      throw new Error(message || "opencode run reported an error event");
    }
    if (record.type !== "text") continue;
    const part = isRecord(record.part) ? record.part : {};
    if (part.type !== "text") continue;
    const text = stringField(part, "text");
    const messageID = stringField(part, "messageID") || stringField(record, "messageID");
    if (messageID) byMessage.set(messageID, (byMessage.get(messageID) ?? "") + text);
    else anonymous += text;
  }
  const texts = [...byMessage.values()];
  const final = texts.length > 0 ? texts[texts.length - 1] : anonymous;
  if (!final) throw new Error(`${providerId} run produced no text output`);
  return final;
}

const noInstall = (): InstallFile[] => [];

export const opencodeProvider: HarnessProvider = {
  id: "opencode",
  displayName: "OpenCode v2",
  binaries: ["opencode"],
  versionArgs: ["--version"],
  compatibility: { minimumVersion: "2.0.29" },
  capabilities: { nativeExtension: true, stopHook: false, journalHooks: false, headless: true, evaluatorNoTools: false, sessionResume: true },
  instructionFiles: ["AGENTS.md"],
  installNote: "The OpenCode plugin is installed by bin/goal-loop.mjs (unchanged); this package adds detection and headless driving only.",
  generateCommand(req: GenerateRequest) {
    const args = ["run", "--format", "json"];
    if (req.model) args.push("--model", req.model);
    args.push(req.prompt);
    return { file: "opencode", args };
  },
  parseGenerateOutput: (stdout) => parseOpencodeFamilyOutput(stdout, "opencode"),
  // The plugin owns turn-end decisions natively; the shared hook handler never renders for OpenCode.
  renderStopDecision: (_decision: StopDecision) => "",
  installPlan: (_scope, _roots: InstallRoots) => noInstall(),
};
