import { spawnSync } from "node:child_process";
import type { OpenCode } from "./engine.ts";
import { safeHead } from "./text.ts";

/** Runs the `opencode api` CLI and returns stdout. Injectable so pagination can be tested without a server. */
type ApiRunner = (args: string[]) => string;

/** Plain-object check for API replies: a scalar/array/null root is a shape change, not an empty result. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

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
    const parsed: unknown = JSON.parse(out);
    const data = isRecord(parsed) ? parsed.data : undefined;
    const id = isRecord(data) ? data.id : undefined;
    if (typeof id !== "string" || id === "") throw new Error(`session.create returned no id: ${safeHead(out, 200)}`);
    return { id };
  }

  prompt(sessionID: string, text: string, delivery: "queue" | "steer"): void {
    this.call(["session.prompt", "--param", `sessionID=${sessionID}`, "-d", JSON.stringify({ text, delivery })]);
  }

  /** Existence check that pages through `session.list`. The default page size is 50, so a plain call
   *  misses any session past the first page and would read as "dead"; we ask for a large page, follow
   *  the cursor, and stop as soon as the id is found. Errors throw (they are not "does not exist"). */
  sessionExists(sessionID: string): boolean {
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    for (let page = 0; page < 100; page++) {
      const args = ["session.list", "--param", "limit=1000"];
      if (cursor) args.push("--param", `cursor=${cursor}`);
      const out = this.call(args);
      const parsed: unknown = JSON.parse(out);
      if (!isRecord(parsed) || !Array.isArray(parsed.data)) {
        throw new Error(`session.list returned invalid shape: ${safeHead(out, 200)}`);
      }
      if (parsed.data.some((s) => isRecord(s) && s.id === sessionID)) return true;
      // `cursor` is `{previous, next}` on the live API; accept a bare string too. A null/absent
      // cursor (or `next`) is the last page; any other shape is an API change, not exhaustion.
      const cursorValue = parsed.cursor;
      let next: string | undefined;
      if (typeof cursorValue === "string") next = cursorValue;
      else if (cursorValue === undefined || cursorValue === null) next = undefined;
      else if (!isRecord(cursorValue)) throw new Error(`session.list returned invalid shape: ${safeHead(out, 200)}`);
      else if (cursorValue.next === undefined || cursorValue.next === null) next = undefined;
      else if (typeof cursorValue.next !== "string") throw new Error(`session.list returned invalid shape: ${safeHead(out, 200)}`);
      else next = cursorValue.next;
      if (!next) return false;
      // A repeating/cycling cursor never advances the search: throwing (not
      // "does not exist") keeps the engine on its unknown path, like every
      // other session.list failure above.
      if (next === cursor || seenCursors.has(next)) {
        throw new Error(`session.list pagination cursor did not advance: ${next}`);
      }
      seenCursors.add(next);
      cursor = next;
    }
    // 100 advancing pages without finding the session still proves nothing:
    // the search ran out of budget before it ran out of pages.
    throw new Error("session.list pagination did not terminate within 100 pages");
  }
}
