import { spawnSync } from "node:child_process";
import type { OpenCode } from "./engine.ts";

/** Runs the `opencode api` CLI and returns stdout. Injectable so pagination can be tested without a server. */
export type ApiRunner = (args: string[]) => string;

// Thin wrapper over the installed `opencode api` CLI. No new dependencies,
// no HTTP client, no auth handling — the CLI already owns all of that.
export class LiveOpenCode implements OpenCode {
  private readonly runner: ApiRunner;

  constructor(public apiBin = "opencode", runner?: ApiRunner) {
    this.runner = runner ?? ((args) => {
      const r = spawnSync(this.apiBin, ["api", ...args], { encoding: "utf8", timeout: 10_000 });
      if (r.error) throw new Error(`opencode api failed: ${r.error.message}`);
      if (r.status !== 0) throw new Error(`opencode api exit ${r.status}: ${(r.stderr ?? "").trim()}`);
      return r.stdout;
    });
  }

  private call(args: string[]): string {
    return this.runner(args);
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

  /** Existence check that pages through `session.list`. The default page size is 50, so a plain call
   *  misses any session past the first page and would read as "dead"; we ask for a large page, follow
   *  the cursor, and stop as soon as the id is found. Errors throw (they are not "does not exist"). */
  sessionExists(sessionID: string): boolean {
    let cursor: string | undefined;
    for (let page = 0; page < 100; page++) {
      const args = ["session.list", "--param", "limit=1000"];
      if (cursor) args.push("--param", `cursor=${cursor}`);
      const parsed = JSON.parse(this.call(args)) as {
        data?: { id?: string }[];
        cursor?: string | { next?: string };
      };
      if (parsed.data?.some((s) => s.id === sessionID)) return true;
      // `cursor` is `{previous, next}` on the live API; accept a bare string too.
      const next = typeof parsed.cursor === "string" ? parsed.cursor : parsed.cursor?.next;
      if (!next || next === cursor) return false;
      cursor = next;
    }
    return false;
  }
}
