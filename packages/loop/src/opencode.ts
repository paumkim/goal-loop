import { spawnSync } from "node:child_process";
import type { OpenCode } from "./engine.ts";

// Thin wrapper over the installed `opencode api` CLI. No new dependencies,
// no HTTP client, no auth handling — the CLI already owns all of that.
export class LiveOpenCode implements OpenCode {
  constructor(public apiBin = "opencode") {}

  private call(args: string[]): string {
    const r = spawnSync(this.apiBin, ["api", ...args], { encoding: "utf8", timeout: 10_000 });
    if (r.error) throw new Error(`opencode api failed: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`opencode api exit ${r.status}: ${(r.stderr ?? "").trim()}`);
    return r.stdout;
  }

  createChild(parentID: string, agent: string): { id: string } {
    const out = this.call(["session.create", "-d", JSON.stringify({ parentID, agent })]);
    const parsed = JSON.parse(out) as { data?: { id?: string } };
    if (!parsed.data?.id) throw new Error(`session.create returned no id: ${out.slice(0, 200)}`);
    return { id: parsed.data.id };
  }

  prompt(sessionID: string, text: string, delivery: "queue" | "steer"): void {
    this.call(["session.prompt", "--param", `sessionID=${sessionID}`, "-d", JSON.stringify({ text, delivery })]);
  }

  sessionExists(sessionID: string): boolean {
    const out = this.call(["session.list"]);
    const parsed = JSON.parse(out) as { data?: { id: string }[] };
    return !!parsed.data?.some((s) => s.id === sessionID);
  }
}
