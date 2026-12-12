/**
 * The shared goal-loop instruction block merged into each harness's
 * instruction file(s), plus the per-harness arming line. The block is
 * harness-neutral behavior; only the arming sentence differs per provider.
 */
import type { HarnessId } from "./types.ts";

const ARMING: Record<HarnessId, string> = {
  opencode: "Arming is the /goal command of the goal-loop OpenCode plugin.",
  "claude-code": "Arming is `harness arm --harness claude-code \"<condition>\"`; the installed Stop hook then judges each finished turn.",
  codex: "Arming is `harness arm --harness codex \"<condition>\"`; the installed Stop hook then judges each finished turn. Trust the hook once via /hooks.",
  pi: "Arming is the /goal command of the installed goal-loop Pi extension (`/goal <condition>`, `/goal clear` to disarm).",
  kilo: "Arming is `harness goal --harness kilo \"<condition>\"`, which drives headless kilo turns from outside the session.",
  cline: "Arming is `harness goal --harness cline \"<condition>\"`, which drives headless cline turns from outside the session.",
  kiro: "Arming is `harness goal --harness kiro \"<condition>\"`, which drives headless kiro-cli turns from outside the session.",
  "oh-my-pi": "Arming is `harness goal --harness oh-my-pi \"<condition>\"`, which drives headless omp turns from outside the session.",
};

export function instructionsBlock(id: HarnessId): string {
  return [
    "## goal-loop goals",
    "",
    "A goal-loop goal is a completion condition an evaluator judges from visible evidence after each turn.",
    `- ${ARMING[id]}`,
    "- Keep working until the evaluator returns met; a not_met answer names the concrete gap to address next.",
    "- Finish each turn with a short summary of what changed and what evidence (checks run, files changed) shows.",
    "- Run the project's own checks before claiming progress; never report success without evidence.",
    "- In a coordinator repository, claim a lease before editing, commit only on the wt/<slug> branch, then submit and merge — never commit to dev directly.",
    "- Typing exactly `stop` (or the harness's clear command) disarms the goal; for hook-mode harnesses, `harness disarm --harness <id>` clears it from the CLI.",
  ].join("\n");
}
