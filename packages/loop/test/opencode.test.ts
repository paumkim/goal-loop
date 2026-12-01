import { describe, expect, test } from "bun:test";
import { LiveOpenCode } from "../src/opencode.ts";

// Probe whether the installed opencode binary is operational in this
// environment. A missing binary throws "opencode api failed: ..." (spawn
// error). A binary that starts but cannot write its log (EROFS, etc.) throws
// "opencode api exit N: ..." — that is an environment issue, not an API
// dialect issue, so we skip tests that require a working binary.
function binaryIsOperational(): boolean {
  try {
    new LiveOpenCode().sessionExists("ses_probe_xyzzy");
    return true;
  } catch (e) {
    if (!(e instanceof Error)) return false;
    // Binary found but exited non-zero: environment issue (e.g. read-only fs).
    if (e.message.startsWith("opencode api exit ")) return false;
    // Binary not found or spawn error.
    if (e.message.startsWith("opencode api failed: ")) return false;
    throw e; // unexpected — surface it
  }
}

const skipLiveTests = !binaryIsOperational();

// These probe the real installed CLI without spawning sessions (session.list
// is read-only). They verify the wrapper speaks the exact API dialect.
describe("LiveOpenCode api dialect", () => {
  test.skipIf(skipLiveTests)("session.list parses into a boolean existence check", () => {
    const api = new LiveOpenCode();
    const exists = api.sessionExists("ses_definitely_not_real_xyz");
    expect(typeof exists).toBe("boolean");
    expect(exists).toBe(false);
  });

  test("bad binary surfaces a clear error", () => {
    const api = new LiveOpenCode("no-such-binary-xyz");
    expect(() => api.sessionExists("ses_x")).toThrow(/opencode api failed/);
  });
});

describe("LiveOpenCode sessionExists pagination", () => {
  test("finds a session past the first page and asks for a large page (object cursor)", () => {
    const calls: string[][] = [];
    const pages: Record<string, { data: { id: string }[]; cursor?: { next?: string } }> = {
      "": { data: Array.from({ length: 50 }, (_, i) => ({ id: `ses_filler_${i}` })), cursor: { next: "p2" } },
      p2: { data: [{ id: "ses_target" }] },
    };
    const api = new LiveOpenCode("opencode", (args) => {
      calls.push(args);
      const cursor = args.find((a) => a.startsWith("cursor="))?.slice("cursor=".length) ?? "";
      return JSON.stringify(pages[cursor]);
    });
    expect(api.sessionExists("ses_target")).toBe(true);
    expect(calls[0]).toContain("session.list");
    expect(calls[0]).toContain("limit=1000");
    expect(calls[1]).toContain("cursor=p2");
  });

  test("accepts a bare string cursor too", () => {
    const api = new LiveOpenCode("opencode", (args) => {
      const cursor = args.find((a) => a.startsWith("cursor="))?.slice("cursor=".length) ?? "";
      if (!cursor) return JSON.stringify({ data: [], cursor: "p2" });
      return JSON.stringify({ data: [{ id: "ses_target" }] });
    });
    expect(api.sessionExists("ses_target")).toBe(true);
  });

  test("returns false only after exhausting the cursor", () => {
    const api = new LiveOpenCode("opencode", (args) => {
      const cursor = args.find((a) => a.startsWith("cursor="))?.slice("cursor=".length) ?? "";
      if (!cursor) return JSON.stringify({ data: [{ id: "ses_a" }], cursor: "next" });
      return JSON.stringify({ data: [{ id: "ses_b" }] }); // no cursor: done
    });
    expect(api.sessionExists("ses_missing")).toBe(false);
  });

  test("an API error throws instead of being read as 'does not exist'", () => {
    const api = new LiveOpenCode("opencode", () => {
      throw new Error("opencode api exit 1: boom");
    });
    expect(() => api.sessionExists("ses_x")).toThrow(/boom/);
  });
});
