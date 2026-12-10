/**
 * img provider slot. The target list named `img`, but no binary or public
 * coding-agent harness by that name could be identified (checked PATH and
 * vendor docs, 2026-12-10). The provider registers detection only: every
 * capability false, generation and install fail with the reason instead of
 * guessing a CLI dialect. Fill this in when the target is specified.
 */
import type { HarnessProvider } from "../types.ts";

const UNIDENTIFIED = "img harness target is not identified: no `img` binary or public harness docs found (2026-12-10); provider slot only, capabilities must be specified before use";

export const imgProvider: HarnessProvider = {
  id: "img",
  displayName: "img (unidentified)",
  binaries: ["img"],
  versionArgs: ["--version"],
  capabilities: { nativeExtension: false, stopHook: false, headless: false, evaluatorNoTools: false, sessionResume: false },
  instructionFiles: [],
  installNote: UNIDENTIFIED,
  generateCommand() {
    throw new Error(UNIDENTIFIED);
  },
  parseGenerateOutput() {
    throw new Error(UNIDENTIFIED);
  },
  renderStopDecision: () => "",
  installPlan: () => [],
};
