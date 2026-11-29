import { describe, expect, test } from "bun:test";
import { LiveOpenCode } from "../src/opencode.ts";

// These probe the real installed CLI without spawning sessions (session.list
// is read-only). They verify the wrapper speaks the exact API dialect.
describe("LiveOpenCode api dialect", () => {
  test("session.list parses into a boolean existence check", () => {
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
