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

  test("a repeating pagination cursor throws instead of reading as 'does not exist'", () => {
    // A server that keeps answering the same next cursor has not proved the
    // session absent: the search never advanced past the first page.
    const api = new LiveOpenCode("opencode", () => JSON.stringify({ data: [{ id: "ses_a" }], cursor: { next: "p2" } }));
    expect(() => api.sessionExists("ses_missing")).toThrow(/session\.list pagination cursor did not advance/);
  });

  test("a cycling pagination cursor throws instead of reading as 'does not exist'", () => {
    const pages: Record<string, string> = {
      "": "p2",
      p2: "p3",
      p3: "p2",
    };
    const api = new LiveOpenCode("opencode", (args) => {
      const cursor = args.find((a) => a.startsWith("cursor="))?.slice("cursor=".length) ?? "";
      return JSON.stringify({ data: [{ id: "ses_a" }], cursor: { next: pages[cursor] } });
    });
    expect(() => api.sessionExists("ses_missing")).toThrow(/session\.list pagination cursor did not advance/);
  });

  test("pagination that never terminates within the page budget throws instead of reading as 'does not exist'", () => {
    let calls = 0;
    const api = new LiveOpenCode("opencode", () => {
      calls++;
      return JSON.stringify({ data: [{ id: "ses_a" }], cursor: { next: `p${calls}` } });
    });
    expect(() => api.sessionExists("ses_missing")).toThrow(/session\.list pagination did not terminate/);
    expect(calls).toBe(100);
  });

  test("an API error throws instead of being read as 'does not exist'", () => {
    const api = new LiveOpenCode("opencode", () => {
      throw new Error("opencode api exit 1: boom");
    });
    expect(() => api.sessionExists("ses_x")).toThrow(/boom/);
  });

  test("shape-invalid session.list replies throw instead of reading as 'does not exist'", () => {
    for (const out of ["null", "42", '"x"', "[]", "{}", '{"data":{}}', '{"data":null}', '{"data":[{"id":"ses_a"}],"cursor":42}', '{"data":[{"id":"ses_a"}],"cursor":{"next":42}}']) {
      const api = new LiveOpenCode("opencode", () => out);
      expect(() => api.sessionExists("ses_missing")).toThrow(/session\.list returned invalid shape/);
    }
  });

  test("null entries and a null cursor do not crash the existence check", () => {
    const found = new LiveOpenCode("opencode", () => '{"data":[null,{"id":"ses_target"}],"cursor":null}');
    expect(found.sessionExists("ses_target")).toBe(true);
    const missing = new LiveOpenCode("opencode", () => '{"data":[null],"cursor":null}');
    expect(missing.sessionExists("ses_missing")).toBe(false);
  });

  test("shape-invalid session.create replies throw the no-id error, not a TypeError", () => {
    for (const out of ["null", "42", "[]", '{"data":null}', '{"data":{}}', '{"data":{"id":42}}', '{"data":{"id":""}}']) {
      const api = new LiveOpenCode("opencode", () => out);
      expect(() => api.createChild("ses_parent", "worker")).toThrow(/session\.create returned no id/);
    }
    const ok = new LiveOpenCode("opencode", () => '{"data":{"id":"ses_child"}}');
    expect(ok.createChild("ses_parent", "worker")).toEqual({ id: "ses_child" });
  });
});

describe("LiveOpenCode CLI argument contract", () => {
  test("prompt passes session, text and delivery as the documented CLI payload", () => {
    const calls: string[][] = [];
    const api = new LiveOpenCode("opencode", (args) => {
      calls.push(args);
      return "";
    });
    api.prompt("ses_a", "do the thing", "queue");
    api.prompt("ses_a", "change course", "steer");
    expect(calls).toEqual([
      ["session.prompt", "--param", "sessionID=ses_a", "-d", JSON.stringify({ text: "do the thing", delivery: "queue" })],
      ["session.prompt", "--param", "sessionID=ses_a", "-d", JSON.stringify({ text: "change course", delivery: "steer" })],
    ]);
  });

  test("prompt surfaces a CLI failure instead of swallowing it", () => {
    const api = new LiveOpenCode("opencode", () => {
      throw new Error("opencode api exit 1: boom");
    });
    expect(() => api.prompt("ses_a", "x", "queue")).toThrow(/boom/);
  });

  test("createChild sends parent and agent in the create payload", () => {
    const calls: string[][] = [];
    const api = new LiveOpenCode("opencode", (args) => {
      calls.push(args);
      return JSON.stringify({ data: { id: "ses_child" } });
    });
    api.createChild("ses_parent", "worker");
    expect(calls).toEqual([["session.create", "-d", JSON.stringify({ parentID: "ses_parent", agent: "worker" })]]);
  });
});
